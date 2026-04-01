#!/usr/bin/env node
/**
 * Subtitle Translator - v17
 * 
 * 核心改变：逐行翻译，用 [LINE:N] 标记每行翻译
 * 模型输出格式：[LINE:1] 翻译1 [LINE:2] 翻译2 ...
 * 无需分配逻辑，直接按索引对应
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

function cleanSingleTranslation(text) {
    if (!text) return null;
    text = text.trim();
    
    // 移除 <thinking> 标签
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/thinking>/gi, '');
    
    // 移除解释性内容
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    text = text.replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '');
    text = text.replace(/^(they (are|were|is) (discussing|talking about|saying)|the (speaker|video|segment) (is )?(discussing|talking about|about)|this (is |is about )?(why|how|what|when|where|who))/gi, '');
    
    text = text.trim();
    
    if (hasChinese(text)) {
        const engPart = text.replace(/[\u4e00-\u9fff].*$/, '').trim();
        return engPart.length > 2 ? engPart : null;
    }
    
    if (text.length < 2) return null;
    
    const lower = text.toLowerCase();
    if (/^(the user|let me|here is|sure,|okay,|timestamp|context|target|i'?ll (translate|give you)|here is? (the )?(translation|subtitle))/i.test(lower)) {
        return null;
    }
    
    return text;
}

/**
 * 解析逐行翻译格式 [LINE:N] translation
 */
function parseLineByLineTranslations(response, lineCount) {
    const translations = {};
    
    // 匹配 [LINE:N] translation 格式
    const regex = /\[LINE:\s*(\d+)\]\s*(.+)/gi;
    let match;
    while ((match = regex.exec(response)) !== null) {
        const idx = parseInt(match[1]);
        const text = cleanSingleTranslation(match[2]);
        if (text && idx >= 1 && idx <= lineCount) {
            translations[idx] = text;
        }
    }
    
    // 如果上面的格式没匹配到，尝试简单按行分割
    if (Object.keys(translations).length < lineCount * 0.5) {
        const rawLines = response.split('\n').map(l => l.trim()).filter(l => l.length > 0);
        for (let i = 0; i < Math.min(rawLines.length, lineCount); i++) {
            const cleaned = cleanSingleTranslation(rawLines[i]);
            if (cleaned && !translations[i + 1]) {
                translations[i + 1] = cleaned;
            }
        }
    }
    
    return translations;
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
3. Each translated line should be SHORT - 3-8 words, natural spoken English
4. Use COLLOQUIAL English - like casual conversation
5. Omit unnecessary words
6. Output format: for EACH Chinese line, output one English translation like this:
[LINE:1] English translation of Chinese line 1
[LINE:2] English translation of Chinese line 2
... and so on for all lines
7. Output ONLY the translations with [LINE:N] markers, nothing else`;

    // 批次大小
    const BATCH_SIZE = 15;
    const CONTEXT_SIZE = 3;
    
    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        
        const startLine = indices[0] + 1;
        const endLine = indices[indices.length - 1] + 1;
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${startLine}-${endLine} (${indices.length} lines)...`);
        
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
        
        // 构建逐行输入
        const sourceLines = indices.map((idx, i) => `[LINE:${i + 1}] ${allLines[idx].text}`).join('\n');
        
        const beforeContext = beforeLines.length > 0 ? `\nContext before: "${beforeLines.join(' ')}"` : '';
        const afterContext = afterLines.length > 0 ? `\nContext after: "${afterLines.join(' ')}"` : '';
        
        const userPrompt = `Translate these Chinese subtitle lines to English:

${sourceLines}${beforeContext}${afterContext}

Output the English translations for EACH line using [LINE:N] format, one per line. Output ONLY the translations, nothing else.`;

        let success = false;
        
        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]);
                
                const translations = parseLineByLineTranslations(response, indices.length);
                const gotCount = Object.keys(translations).length;
                
                if (gotCount >= indices.length * 0.7) {
                    console.log(`  OK (${gotCount}/${indices.length})`);
                    success = true;
                    
                    // 分配翻译结果
                    for (let i = 0; i < indices.length; i++) {
                        const idx = indices[i];
                        const lineNum = i + 1;
                        if (translations[lineNum]) {
                            allLines[idx].en = translations[lineNum];
                        } else {
                            allLines[idx].en = `[翻译失败] ${allLines[idx].text}`;
                        }
                    }
                } else {
                    console.log(`  Only ${gotCount}/${indices.length} lines parsed, retry...`);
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
        
        const output = allLines.map(l => l.en ? `${l.ts} ${l.en}` : l.ts).join('\n');
        fs.writeFileSync(path.join(dir, 'merged_video_en.txt'), output, 'utf8');
    }
    
    const failed = allLines.filter(l => l.en.includes('[翻译失败]')).length;
    console.log(`\nDone! ${path.join(dir, 'merged_video_en.txt')}`);
    if (failed > 0) console.log(`Warning: ${failed} lines failed`);
}

main().catch(console.error);