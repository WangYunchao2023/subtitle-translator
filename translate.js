#!/usr/bin/env node
/**
 * Subtitle Translator - v15
 * 
 * 核心改进：当句子不够时，按单词分配剩余行（不再复制整句）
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
            temperature: 0.3,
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

function cleanTranslation(text) {
    if (!text) return null;
    text = text.trim();
    
    // 移除 <thinking> 标签和内容
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/thinking>/gi, '');
    
    // 移除解释性内容
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    
    // 移除分析性开头
    text = text.replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '');
    text = text.replace(/\[(?:SENTENCE|TLINE)\s*:\s*\d+\]/gi, '');
    text = text.replace(/^(they (are|were|is) (discussing|talking about|saying)|the (speaker|video|segment) (is )?(discussing|talking about|about)|this (is |is about )?(why|how|what|when|where|who))/gi, '');
    
    text = text.trim();
    
    if (hasChinese(text)) {
        const engPart = text.replace(/[\u4e00-\u9fff].*$/, '').trim();
        return engPart.length > 3 ? engPart : null;
    }
    
    if (text.length < 3) return null;
    
    const lower = text.toLowerCase();
    if (/^(the user|let me|here is|sure,|okay,|timestamp|context|target|i'?ll (translate|give you)|here is? (the )?(translation|subtitle))/i.test(lower)) {
        return null;
    }
    
    return text;
}

/**
 * 将翻译文本按句子结束符分割成句子数组
 */
function splitIntoSentences(text) {
    const sentences = [];
    const regex = /[^.!?]*[.!?]+/g;
    let match;
    
    while ((match = regex.exec(text)) !== null) {
        const s = match[0].trim();
        if (s.length > 0) sentences.push(s);
    }
    
    // 处理剩余没有标点的部分
    const remaining = text.replace(regex, '').trim();
    if (remaining.length > 0) {
        sentences.push(remaining);
    }
    
    return sentences;
}

/**
 * 按句子边界分配翻译到各行
 * 
 * 策略：
 * - 句子数 >= 行数：每行一个完整句子（可能多一行）
 * - 句子数 < 行数：
 *   - 前 N 行每行一个完整句子（N = 句子数）
 *   - 剩余行：取最后一个句子，按单词均分（不断单词）
 */
function distributeBySentences(lines, fullTranslation) {
    if (lines.length === 0) return;
    
    const sentences = splitIntoSentences(fullTranslation);
    
    if (sentences.length === 0) {
        for (const line of lines) {
            line.en = fullTranslation;
        }
        return;
    }
    
    if (sentences.length >= lines.length) {
        // 句子多，按顺序尽量填满每行
        let sentIdx = 0;
        for (let i = 0; i < lines.length; i++) {
            lines[i].en = sentences[sentIdx++];
        }
    } else {
        // 句子少：前 N 行每行一句，剩余行均分最后一个句子
        let sentIdx = 0;
        
        // 先填满有完整句子的行
        for (let i = 0; i < lines.length && sentIdx < sentences.length; i++) {
            lines[i].en = sentences[sentIdx++];
        }
        
        // 如果还有剩余行，用最后一个句子按单词分配
        if (sentIdx < lines.length && sentences.length > 0) {
            const lastSentence = sentences[sentences.length - 1];
            const words = lastSentence.split(/\s+/).filter(w => w.length > 0);
            
            if (words.length > 0) {
                // 计算剩余行数
                const remainingLines = lines.length - sentIdx;
                const wordsPerLine = Math.ceil(words.length / remainingLines);
                
                for (let i = sentIdx; i < lines.length; i++) {
                    const start = (i - sentIdx) * wordsPerLine;
                    const end = Math.min(start + wordsPerLine, words.length);
                    if (start < words.length) {
                        let chunk = words.slice(start, end).join(' ');
                        // 补上标点
                        if (!/[.!?]$/.test(chunk) && end === words.length) {
                            // 找到原句末尾的标点
                            const lastPunct = lastSentence.match(/[.!?]+$/);
                            if (lastPunct) chunk += lastPunct[0];
                        }
                        lines[i].en = chunk;
                    } else {
                        lines[i].en = lines[i > 0 ? i - 1 : 0].en;
                    }
                }
            }
        }
    }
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
2. NEVER output Chinese characters
3. Keep each translated sentence SHORT - 3-8 words max per sentence
4. Use COLLOQUIAL, NATURAL spoken English
5. Omit unnecessary words - if it can be said in 3 words, don't use 8
6. Time is limited - each subtitle window is only 1-5 seconds
7. Do NOT expand or elaborate - translate only what is said
8. Output ONLY the English translation, no explanations, no markers`;

    const BATCH_SIZE = 15;
    const CONTEXT_SIZE = 3;
    
    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        
        const startLine = indices[0] + 1;
        const endLine = indices[indices.length - 1] + 1;
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${startLine}-${endLine} (${indices.length} lines)...`);
        
        // 收集上下文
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
        
        const sourceText = indices.map(idx => allLines[idx].text).join(' ');
        const beforeContext = beforeLines.length > 0 ? `Context before: "${beforeLines.join(' ')}"` : '';
        const afterContext = afterLines.length > 0 ? `Context after: "${afterLines.join(' ')}"` : '';
        
        const userPrompt = `Translate this Chinese subtitle segment to English:

${sourceText}

${beforeContext}
${afterContext}

Output ONLY the English translation, nothing else.`;

        const batchLines = indices.map(idx => allLines[idx]);
        let success = false;
        
        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]);
                
                const translation = cleanTranslation(response);
                
                if (translation && translation.length > 0 && !hasChinese(translation)) {
                    distributeBySentences(batchLines, translation);
                    success = true;
                    console.log(`  OK`);
                } else {
                    console.log(`  Invalid response (${response.length} chars), retry...`);
                }
            } catch (e) {
                console.log(`  Error: ${e.message}, retry...`);
            }
            
            if (!success) await sleep(2000 * (attempt + 1));
        }
        
        if (!success) {
            console.log(`  FAILED`);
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
}

main().catch(console.error);