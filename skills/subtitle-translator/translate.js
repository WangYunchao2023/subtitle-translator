#!/usr/bin/env node
/**
 * Subtitle Translator - v1.7.5
 *
 * 改进点 (v1.7.4 → v1.7.5):
 * - 修复输出文件名：任何情况下（手动 tmp 复制或中文路径中转）均以原始输入文件名为输出命名基准：无论是否中转，输出文件均以原始输入文件名 + _en.txt 命名（Unterminated group）
 * - 重写 cleanSingleTranslation 的 prompt 指令过滤逻辑，用简单字符串比较替代复杂正则
 */

const https = require('https');
const fs = require('fs');
const path = require('path');

const API_KEY = 'sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM';

const MAX_WPS = 4.5;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function callMinimax(messages, retryCount = 0) {
    return new Promise((resolve, reject) => {
        const body = JSON.stringify({ model: 'MiniMax-M2.7', messages, temperature: 0.3, stream: false });
        const options = {
            hostname: 'api.minimax.chat', path: '/v1/chat/completions', method: 'POST',
            headers: { 'Authorization': `Bearer ${API_KEY}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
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
                        if (retryCount < 5) return sleep(backoffMs).then(() => callMinimax(messages, retryCount + 1)).then(resolve).catch(reject);
                        reject(new Error('Rate limit exceeded')); return;
                    }
                    if (json.error) {
                        const backoffMs = Math.min(5000 * Math.pow(2, retryCount), 30000);
                        if (retryCount < 4) { console.log(`  API error ${json.error.type || res.statusCode}, retry...`); return sleep(backoffMs).then(() => callMinimax(messages, retryCount + 1)).then(resolve).catch(reject); }
                        reject(new Error(json.error.message || JSON.stringify(json.error))); return;
                    }
                    if (json.choices && json.choices[0]) resolve(json.choices[0].message.content);
                    else reject(new Error(JSON.stringify(json)));
                } catch (e) { reject(e); }
            });
        });
        req.on('error', reject);
        req.setTimeout(300000, () => { req.destroy(); reject(new Error('timeout')); });
        req.write(body); req.end();
    });
}

function parseFile(filepath) {
    const content = fs.readFileSync(filepath, 'utf8');
    const regex = /^\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*-->\s*\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*(.*)$/;
    return content.split('\n').map(l => l.trim()).filter(l => l).map(l => {
        const m = l.match(regex); if (!m) return null;
        const text = m[3];
        const isSilence = text.includes('静音') || text.includes('[Silence') || text === '[静音]';
        return { ts: `[${m[1]}] --> [${m[2]}]`, start: parseTime(m[1]), end: parseTime(m[2]), duration: parseTime(m[2]) - parseTime(m[1]), text, isSilence, en: '', status: 'pending' };
    }).filter(s => s);
}

function parseTime(ts) { const p = ts.split(':'); return parseInt(p[0])*3600 + parseInt(p[1])*60 + parseFloat(p[2]); }
function hasChinese(str) { return /[\u4e00-\u9fff]/.test(str); }
function countWords(text) { return text.split(/\s+/).filter(w => w.length > 0).length; }
function checkTimeFit(text, duration) { const w = countWords(text); return { tight: w/duration > MAX_WPS, wps: Math.round(w/duration*100)/100 }; }

function isPromptJunk(text) {
    // 检查是否是纯 prompt 指令残留（大小写不敏感）
    const t = text.toLowerCase().trim();
    const junkPrefixes = [
        'the user', 'let me', 'here is', 'sure,', 'okay,',
        'timestamp', 'context', 'target',
        'i\'ll translate', 'i\'ll give you',
        'here is the translation', 'here is the subtitle',
        'translation:', 'subtitle:',
        'keep very short', 'max words', 'max ',  // "max 5 words" 类
    ];
    for (const prefix of junkPrefixes) {
        if (t.startsWith(prefix)) return true;
    }
    // 检查是否只包含 "(keep very short..." 或 "(max N words..." 类
    if (/^\(\s*(keep very short|max\s*\d*\s*words?)/i.test(t)) return true;
    return false;
}

function cleanSingleTranslation(text) {
    if (!text) return null;
    text = text.trim()
        .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<think>[\s\S]*?<\/thinking>/gi, '')
        .replace(/\s*[-–—]\s*["']?(This|This is|This seems|It seems|which means|translate|unclear).*$/gi, '')
        .replace(/\s*\([^)]*(?:translate|unclear|incomplete)[^)]*\)/gi, '')
        .replace(/\{\{[^}]*\}\}/g, '')
        .replace(/^["']|["']$/g, '')
        .replace(/^(the speaker|this segment|the content|key points|let me translate|here'?s? (the )?translation|translation( is)?:?\s*)/gi, '')
        .replace(/^(they (are|were|is) (discussing|talking about|saying)|the (speaker|video|segment) (is )?(discussing|talking about|about)|this (is |is about )?(why|how|what|when|where|who))/gi, '')
        .trim();
    // v1.7.3: 清理 [LINE:N] 和 [⚠️...] 标记
    text = text.replace(/\[LINE:\s*\d+\]/gi, '').trim();
    text = text.replace(/\[⚠️[^\]]*\]/gi, '').trim();
    // v1.7.3: 用简单字符串检查替代复杂正则
    if (isPromptJunk(text)) return null;
    if (hasChinese(text)) { const e = text.replace(/[\u4e00-\u9fff].*$/, '').trim(); return e.length > 2 ? e : null; }
    if (text.length < 2) return null;
    return text;
}

function parseLineByLineTranslations(response, lineCount) {
    const translations = {};
    const regex = /\[LINE:\s*(\d+)\]\s*(.+)/gi; let match;
    while ((match = regex.exec(response)) !== null) { const idx = parseInt(match[1]); const t = cleanSingleTranslation(match[2]); if (t && idx >= 1 && idx <= lineCount) translations[idx] = t; }
    if (Object.keys(translations).length < lineCount * 0.7) {
        const raw = response.split('\n').map(l => l.trim()).filter(l => l && !/^\[LINE:\s*\d+\]$/i.test(l));
        for (let i = 0; i < Math.min(raw.length, lineCount); i++) { const c = cleanSingleTranslation(raw[i]); if (c && !translations[i+1]) translations[i+1] = c; }
    }
    return translations;
}

function validateTranslations(translations, lineCount) {
    let validCount = 0;
    for (let i = 1; i <= lineCount; i++) if (translations[i]) { const w = countWords(translations[i]); if (w >= 2 && !hasChinese(translations[i])) validCount++; }
    return validCount;
}

function fillWithAdjacent(translations, lineCount) {
    for (let i = 1; i <= lineCount; i++) {
        if (!translations[i] || hasChinese(translations[i]) || translations[i].length < 2) {
            let prev = null, next = null;
            for (let j = i-1; j >= 1; j--) if (translations[j] && !hasChinese(translations[j]) && translations[j].length >= 2) { prev = translations[j]; break; }
            for (let j = i+1; j <= lineCount; j++) if (translations[j] && !hasChinese(translations[j]) && translations[j].length >= 2) { next = translations[j]; break; }
            translations[i] = prev || next || null;
        }
    }
}

function buildPrompt(lines) {
    const src = lines.map((l, i) => `[LINE:${i+1}]${l.duration <= 2.0 ? ' (keep very short, ≤8 words)' : ''} ${l.text}`).join('\n');
    const firstIdx = lines[0].idx, lastIdx = lines[lines.length - 1].idx;
    let before = [], after = [];
    for (let i = 1; i <= 5; i++) { const idx = firstIdx - i; if (idx >= 0 && !allLines[idx].isSilence) before.unshift(allLines[idx].text); }
    for (let i = 1; i <= 5; i++) { const idx = lastIdx + i; if (idx < allLines.length && !allLines[idx].isSilence) after.push(allLines[idx].text); }
    const bctx = before.length > 0 ? `\nContext before: "${before.join(' ')}"` : '';
    const actx = after.length > 0 ? `\nContext after: "${after.join(' ')}"` : '';
    return `Translate these Chinese subtitle lines to English:\n\n${src}${bctx}${actx}\n\nOutput the English translations for EACH line using [LINE:N] format. Each translation MUST be at least 3 words. Output ONLY the translations, nothing else.`;
}

function buildRetryPrompt(lines) {
    const src = lines.map((l, i) => `[LINE:${i+1}]${l.duration <= 2.0 ? ' (keep very short, ≤8 words)' : ''} ${l.text}`).join('\n');
    return `Translate these Chinese subtitle lines to English. CRITICAL RULES:\n1. Output ONLY English words - NO Chinese characters whatsoever\n2. Keep translations short and conversational (3-8 words for ≤2s clips, 3-15 words for longer clips)\n3. Use [LINE:N] format, one per line, nothing else\n\n${src}`;
}

function buildTightPrompt(problemLines) {
    const src = problemLines.map((l, i) => `[LINE:${i+1}] (max ${Math.floor(l.duration * MAX_WPS) - 1} words, ${l.duration.toFixed(1)}s) ${l.text}`).join('\n');
    return `Translate these Chinese subtitle lines to English. Time is very limited - you MUST use no more than the specified word count:\n\n${src}\n\nRules:\n- Each translation MUST be within the max word limit shown in parentheses\n- Use COLLOQUIAL, NATURAL spoken English - omit unnecessary words\n- Output ONLY translations using [LINE:N] format, nothing else\n- NO explanations, NO Chinese characters, just the English translation`;
}

function hasChinesePath(filepath) { return /[\u4e00-\u9fff]/.test(filepath); }

function copyToTmp(filepath) {
    const tmpDir = path.join(process.env.TEMP || process.env.TMP || 'C:\\Users\\zhaoxiuxiu\\.openclaw\\tmp', 'subtmp');
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
    const tmpFile = path.join(tmpDir, `subtitle_input_${Date.now()}.txt`);
    fs.copyFileSync(filepath, tmpFile);
    return tmpFile;
}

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
    let inputFile = null, outputDir = null;
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--out' && i + 1 < args.length) { outputDir = args[i + 1]; i++; }
        else if (!args[i].startsWith('--')) inputFile = args[i];
    }

    if (!inputFile) { console.log('Usage: node translate.js <input_file> [--out <output_dir>]'); process.exit(1); }
    if (!fs.existsSync(inputFile)) { console.error(`Error: Input file not found: ${inputFile}`); process.exit(1); }

    const rawInputFile = inputFile;  // raw CLI arg, never modified for output naming
    const originalFile = inputFile;
    const isChinesePath = hasChinesePath(inputFile);
    let tmpFile = null;

    if (isChinesePath) {
        console.log('[Auto] Chinese path detected, using tmp workaround...\n');
        tmpFile = copyToTmp(inputFile);
        inputFile = tmpFile;
    }

    const inputDir = path.dirname(inputFile);
    const outputBaseName = path.basename(rawInputFile, path.extname(rawInputFile)) + '_en.txt';
    const finalOutputDir = outputDir || inputDir;
    const outputFile = path.join(finalOutputDir, outputBaseName);

    allLines = parseFile(inputFile);
    const silenceCount = allLines.filter(l => l.isSilence).length;

    console.log(`Input:  ${isChinesePath ? originalFile : inputFile}`);
    console.log(`Output: ${getOriginalOutputPath(rawInputFile)}`);
    console.log(`Parsed: ${allLines.length} lines (${silenceCount} silence)`);

    const toTranslate = allLines.map((item, i) => ({ item, i })).filter(({ item }) => !item.isSilence).map(({ i }) => i);
    console.log(`To translate: ${toTranslate.length} lines\n`);

    const systemPromptBase = `You are a professional subtitle translator for spoken dialogue/dubbing.\n\nRULES - STRICT:\n1. Translate Chinese to English - ONLY the translation, nothing else\n2. NEVER output Chinese characters (汪精卫→Wang Jingwei, etc.)\n3. Each translated line MUST be at least 3 words and 10+ characters\n4. Use COLLOQUIAL, NATURAL spoken English - like casual conversation\n5. Omit unnecessary words - if it can be said in 3 words, don't use 8\n6. Time is limited - each subtitle window is only 1-5 seconds\n7. Output format: [LINE:1] English translation of line 1\n   [LINE:2] English translation of line 2\n   ... (one per line)\n8. Output ONLY the translations with [LINE:N] markers, nothing else\n9. Lines marked "(keep very short, ≤8 words)" MUST be 8 words or fewer`;

    const BATCH_SIZE = 15;
    let stats = { ok: 0, tight: 0, failed: 0 };
    const failedIndices = [], tightIndices = [];

    console.log('========== 第一轮翻译 ==========\n');
    for (let batchStart = 0; batchStart < toTranslate.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, toTranslate.length);
        const indices = toTranslate.slice(batchStart, batchEnd);
        console.log(`[Batch ${Math.floor(batchStart / BATCH_SIZE) + 1}] Lines ${indices[0]+1}-${indices[indices.length-1]+1} (${indices.length} lines)...`);
        const batchLines = indices.map(idx => ({ idx, text: allLines[idx].text, duration: allLines[idx].duration, ts: allLines[idx].ts }));

        let success = false;
        for (let attempt = 0; attempt < 4 && !success; attempt++) {
            try {
                const response = await callMinimax([{ role: 'system', content: systemPromptBase }, { role: 'user', content: buildPrompt(batchLines) }]);
                const translations = parseLineByLineTranslations(response, indices.length);
                const validCount = validateTranslations(translations, indices.length);
                if (validCount >= indices.length * 0.8) {
                    console.log(`  OK (${validCount}/${indices.length})`);
                    success = true;
                    fillWithAdjacent(translations, indices.length);
                    for (let i = 0; i < indices.length; i++) {
                        const idx = indices[i], text = translations[i+1], dur = allLines[idx].duration;
                        if (text && !text.startsWith('[翻译失败]')) {
                            const fit = checkTimeFit(text, dur);
                            if (!fit.tight) { allLines[idx].en = text; allLines[idx].status = 'ok'; stats.ok++; }
                            else { allLines[idx].en = `[⚠️时间] ${text}`; allLines[idx].status = 'tight'; tightIndices.push(idx); stats.tight++; }
                        } else { allLines[idx].en = `[❌失败] ${allLines[idx].text}`; allLines[idx].status = 'failed'; failedIndices.push(idx); stats.failed++; }
                    }
                } else console.log(`  Only ${validCount}/${indices.length} valid lines, retry...`);
            } catch (e) { console.log(`  Error: ${e.message}, retry...`); }
            if (!success) await sleep(2000 * (attempt + 1));
        }
        if (!success) { console.log(`  FAILED`); for (const idx of indices) { allLines[idx].en = `[❌失败] ${allLines[idx].text}`; allLines[idx].status = 'failed'; failedIndices.push(idx); stats.failed++; } }
        writeOutput(outputFile);
    }

    if (failedIndices.length > 0) {
        console.log(`\n========== 第二轮：重译失败行 (${failedIndices.length} 行) ==========\n`);
        for (let i = 0; i < failedIndices.length; i += 10) {
            const chunk = failedIndices.slice(i, i + 10);
            console.log(`  Retrying lines ${chunk.map(idx => idx+1).join(', ')}...`);
            const batchLines = chunk.map(idx => ({ idx, text: allLines[idx].text, duration: allLines[idx].duration }));
            let success = false;
            for (let attempt = 0; attempt < 3 && !success; attempt++) {
                try {
                    const response = await callMinimax([{ role: 'system', content: systemPromptBase }, { role: 'user', content: buildRetryPrompt(batchLines) }]);
                    const translations = parseLineByLineTranslations(response, chunk.length);
                    success = translations.length > 0;
                    if (success) {
                        for (let j = 0; j < chunk.length; j++) {
                            const idx = chunk[j], text = translations[j+1];
                            if (text && !hasChinese(text) && countWords(text) >= 2) {
                                const fit = checkTimeFit(text, allLines[idx].duration);
                                if (!fit.tight) { allLines[idx].en = text; allLines[idx].status = 'ok'; stats.ok++; stats.failed--; }
                                else { allLines[idx].en = `[⚠️时间] ${text}`; allLines[idx].status = 'tight'; if (!tightIndices.includes(idx)) tightIndices.push(idx); stats.ok++; stats.failed--; }
                            }
                        }
                        console.log(`  Retry OK`);
                    }
                } catch (e) { console.log(`  Retry error: ${e.message}`); }
                if (!success) await sleep(2000 * (attempt + 1));
            }
            writeOutput(outputFile);
        }
    }

    if (tightIndices.length > 0) {
        console.log(`\n========== 第三轮：重译时间紧张行 (${tightIndices.length} 行) ==========\n`);
        const uniqueTight = [...new Set(tightIndices)];
        for (let i = 0; i < uniqueTight.length; i += 8) {
            const chunk = uniqueTight.slice(i, i + 8);
            console.log(`  Retrying tight lines ${chunk.map(idx => idx+1).join(', ')}...`);
            const problemLines = chunk.map(idx => ({ idx, text: allLines[idx].text, duration: allLines[idx].duration, targetWords: Math.max(3, Math.floor(allLines[idx].duration * MAX_WPS) - 1) }));
            let success = false;
            for (let attempt = 0; attempt < 3 && !success; attempt++) {
                try {
                    const response = await callMinimax([{ role: 'system', content: systemPromptBase }, { role: 'user', content: buildTightPrompt(problemLines) }]);
                    const translations = parseLineByLineTranslations(response, chunk.length);
                    if (Object.keys(translations).length >= chunk.length * 0.7) {
                        success = true;
                        for (let j = 0; j < chunk.length; j++) {
                            const idx = chunk[j], text = translations[j+1];
                            if (text && !hasChinese(text)) {
                                const fit = checkTimeFit(text, allLines[idx].duration);
                                if (!fit.tight) { allLines[idx].en = text; allLines[idx].status = 'ok'; stats.ok++; stats.tight--; }
                                else if (attempt === 2) allLines[idx].en = `[⚠️时间] ${text}`;
                            }
                        }
                        console.log(`  Tight retry OK`);
                    }
                } catch (e) { console.log(`  Tight retry error: ${e.message}`); }
                if (!success) await sleep(2000 * (attempt + 1));
            }
            writeOutput(outputFile);
        }
    }

    let finalOutputFile = outputFile;
    const usedTmpCopy = (tmpFile && fs.existsSync(tmpFile));
    if (usedTmpCopy) {
        fs.unlinkSync(tmpFile);
        console.log(`\n[Cleanup] Deleted tmp file: ${tmpFile}`);
        const renamedFile = getOriginalOutputPath(rawInputFile);
        if (fs.existsSync(outputFile)) {
            fs.copyFileSync(outputFile, renamedFile);
            fs.unlinkSync(outputFile);
            finalOutputFile = renamedFile;
            console.log(`[Cleanup] Copied output to: ${renamedFile}`);
        }
    }

    // v1.7.2: 生成具体问题行号列表
    const failedLines = allLines.map((l, i) => l.status === 'failed' ? i + 1 : null).filter(n => n);
    const tightLines = allLines.map((l, i) => l.status === 'tight' ? i + 1 : null).filter(n => n);

    console.log(`\n========== 翻译完成 ==========`);
    console.log(`✅ OK (时间合适): ${stats.ok} 行`);
    console.log(`⚠️  时间紧张:     ${stats.tight} 行`);
    console.log(`❌ 翻译失败:      ${stats.failed} 行`);
    console.log(`输出: ${finalOutputFile}`);

    if (tightLines.length > 0) {
        console.log(`\n⚠️  时间紧张的行（语速偏快，建议人工审核）:`);
        console.log(`   行号: ${tightLines.join(', ')}`);
    }
    if (failedLines.length > 0) {
        console.log(`\n❌ 翻译失败的行（原文保留，需人工翻译）:`);
        console.log(`   行号: ${failedLines.join(', ')}`);
    }
    if (stats.tight > 0) console.log(`\n⚠️  提示: 时间紧张的行 TTS 配音时语速会偏快，建议人工审核`);
}

main().catch(console.error);
