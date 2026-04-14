# Subtitle Translator Skill

**版本: v1.0.2**

## 概述

将中文字幕文件翻译为英文字幕：
- 逐行翻译，保持每行独立完整
- 静音段 `[静音 X.Xs]` 保留时间轴，字幕为空
- 批量翻译，每批 30 行

## 文件结构

```
subtitle-translator/
├── SKILL.md              # 本文件 (v1.0.0)
├── translate.js          # Node.js 核心脚本 (v1.0.0)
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

## 环境变量

需要设置 `MINIMAX_API_KEY` 环境变量：

```powershell
# Windows PowerShell
$env:MINIMAX_API_KEY = "your-api-key"

# Windows CMD
set MINIMAX_API_KEY=your-api-key

# Linux/macOS
export MINIMAX_API_KEY=your-api-key
```

## 版本历史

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
