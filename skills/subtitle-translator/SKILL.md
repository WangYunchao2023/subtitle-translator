---
name: subtitle-translator
description: "将中文字幕文件翻译为英文字幕，逐行翻译并保持时间轴。适用于用户请求翻译字幕文件时。"
---

# Subtitle Translator Skill

**版本: v1.6.1**

## 概述

将中文字幕文件翻译为英文字幕：
- 逐行翻译，保持每行独立完整
- 静音段 `[静音 X.Xs]` 保留时间轴，字幕为空
- 批量翻译，每批 15 行
- 输出文件名：`原文件名_en.txt`

## 文件结构

```
subtitle-translator/
├── SKILL.md              # 本文件 (v1.6.1)
├── translate.js          # Node.js 核心脚本 (v1.6.1)
└── subtitle_translator.ps1 # PowerShell 版本
```

## 使用方法

```bash
# 基本用法：输出到输入文件同目录
node translate.js "字幕文件.txt"

# 指定输出目录
node translate.js "字幕文件.txt" --out "D:\输出目录"

# 示例（PowerShell 5.x 请用 ; 分隔，不要用 &&）
cd "C:\Users\zhaoxiuxiu\.openclaw\workspace\skills\subtitle-translator" ; node translate.js "E:\AudioVideo\9 配音\1汪精卫为何被认为说不通的汉奸_fixed-核对.txt"
```

**输出文件**：`原文件名_en.txt`（与输入文件同目录，或 `--out` 指定目录）

## 核心逻辑

### 翻译策略
- 批量翻译：每批 15 行
- 上下文：前后各 1 行作为连贯性参考
- 每行独立翻译成完整句子
- 索索格式：`[LINE:N]` (1-based，避免 LINE:0 问题)

### API 配置
- API: `https://api.minimax.chat/v1/chat/completions`
- Model: `MiniMax-M2.7`
- 超时: 300s
- 自动重试: 最多 4 次

### 输出清洗
- 移除 `[LINE:N]` 标记残留
- 检测并标记翻译失败行 `[❌失败]`

### 三轮翻译机制
1. **第一轮**：批量翻译所有行
2. **第二轮**：只重译失败行（中文残留/输出异常）
3. **第三轮**：只重译时间紧张行（语速 WPS>4.5）

## 已知限制

1. API 超时可能需要重试
2. 极少数行可能翻译失败
3. 上下文有限，仅前后各 1 行
4. PowerShell 5.x 下命令请用 `;` 分隔，避免 `&&` 的路径解析 bug

## API Key

`sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM`

## 版本历史

### v1.6.1
- **新增 `--out` 参数**：可选指定输出目录
- **输出命名改为 `{原文件名_en.txt}`**：替换原来固定的 `merged_video_en.txt`
- 修复 PowerShell 5.x 路径解析问题（命令分隔用 `;` 代替 `&&`）

### v1.6.0
- **多轮重译机制**：第一轮翻译 → 检测问题行 → 第二轮只重译失败行 → 第三轮只重译时间紧张行
- **分类重译 prompt**：失败行用"纯英文、短句"prompt；紧张行用"限制词数"prompt
- 保留 TTS 时间校验（MAX_WPS 4.5）、邻近插值、三类报告
