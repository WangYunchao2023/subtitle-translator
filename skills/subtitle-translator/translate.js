#!/usr/bin/env node
/**
 * Subtitle Translator - v1.7.0
 *
 * 改进点 (v1.6.1 → v1.7.0):
 * - 自动化中文路径工作流：
 *   1. 检测输入路径是否含中文字符
 *   2. 若是，自动复制到 tmp 并用安全文件名翻译
 *   3. 翻译完成后删除 tmp 文件
 *   4. 将输出重命名回原始文件名 + _en 后缀
 *   5. 输出保留在原始文件所在目录
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const API_KEY = 'sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM';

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
                start, end,
                duration: end - start,
                text,
                isSilence,
                en: '',
                status: 'pending'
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

function checkTimeFit(text, duration) {
    const words = countWords(text);
    const actualWPS = words / duration;
    return { tight: actualWPS > MAX_WPS, wps: Math.round(actualWPS * 100) / 100 };
}

function cleanSingleTranslation(text) {
    if (!text) return null;
    text = text.trim();
    text = text.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
    text = text.replace(/<think>[\s\S]*?<\/thinking>/gi, '');
    text = text.replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '');
    text = text.replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '');
    text = text.replace(/\{\{[^}]*\}\}/g, '');
    text = text.replace(/^["']|["']$/g, '');
    text = text.replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '');
    text = text.replace(/\[(?:SENTENCE|TLINE)\s*:\s*\d+\]/gi, '');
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

function parseLineByLineTranslations(response, lineCount) {
    const translations = {};
    const regex = /\[LINE:\s*(\d+)\]\s*(.+)/gi;
    let match;
    while ((match = regex.exec(response)) !== null) {
        const idx = parseInt(match[1]);
        const text = cleanSingleTranslation(match[2]);
        if (text && idx >= 1 && idx <= lineCount) {
            translations[idx] = text;
        }
    }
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
            if (words >= 2 && !hasChinese(translations[i])) validCount++;
        }
    }
    return validCount;
}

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

function buildPrompt(lines) {
    const sourceLines = lines.map((l, i) => {
        const shortHint = l.duration <= 2.0 ? ' (keep very short, ≤8 words)' : '';
        return `[LINE:${i + 1}]${shortHint} ${l.text}`;
    }).join('\n');

    const firstIdx = lines[0].idx;
    const lastIdx = lines[lines.length - 1].idx;
    let beforeLines = [], afterLines = [];

    for (let i = 1; i <= 5; i++) {
        const beforeIdx = firstIdx - i;
        if (beforeIdx >= 0 && !allLines[beforeIdx].isSilence) beforeLines.unshift(allLines[beforeIdx].text);
    }
    for (let i = 1; i <= 5; i++) {
        const afterIdx = lastIdx + i;
        if (afterIdx < allLines.length && !allLines[afterIdx].isSilence) afterLines.push(allLines[afterIdx].text);
    }

    const beforeContext = beforeLines.length > 0 ? `\nContext before: "${beforeLines.join(' ')}"` : '';
    const afterContext = afterLines.length > 0 ? `\nContext after: "${afterLines.join(' ')}"` : '';

    return `Translate these Chinese subtitle lines to English:

${sourceLines}${beforeContext}${afterContext}

Output the English translations for EACH line using [LINE:N] format. Each translation MUST be at least 3 words. Output ONLY the translations, nothing else.`;
}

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

function buildTightPrompt(problemLines) {
    const sourceLines = problemLines.map((l, i) => {
        const maxWords = Math.floor(l.duration * MAX_WPS) - 1;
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

// 检测路径是否含中文
function hasChinesePath(filepath) {
    return /[\u4e00-\u9fff]/.test(filepath);
}

// 复制到 tmp，生成唯一安全文件名
function copyToTmp(filepath) {
    const tmpDir = path.join(process.env.TEMP || process.env.TMP || 'C:\\Users\\zhaoxiuxiu\\.openclaw\\tmp', 'subtmp');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `subtitle_input_${Date.now()}.txt`);
    fs.copyFileSync(filepath, tmpFile);
    return tmpFile;
}

// 生成原始文件名 + _en 的输出路径
function getOriginalOutputPath(originalFile) {
    const dir = path.dirname(originalFile);
    const ext = path.extname(originalFile);
    const base = path.basename(originalFile, ext);
    return path.join(dir, base + '_en' + ext);
}

let allLines = [];

function writeOutput(outputPath) {
    const output = allLines.map(l => l.isSilence ? l.ts : `${l.ts} ${l.en}`).join('\n');
    fs.writeFileSync(outputPath, output, 'utf8');
}

async function main() {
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
        console.log('  Automatically handles Chinese paths: copies to tmp, translates,');
        console.log('  then renames output to <original_name>_en.txt in original dir.');
        process.exit(1);
    }

    if (!fs.existsSync(inputFile)) {
        console.error(`Error: Input file not found: ${inputFile}`);
        process.exit(1);
    }

    const originalFile = inputFile; // 保存原始路径
    const isChinesePath = hasChinesePath(inputFile);
    let tmpFile = null;

    // 中文路径：自动中转
    if (isChinesePath) {
        console.log('[Auto] Chinese path detected, using tmp workaround...\n');
        tmpFile = copyToTmp(inputFile);
        inputFile = tmpFile;
    }

    // 输出路径：默认到输入文件同目录
    const inputDir = path.dirname(inputFile);
    const outputBaseName = path.basename(inputFile, path.extname(inputFile)) + '_en.txt';
    const finalOutputDir = outputDir || inputDir;
    const outputFile = path.join(finalOutputDir, outputBaseName);

    allLines = parseFile(inputFile);
    const silenceCount = allLines.filter(l => l.isSilence).length;

    console.log(`Input:  ${isChinesePath ? originalFile : inputFile}`);
    console.log(`Output: ${isChinesePath ? getOriginalOutputPath(originalFile) : outputFile}`);
    console.log(`Parsed: ${allLines.length} lines (${silenceCount} silence)`);

    const toTranslate = allLines.filter((_, i) => !allLines[i].isSilence).map((_, i) => i);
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
    const failedIndices = [];
    const tightIndices = [];

    // ==================== 第一轮翻译 ====================
    console.log('========== 第一轮翻译 ==========\n');

    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${indices[0] + 1}-${indices[indices.length - 1] + 1} (${indices.length} lines)...`);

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
                        const text = translations[i + 1];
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
            console.log(`  Retrying lines ${chunk.map(idx => idx + 1).join(', ')}...`);
            const batchLines = chunk.map(idx => ({ idx, text: allLines[idx].text, duration: allLines[idx].duration, ts: allLines[idx].ts }));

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
                                    if (!tightIndices.includes(idx)) tightIndices.push(idx);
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
        const uniqueTight = [...new Set(tightIndices)];
        const CHUNK = 8;

        for (let i = 0; i < uniqueTight.length; i += CHUNK) {
            const chunk = uniqueTight.slice(i, i + CHUNK);
            console.log(`  Retrying tight lines ${chunk.map(idx => idx + 1).join(', ')}...`);
            const problemLines = chunk.map(idx => ({
                idx,
                text: allLines[idx].text,
                duration: allLines[idx].duration,
                targetWords: Math.max(3, Math.floor(allLines[idx].duration * MAX_WPS) - 1)
            }));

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

    // ==================== 收尾：清理 tmp + 重命名 ====================
    let finalOutputFile = outputFile;

    if (tmpFile && fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
        console.log(`\n[Cleanup] Deleted tmp file: ${tmpFile}`);

        const renamedFile = getOriginalOutputPath(originalFile);
        if (fs.existsSync(outputFile)) {
            fs.renameSync(outputFile, renamedFile);
            finalOutputFile = renamedFile;
            console.log(`[Cleanup] Renamed output to: ${renamedFile}`);
        }
    }

    // ==================== 最终报告 ====================
    console.log(`\n========== 翻译完成 ==========`);
    console.log(`✅ OK (时间合适): ${stats.ok} 行`);
    console.log(`⚠️  时间紧张:     ${stats.tight} 行`);
    console.log(`❌ 翻译失败:      ${stats.failed} 行`);
    console.log(`输出: ${finalOutputFile}`);

    if (stats.tight > 0) {
        console.log(`\n⚠️  提示: 时间紧张的行 TTS 配音时语速会偏快，建议人工审核`);
    }
}

main().catch(console.error);
