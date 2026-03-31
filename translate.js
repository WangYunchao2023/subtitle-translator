#!/usr/bin/env node
/**
 * Subtitle Translator Skill - v8
 * 
 * 修复 v7 问题:
 * 1. 去掉 {{Previous context}} 标记（被模型当翻译输出）
 * 2. 改用更隐蔽的上下文传递方式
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
                ts: `[${m[1]}] --> [${m[2]}]`,  // 保留原始方括号格式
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
    
    // 移除解释性内容
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means).*$/i, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    // 移除 {{...}} 标记
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    text = text.trim();
    
    if (hasChinese(text)) {
        const engPart = text.replace(/[\u4e00-\u9fff].*$/, '').trim();
        return engPart.length > 3 ? engPart : null;
    }
    
    if (text.length < 3) return null;
    if (/^(the user|let me|here is|sure,|okay,|timestamp|context|target)/i.test(text)) return null;
    
    return text;
}

function parseTranslations(response) {
    const translations = {};
    // 匹配 [SENTENCE:N] translation 格式
    const regex = /\[SENTENCE:(\d+)\]\s*(.+)/gi;
    let match;
    while ((match = regex.exec(response)) !== null) {
        const idx = parseInt(match[1]);
        const text = cleanTranslation(match[2]);
        if (text && !translations[idx]) {
            translations[idx] = text;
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
    
    // 收集需要翻译的行索引（非静音）
    const toTranslate = [];
    for (let i = 0; i < allLines.length; i++) {
        if (!allLines[i].isSilence) {
            toTranslate.push(i);
        }
    }
    console.log(`To translate: ${toTranslate.length} lines\n`);
    
    const systemPrompt = `You are a professional subtitle translator for spoken dialogue/dubbing.

RULES:
1. Translate Chinese to English - ONLY the translation, nothing else
2. NEVER output Chinese characters (汪精卫→Wang Jingwei, etc.)
3. Keep translations SHORT and CONCISE - must fit within the subtitle time window
4. Use COLLOQUIAL, NATURAL spoken English - like casual conversation
5. Prefer SHORT sentences and phrases over long complex ones
6. Omit unnecessary words - if it can be said in 3 words, don't use 8
7. Time is limited - every second counts in subtitles`;

    // 每批处理行数
    const BATCH_SIZE = 30;
    // 上下文行数
    const CONTEXT_SIZE = 2;
    
    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        
        const startLine = indices[0] + 1;
        const endLine = indices[indices.length - 1] + 1;
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${startLine}-${endLine} (${indices.length} lines)...`);
        
        // 构建翻译请求 - 用 1-based 索引避免模型误用 LINE:0
        const promptLines = indices.map((idx, i) => {
            return `[SENTENCE:${i + 1}] ${allLines[idx].text}`;
        });
        
        // 简单的前后各一句作为连贯性参考（不混入翻译内容）
        const firstIdx = indices[0];
        const lastIdx = indices[indices.length - 1];
        const beforeText = firstIdx > 0 && !allLines[firstIdx - 1].isSilence 
            ? allLines[firstIdx - 1].text 
            : '';
        const afterText = lastIdx < allLines.length - 1 && !allLines[lastIdx + 1].isSilence
            ? allLines[lastIdx + 1].text
            : '';
        
        const userPrompt = `Translate these Chinese subtitles to English:

${promptLines.join('\n')}

${beforeText ? `Context - the line before is: "${beforeText}"` : ''}
${afterText ? `Context - the line after is: "${afterText}"` : ''}

IMPORTANT:
- Output exactly ${indices.length} lines
- Each line format: [SENTENCE:${indices.length > 1 ? '1' : '1'}-${indices.length}] English text
- Output ONLY the English translations
- Do NOT include any context notes in the output
- Do NOT translate the context lines above`;

        let success = false;
        
        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userPrompt }
                ]);
                
                const translations = parseTranslations(response);
                const gotCount = Object.keys(translations).length;
                
                if (gotCount >= indices.length * 0.85) {
                    console.log(`  OK (${gotCount}/${indices.length})`);
                    success = true;
                    
                    // 分配翻译结果 - translations 使用 1-based SENTENCE 索引
                    for (let i = 0; i < indices.length; i++) {
                        const idx = indices[i];
                        const sentenceNum = i + 1;  // 1-based
                        if (translations[sentenceNum]) {
                            allLines[idx].en = translations[sentenceNum];
                        } else {
                            allLines[idx].en = `[翻译失败] ${allLines[idx].text}`;
                        }
                    }
                } else {
                    console.log(`  Only ${gotCount}/${indices.length}, retry...`);
                }
            } catch (e) {
                console.log(`  Error: ${e.message}, retry...`);
            }
            
            if (!success) await sleep(2000 * (attempt + 1));
        }
        
        if (!success) {
            console.log(`  FAILED`);
            for (const idx of indices) {
                if (!allLines[idx].en) {
                    allLines[idx].en = `[翻译失败] ${allLines[idx].text}`;
                }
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
