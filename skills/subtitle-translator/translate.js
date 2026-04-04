#!/usr/bin/env node
/**
 * Subtitle Translator - v1.6.1
 *
 * 改进点 (v21):
 * - 新增 --out 参数指定输出目录（可选）
 * - 输出文件名改为 {原文件名_en.txt}（原名 + _en 后缀）
 * - 支持中文路径，PowerShell 5.x 下用 ; 分隔命令即可
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const API_KEY = 'sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM';

// TTS 友好语速阈值：超过此值认为时间紧张
const MAX_WPS = 4.5;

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

                    if (json.error) {
                        const backoffMs = Math.min(5000 * Math.pow(2, retryCount), 30000);
                        if (retryCount < 4) {
                            console.log(`  API error ${json.error.type || res.statusCode}, retry...`);
                            return sleep(backoffMs).then(() => callMinimax(messages, retryCount + 1)).then(resolve).catch(reject);
                        }
                        reject(new Error(json.error.message || JSON.stringify(json.error)));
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
                en: '',
                status: 'pending'  // pending | ok | tight | failed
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
 * 估算 TTS 朗读时间（秒）
 */
function estimateTTSTime(text) {
    const words = countWords(text);
    return words / 2.8;
}

/**
 * 检测翻译是否时间紧张
 */
function checkTimeFit(text, duration) {
    const words = countWords(text);
    const actualWPS = words / duration;
    return {
        tight: actualWPS > MAX_WPS,
        wps: Math.round(actualWPS * 100) / 100
    };
}

/**
 * 清洗单条翻译
 * - 移除 thinking 标签、解释性内容
 * - 宽松中文处理：提取中文字符前的英文部分（保留翻译内容）
 */
function cleanSingleTranslation(text) {
    if (!text) return null;
    text = text.trim();

    // 移除 <thinking> 标签
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/thinking>/gi, '');

    // 移除解释性内容
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    text = text.replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '');
    text = text.replace(/\[(?:SENTENCE|TLINE)\s*:\s*\d+\]/gi, '');
    text = text.replace(/^(they (are|were|is) (discussing|talking about|saying)|the (speaker|video|segment) (is )?(discussing|talking about|about)|this (is |is about )?(why|how|what|when|where|who))/gi, '');

    text = text.trim();

    // 中文残留：提取中文字符前的英文部分（v18 的宽松策略，保留内容）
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

    // 如果格式匹配不足 70%，尝试按行分割
    if (Object.keys(translations).length < lineCount * 0.7) {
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

function validateTranslations(translations, lineCount) {
    let validCount = 0;
    for (let i = 1; i <= lineCount; i++) {
        if (translations[i]) {
            const words = countWords(translations[i]);
            if (words >= 2 && !hasChinese(translations[i])) {
                validCount++;
            }
        }
    }
    return validCount;
}

/**
 * 用邻近翻译插值填补失败行
 */
function fillWithAdjacent(translations, lineCount) {
    for (let i = 1; i <= lineCount; i++) {
        if (!translations[i] || hasChinese(translations[i])) {
            let prev = null, next = null;
            for (let j = i - 1; j >= 1; j--) {
                if (translations[j] && !hasChinese(translations[j])) { prev = translations[j]; break; }
            }
            for (let j = i + 1; j <= lineCount; j++) {
                if (translations[j] && !hasChinese(translations[j])) { next = translations[j]; break; }
            }
            translations[i] = prev || next || `[翻译失败]`;
        }
    }
}

/**
 * 构建第一轮翻译的 prompt
 */
function buildPrompt(lines) {
    const sourceLines = lines.map((l, i) => {
        const shortHint = l.duration <= 2.0 ? ' (keep very short, ≤8 words)' : '';
        return `[LINE:${i + 1}]${shortHint} ${l.text}`;
    }).join('\n');

    const firstIdx = lines[0].idx;
    const lastIdx = lines[lines.length - 1].idx;

    let beforeLines = [];
    let afterLines = [];

    for (let i = 1; i <= 5; i++) {
        const beforeIdx = firstIdx - i;
        if (beforeIdx >= 0 && !allLines[beforeIdx].isSilence) {
            beforeLines.unshift(allLines[beforeIdx].text);
        }
    }
    for (let i = 1; i <= 5; i++) {
        const afterIdx = lastIdx + i;
        if (afterIdx < allLines.length && !allLines[afterIdx].isSilence) {
            afterLines.push(allLines[afterIdx].text);
        }
    }

    const beforeContext = beforeLines.length > 0 ? `\nContext before: "${beforeLines.join(' ')}"` : '';
    const afterContext = afterLines.length > 0 ? `\nContext after: "${afterLines.join(' ')}"` : '';

    return `Translate these Chinese subtitle lines to English:

${sourceLines}${beforeContext}${afterContext}

Output the English translations for EACH line using [LINE:N] format. Each translation MUST be at least 3 words. Output ONLY the translations, nothing else.`;
}

/**
 * 构建失败行的重译 prompt（针对中文残留/输出异常）
 */
function buildRetryPrompt(lines) {
    const sourceLines = lines.map((l, i) => {
        const shortHint = l.duration <= 2.0 ? ' (keep very short, ≤8 words)' : '';
        return `[LINE:${i + 1}]${shortHint} ${l.text}`;
    }).join('\n');

    return `Translate these Chinese subtitle lines to English. CRITICAL RULES:
1. Output ONLY English words - NO Chinese characters whatsoever
2. Keep translations short and conversational (3-8 words for ≤2s clips, 3-15 words for longer clips)
3. Use [LINE:N] format, one per line, nothing else

${sourceLines}`;
}

/**
 * 构建时间紧张行的重译 prompt（针对语速过快）
 */
function buildTightPrompt(problemLines) {
    // problemLines: [{idx, text, duration, targetWords}]
    const sourceLines = problemLines.map((l, i) => {
        const maxWords = Math.floor(l.duration * MAX_WPS) - 1;  // 安全词数上限
        return `[LINE:${i + 1}] (max ${maxWords} words, ${l.duration.toFixed(1)}s) ${l.text}`;
    }).join('\n');

    return `Translate these Chinese subtitle lines to English. Time is very limited - you MUST use no more than the specified word count:

${sourceLines}

Rules:
- Each translation MUST be within the max word limit shown in parentheses
- Use COLLOQUIAL, NATURAL spoken English - omit unnecessary words
- Output ONLY translations using [LINE:N] format, nothing else
- NO explanations, NO Chinese characters, just the English translation`;
}

async function main() {
    // 解析参数
    const args = process.argv.slice(2);
    let inputFile = null;
    let outputDir = null;

    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && i + 1 < args.length) {
            outputDir = args[i + 1];
            i++;
        } else if (!args[i].startsWith('--')) {
            inputFile = args[i];
        }
    }

    if (!inputFile) {
        console.log('Usage: node translate.js <input_file> [--out <output_dir>]');
        console.log('  output file will be: <input_file_base>_en.txt in the same directory');
        console.log('  or in <output_dir> if --out is specified');
        process.exit(1);
    }

    // 输出路径：默认到输入文件同目录，文件名加 _en
    const inputDir = path.dirname(inputFile);
    const outputBaseName = path.basename(inputFile, path.extname(inputFile)) + '_en.txt';
    const finalOutputDir = outputDir || inputDir;
    const outputFile = path.join(finalOutputDir, outputBaseName);

    allLines = parseFile(inputFile);
    const silenceCount = allLines.filter(l => l.isSilence).length;

    console.log(`Input:  ${inputFile}`);
    console.log(`Output: ${outputFile}`);
    console.log(`Parsed: ${allLines.length} lines (${silenceCount} silence)`);

    const toTranslate = [];
    for (let i = 0; i < allLines.length; i++) {
        if (!allLines[i].isSilence) {
            toTranslate.push(i);
        }
    }
    console.log(`To translate: ${toTranslate.length} lines\n`);

    const systemPromptBase = `You are a professional subtitle translator for spoken dialogue/dubbing.

RULES - STRICT:
1. Translate Chinese to English - ONLY the translation, nothing else
2. NEVER output Chinese characters (汪精卫→Wang Jingwei, etc.)
3. Each translated line MUST be at least 3 words and 10+ characters
4. Use COLLOQUIAL, NATURAL spoken English - like casual conversation
5. Omit unnecessary words - if it can be said in 3 words, don't use 8
6. Time is limited - each subtitle window is only 1-5 seconds
7. Output format: [LINE:1] English translation of line 1
   [LINE:2] English translation of line 2
   ... (one per line)
8. Output ONLY the translations with [LINE:N] markers, nothing else
9. Lines marked "(keep very short, ≤8 words)" MUST be 8 words or fewer`;

    const BATCH_SIZE = 15;
    let stats = { ok: 0, tight: 0, failed: 0 };
    const failedIndices = [];  // 收集需要重试的行索引
    const tightIndices = [];   // 收集需要压缩的行索引

    // ==================== 第一轮翻译 ====================
    console.log('========== 第一轮翻译 ==========\n');

    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);

        const startLine = indices[0] + 1;
        const endLine = indices[indices.length - 1] + 1;
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${startLine}-${endLine} (${indices.length} lines)...`);

        const batchLines = indices.map(idx => ({
            idx,
            text: allLines[idx].text,
            duration: allLines[idx].duration,
            ts: allLines[idx].ts
        }));

        let success = false;

        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([
                    { role: 'system', content: systemPromptBase },
                    { role: 'user', content: buildPrompt(batchLines) }
                ]);

                const translations = parseLineByLineTranslations(response, indices.length);
                const validCount = validateTranslations(translations, indices.length);

                if (validCount >= indices.length * 0.8) {
                    console.log(`  OK (${validCount}/${indices.length})`);
                    success = true;

                    fillWithAdjacent(translations, indices.length);

                    for (let i = 0; i < indices.length; i++) {
                        const idx = indices[i];
                        const lineNum = i + 1;
                        const text = translations[lineNum];
                        const dur = allLines[idx].duration;

                        if (text && !text.startsWith('[翻译失败]')) {
                            const fit = checkTimeFit(text, dur);
                            if (!fit.tight) {
                                allLines[idx].en = text;
                                allLines[idx].status = 'ok';
                                stats.ok++;
                            } else {
                                allLines[idx].en = `[⚠️时间] ${text}`;
                                allLines[idx].status = 'tight';
                                tightIndices.push(idx);
                                stats.tight++;
                            }
                        } else {
                            allLines[idx].en = `[❌失败] ${allLines[idx].text}`;
                            allLines[idx].status = 'failed';
                            failedIndices.push(idx);
                            stats.failed++;
                        }
                    }
                } else {
                    console.log(`  Only ${validCount}/${indices.length} valid lines, retry...`);
                }
            } catch (e) {
                console.log(`  Error: ${e.message}, retry...`);
            }

            if (!success) await sleep(2000 * (attempt + 1));
        }

        if (!success) {
            console.log(`  FAILED`);
            for (const idx of indices) {
                allLines[idx].en = `[❌失败] ${allLines[idx].text}`;
                allLines[idx].status = 'failed';
                failedIndices.push(idx);
                stats.failed++;
            }
        }

        writeOutput(outputFile);
    }

    // ==================== 第二轮：重译失败行 ====================
    if (failedIndices.length > 0) {
        console.log(`\n========== 第二轮：重译失败行 (${failedIndices.length} 行) ==========\n`);

        const CHUNK = 10;
        for (let i = 0; i < failedIndices.length; i += CHUNK) {
            const chunk = failedIndices.slice(i, i + CHUNK);
            const lineNums = chunk.map(idx => idx + 1);
            console.log(`  Retrying lines ${lineNums.join(', ')}...`);

            const batchLines = chunk.map(idx => ({
                idx,
                text: allLines[idx].text,
                duration: allLines[idx].duration,
                ts: allLines[idx].ts
            }));

            let success = false;
            for (let attempt = 0; attempt < 3 && !success; attempt++) {
                try {
                    const response = await callMinimax([
                        { role: 'system', content: systemPromptBase },
                        { role: 'user', content: buildRetryPrompt(batchLines) }
                    ]);

                    const translations = parseLineByLineTranslations(response, chunk.length);
                    success = translations.length > 0;

                    if (success) {
                        for (let j = 0; j < chunk.length; j++) {
                            const idx = chunk[j];
                            const text = translations[j + 1];
                            if (text && !hasChinese(text) && countWords(text) >= 2) {
                                const fit = checkTimeFit(text, allLines[idx].duration);
                                if (!fit.tight) {
                                    allLines[idx].en = text;
                                    allLines[idx].status = 'ok';
                                    stats.ok++;
                                    stats.failed--;
                                } else {
                                    allLines[idx].en = `[⚠️时间] ${text}`;
                                    allLines[idx].status = 'tight';
                                    if (!tightIndices.includes(idx)) {
                                        tightIndices.push(idx);
                                    }
                                    stats.ok++;
                                    stats.failed--;
                                }
                            }
                        }
                        console.log(`  Retry OK`);
                    }
                } catch (e) {
                    console.log(`  Retry error: ${e.message}`);
                }
                if (!success) await sleep(2000 * (attempt + 1));
            }

            writeOutput(outputFile);
        }
    }

    // ==================== 第三轮：重译时间紧张行 ====================
    if (tightIndices.length > 0) {
        console.log(`\n========== 第三轮：重译时间紧张行 (${tightIndices.length} 行) ==========\n`);

        // 去重（可能有重复的 tightIndices）
        const uniqueTight = [...new Set(tightIndices)];

        const CHUNK = 8;  // 时间紧张的重译每批少一点，更有针对性
        for (let i = 0; i < uniqueTight.length; i += CHUNK) {
            const chunk = uniqueTight.slice(i, i + CHUNK);
            const lineNums = chunk.map(idx => idx + 1);
            console.log(`  Retrying tight lines ${lineNums.join(', ')}...`);

            const problemLines = chunk.map(idx => {
                const maxWords = Math.floor(allLines[idx].duration * MAX_WPS) - 1;
                return {
                    idx,
                    text: allLines[idx].text,
                    duration: allLines[idx].duration,
                    targetWords: Math.max(3, maxWords)
                };
            });

            let success = false;
            for (let attempt = 0; attempt < 3 && !success; attempt++) {
                try {
                    const response = await callMinimax([
                        { role: 'system', content: systemPromptBase },
                        { role: 'user', content: buildTightPrompt(problemLines) }
                    ]);

                    const translations = parseLineByLineTranslations(response, chunk.length);

                    if (Object.keys(translations).length >= chunk.length * 0.7) {
                        success = true;

                        for (let j = 0; j < chunk.length; j++) {
                            const idx = chunk[j];
                            const text = translations[j + 1];
                            if (text && !hasChinese(text)) {
                                const fit = checkTimeFit(text, allLines[idx].duration);
                                if (!fit.tight) {
                                    allLines[idx].en = text;
                                    allLines[idx].status = 'ok';
                                    stats.ok++;
                                    stats.tight--;
                                } else if (attempt === 2) {
                                    // 最后一次重试还不够，保留当前结果（可能是句子本身太重要）
                                    allLines[idx].en = `[⚠️时间] ${text}`;
                                }
                            }
                        }
                        console.log(`  Tight retry OK`);
                    }
                } catch (e) {
                    console.log(`  Tight retry error: ${e.message}`);
                }
                if (!success) await sleep(2000 * (attempt + 1));
            }

            writeOutput(outputFile);
        }
    }

    // ==================== 最终报告 ====================
    console.log(`\n========== 翻译完成 ==========`);
    console.log(`✅ OK (时间合适): ${stats.ok} 行`);
    console.log(`⚠️  时间紧张:     ${stats.tight} 行`);
    console.log(`❌ 翻译失败:      ${stats.failed} 行`);
    console.log(`输出: ${outputFile}`);

    if (stats.tight > 0) {
        console.log(`\n⚠️  提示: 时间紧张的行 TTS 配音时语速会偏快，建议人工审核`);
    }
}

let allLines = [];

function writeOutput(outputFile) {
    const output = allLines.map(l => {
        if (l.isSilence) return l.ts;
        return `${l.ts} ${l.en}`;
    }).join('\n');
    fs.writeFileSync(outputFile, output, 'utf8');
}

main().catch(console.error);
