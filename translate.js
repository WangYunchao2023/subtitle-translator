#!/usr/bin/env node
/**
 * Subtitle Translator - v11
 * 
 * 整段翻译 + 时间占比分配:
 * 1. 每次取15行，前后各扩3行上下文（仅用于理解，不参与分配）
 * 2. 整段翻译15行内容
 * 3. 按原行时长比例分配翻译结果
 * 4. 翻译后校验朗读时长，超时则标记
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const API_KEY = 'sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM';

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

function callMinimax(messages, retryCount = 0) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({
            model: 'MiniMax-M2.7',
            messages: messages,
            temperature: 0.01,
            stream: false
        });

        const options = {
            hostname: 'api.minimax.chat',
            path: '/v1/chat/completions',
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${API_KEY}`,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        };

        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    
                    if (json.error?.type === 'rate_limit_error' || res.statusCode === 429) {
                        const backoffMs = Math.min(5000 * Math.pow(2, retryCount), 60000);
                        console.log(`  Rate limited, waiting ${backoffMs}ms...`);
                        if (retryCount < 5) {
                            return sleep(backoffMs).then(() => callMinimax(messages, retryCount + 1)).then(resolve).catch(reject);
                        }
                        reject(new Error('Rate limit exceeded'));
                        return;
                    }
                    
                    if (json.choices && json.choices[0]) {
                        resolve(json.choices[0].message.content);
                    } else {
                        reject(new Error(JSON.stringify(json)));
                    }
                } catch (e) {
                    reject(e);
                }
            });
        });

        req.on('error', reject);
        req.setTimeout(300000, () => { req.destroy(); reject(new Error('timeout')); });
        req.write(body);
        req.end();
    });
}

function parseFile(filepath) {
    const content = fs.readFileSync(filepath, 'utf8');
    const regex = /^\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*-->\s*\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*(.*)$/;
    const lines = content.split('\n')
        .map(l => l.trim())
        .filter(l => l)
        .map(l => {
            const m = l.match(regex);
            if (!m) return null;
            const text = m[3];
            const isSilence = text.includes('静音') || text.includes('[Silence') || text === '[静音]';
            const start = parseTime(m[1]);
            const end = parseTime(m[2]);
            return {
                ts: `[${m[1]}] --> [${m[2]}]`,
                start,
                end,
                duration: end - start,
                text,
                isSilence,
                en: ''
            };
        })
        .filter(s => s);
    
    return lines;
}

function parseTime(ts) {
    const parts = ts.split(':');
    return parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseFloat(parts[2]);
}

function hasChinese(str) {
    return /[\u4e00-\u9fff]/.test(str);
}

function countWords(text) {
    return text.split(/\s+/).filter(w => w.length > 0).length;
}

/**
 * 估算朗读时间（秒）
 * 按每词 0.4 秒计算（字幕标准语速，约 150 词/分钟）
 */
function estimateReadingTime(text) {
    return countWords(text) * 0.4;
}

function cleanTranslation(text) {
    if (!text) return null;
    text = text.trim();
    
    // 移除 <thinking> 标签和内容
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/thinking>/gi, '');
    
    // 移除解释性/分析性内容
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    
    // 移除 "The speaker is discussing..."、"Key points"、"Let me translate" 等分析文字
    text = text.replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '');
    text = text.replace(/\[(?:SENTENCE|TLINE)\s*:\s*\d+\]/gi, '');
    
    // 移除以分析性句子开头的行
    text = text.replace(/^(they (are|were|is) (discussing|talking about|saying)|the (speaker|video|segment) (is )?(discussing|talking about|about)|this (is |is about )?(why|how|what|when|where|who))/gi, '');
    
    text = text.trim();
    
    // 如果剩余全是中文或太短，判定无效
    if (hasChinese(text)) {
        const engPart = text.replace(/[\u4e00-\u9fff].*$/, '').trim();
        return engPart.length > 3 ? engPart : null;
    }
    
    if (text.length < 3) return null;
    
    // 过滤掉以这些开头的分析性文本
    const lower = text.toLowerCase();
    if (/^(the user|let me|here is|sure,|okay,|timestamp|context|target|i'?ll (translate|give you)|here is? (the )?(translation|subtitle))/i.test(lower)) {
        return null;
    }
    
    return text;
}

/**
 * 按时间比例分配翻译内容到各行
 * 每行的原始时间占比 × 翻译总字符数 = 该行应分配的字符数
 * 然后顺着单词断句
 */
function distributeTranslation(lines, fullTranslation) {
    if (lines.length === 0) return;
    
    const totalDuration = lines.reduce((sum, l) => sum + l.duration, 0);
    if (totalDuration <= 0) {
        for (const line of lines) {
            line.en = fullTranslation;
        }
        return;
    }
    
    const totalChars = fullTranslation.length;
    
    // 按时间占比计算每行应分配的字符数
    const lineCharBudgets = lines.map(l => Math.round((l.duration / totalDuration) * totalChars));
    
    // 分配结果
    let charPos = 0;
    let translatedText = '';
    
    for (let i = 0; i < lines.length; i++) {
        const budget = lineCharBudgets[i];
        
        if (i === lines.length - 1) {
            // 最后一行，拿完所有剩余
            translatedText = fullTranslation.substring(charPos).trim();
        } else {
            // 在 budget 附近找最近的单词边界断句
            const targetEnd = charPos + budget;
            
            // 向前找单词边界
            let breakPos = targetEnd;
            if (targetEnd < totalChars) {
                while (breakPos > charPos && fullTranslation[breakPos] !== ' ' && fullTranslation[breakPos] !== '\n') {
                    breakPos--;
                }
                // 如果找到空格/换行，再跳过
                while (breakPos > charPos && (fullTranslation[breakPos] === ' ' || fullTranslation[breakPos] === '\n')) {
                    breakPos--;
                }
            }
            
            // 保证至少有内容
            if (breakPos <= charPos) {
                breakPos = Math.min(targetEnd + 20, totalChars);
            }
            
            translatedText = fullTranslation.substring(charPos, breakPos + 1).trim();
            charPos = breakPos + 1;
        }
        
        lines[i].en = translatedText;
    }
}

/**
 * 校验每行翻译的朗读时长，超过原始 duration × 1.2 则标记
 * 返回超时的行数
 */
function validateDurations(lines) {
    let overflowCount = 0;
    for (const line of lines) {
        if (line.isSilence) continue;
        const estTime = estimateReadingTime(line.en);
        const maxAllowed = line.duration * 1.2; // 20% margin
        if (estTime > maxAllowed) {
            line.en += ' [⚠️]'; // 简单标记，不做截断
            overflowCount++;
        }
    }
    return overflowCount;
}

async function main() {
    const inputFile = process.argv[2];
    if (!inputFile) {
        console.log('Usage: node translate.js <input_file>');
        process.exit(1);
    }
    
    const dir = path.dirname(inputFile);
    const allLines = parseFile(inputFile);
    const silenceCount = allLines.filter(l => l.isSilence).length;
    
    console.log(`Parsed: ${allLines.length} lines (${silenceCount} silence)`);
    
    // 收集需要翻译的行索引（非静音）
    const toTranslate = [];
    for (let i = 0; i < allLines.length; i++) {
        if (!allLines[i].isSilence) {
            toTranslate.push(i);
        }
    }
    console.log(`To translate: ${toTranslate.length} lines\n`);
    
    const systemPrompt = `You are a professional subtitle translator for spoken dialogue/dubbing.

RULES - STRICT:
1. Translate Chinese to English - ONLY the translation, nothing else
2. NEVER output Chinese characters (汪精卫→Wang Jingwei, etc.)
3. Keep each translated sentence SHORT - 3-8 words max per sentence
4. Use COLLOQUIAL, NATURAL spoken English - like casual conversation
5. Omit unnecessary words - if it can be said in 3 words, don't use 8
6. Time is limited - each subtitle window is only 1-5 seconds
7. Do NOT expand or elaborate - translate what is said, nothing more
8. Output ONLY the English translation, no explanations, no markers, no analysis`;

    // 每批处理行数：15行（减少模型负担，保持简洁）
    const BATCH_SIZE = 15;
    // 上下文行数
    const CONTEXT_SIZE = 3;
    
    let totalOverflow = 0;
    
    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        
        const startLine = indices[0] + 1;
        const endLine = indices[indices.length - 1] + 1;
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${startLine}-${endLine} (${indices.length} lines)...`);
        
        // 收集上下文（前 CONTEXT_SIZE 行和后 CONTEXT_SIZE 行）
        const firstIdx = indices[0];
        const lastIdx = indices[indices.length - 1];
        
        let beforeLines = [];
        let afterLines = [];
        
        for (let i = 1; i <= CONTEXT_SIZE; i++) {
            const beforeIdx = firstIdx - i;
            if (beforeIdx >= 0) {
                if (allLines[beforeIdx].isSilence) break;
                beforeLines.unshift(allLines[beforeIdx].text);
            }
        }
        
        for (let i = 1; i <= CONTEXT_SIZE; i++) {
            const afterIdx = lastIdx + i;
            if (afterIdx < allLines.length) {
                if (allLines[afterIdx].isSilence) break;
                afterLines.push(allLines[afterIdx].text);
            }
        }
        
        // 构建翻译原文（只翻译这 BATCH_SIZE 行）
        const sourceText = indices.map(idx => allLines[idx].text).join(' ');
        
        const beforeContext = beforeLines.length > 0 ? `Context before: "${beforeLines.join(' ')}"` : '';
        const afterContext = afterLines.length > 0 ? `Context after: "${afterLines.join(' ')}"` : '';
        
        const userPrompt = `Translate this Chinese subtitle segment to English:

${sourceText}

${beforeContext}
${afterContext}

Output ONLY the English translation, nothing else.`;

        let success = false;
        let translation = '';
        
        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]);
                
                translation = cleanTranslation(response);
                
                if (translation && translation.length > 0 && !hasChinese(translation)) {
                    success = true;
                    console.log(`  OK`);
                } else {
                    console.log(`  Invalid response (${response.length} chars), retry...`);
                    console.log(`  Raw: ${response.substring(0, 200).replace(/\n/g, ' ')}`);
                    translation = null;
                }
            } catch (e) {
                console.log(`  Error: ${e.message}, retry...`);
            }
            
            if (!success) await sleep(2000 * (attempt + 1));
        }
        
        if (success && translation) {
            const batchLines = indices.map(idx => allLines[idx]);
            distributeTranslation(batchLines, translation);
            const overflow = validateDurations(batchLines);
            if (overflow > 0) {
                console.log(`  ⚠️ ${overflow} lines exceed duration`);
                totalOverflow += overflow;
            }
        } else {
            console.log(`  FAILED - using placeholder`);
            for (const idx of indices) {
                allLines[idx].en = `[翻译失败] ${allLines[idx].text}`;
            }
        }
        
        // 保存进度
        const output = allLines.map(l => l.en ? `${l.ts} ${l.en}` : l.ts).join('\n');
        fs.writeFileSync(path.join(dir, 'merged_video_en.txt'), output, 'utf8');
    }
    
    const failed = allLines.filter(l => l.en.includes('[翻译失败]')).length;
    console.log(`\nDone! ${path.join(dir, 'merged_video_en.txt')}`);
    if (failed > 0) console.log(`Warning: ${failed} lines failed`);
    if (totalOverflow > 0) console.log(`Warning: ${totalOverflow} lines exceed duration limit (marked with ⚠️)`);
}

main().catch(console.error);