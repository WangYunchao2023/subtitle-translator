# Subtitle Translator Skill

**版本: v1.6.0**

## 概述

将中文字幕文件翻译为英文字幕：
- 逐行翻译，保持每行独立完整
- 静音段 `[静音 X.Xs]` 保留时间轴，字幕为空
- 批量翻译，每批 30 行

## 文件结构

```
subtitle-translator/
├── SKILL.md              # 本文件 (v1.6.0)
├── translate.js          # Node.js 核心脚本 (v1.6.0)
└── subtitle_translator.ps1 # PowerShell 版本
```

## 使用方法

```bash
node translate.js "merged_video.txt"
```

输出：`merged_video_en.txt`

## 核心逻辑

### 翻译策略
- 批量翻译：每批 30 行
- 上下文：前后各 1 行作为连贯性参考
- 每行独立翻译成完整句子
- 索引格式：`[SENTENCE:N]` (1-based，避免 LINE:0 问题)

### API 配置
- API: `https://api.minimax.chat/v1/chat/completions`
- Model: `MiniMax-M2.7`
- 超时: 300s
- 自动重试: 最多 4 次

### 输出清洗
- 移除 `[SENTENCE:N]` 标记残留
- 检测并标记翻译失败行 `[翻译失败]`

## 已知限制

1. API 超时可能需要重试
2. 极少数行可能翻译失败
3. 上下文有限，仅前后各 1 行

## API Key

`sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM`

## 版本历史

### v1.6.0
- **多轮重译机制**：第一轮翻译 → 检测问题行 → 第二轮只重译失败行 → 第三轮只重译时间紧张行
- **分类重译 prompt**：失败行用"纯英文、短句"prompt；紧张行用"限制词数"prompt
- 保留 v19 的 TTS 时间校验（MAX_WPS 4.5）、邻近插值、三类报告

### v1.1.0
- **TTS 时间校验**：检查翻译是否能在规定时间内读完（以 2.8 WPS 估算）
- **短窗口短句引导**：≤2s 的字幕窗口 prompt 里引导输出 ≤8 词
- **中文残留严格检测**：含任何中文中文字符直接标记失败（不提取英文部分）
- **邻近翻译插值**：失败行使用相邻有效翻译填补
- **三类状态报告**：✅ OK / ⚠️ 时间紧张 / ❌ 翻译失败

### v1.0.2
- 翻译更简短、口语化
- 适合配音/字幕时间限制
- 使用自然的 spoken English

### v1.0.1
- 修复输出格式：保留方括号 `[00:00:00.010] --> [00:00:02.210]`

### v1.0.0
- 初始版本
- 逐行翻译，每批 30 行
- SENTENCE:N 索引格式
- 基本的错误处理和重试机制
