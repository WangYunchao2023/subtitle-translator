---
name: subtitle-dubbing
metadata:
  version: 1.0.0
description: 视频配音音频合成 - 根据字幕时间轴和参考音频，用 CosyVoice Zero-shot 音色克隆生成配音。支持 GPU fp16 加速、断点续跑。触发场景：给视频配音、配音合成、字幕转配音、voice clone、CosyVoice 相关任务。
---

# Subtitle Dubbing - 配音音频合成

**版本: v1.0.0**（[CHANGELOG.md](CHANGELOG.md)）

**本 skill 只负责：根据字幕时间轴生成配音音频，不涉及字幕生成、视频合并、烧录。**

## 环境要求

| 工具 | 路径 |
|------|------|
| Python (whisperx环境) | `D:\Anaconda3\envs\whisperx\python.exe` |
| CosyVoice 代码 | `C:\Users\zhaoxiuxiu\CosyVoice` |
| CosyVoice 模型 | `D:\Models\modelscope\models\iic\CosyVoice-300M-Instruct` |

## ⚠️ 核心规则：fp16=True

CosyVoice **必须**用 `fp16=True`，否则即使 `torch.cuda.is_available()=True` 也会在 CPU 上跑，速度极慢。

```python
# ✅ 正确
cosyvoice = CosyVoice(model_dir, fp16=True)

# ❌ 错误
cosyvoice = CosyVoice(model_dir, fp16=False)
```

## 流程

```
输入: .srt 字幕文件 + 参考音频
  ↓
Step 1: 解析字幕时间轴
  ↓
Step 2: CosyVoice 配音合成 (GPU fp16, 支持断点续跑)
  ↓
输出: dubbed.wav
```

## 使用方式

```bash
# 基础用法
python scripts/dubbing_pipeline.py --subs <字幕.srt> --ref <参考音频> --ref-text "参考音频对应的文本"

# 断点续跑（中断后继续）
python scripts/dubbing_pipeline.py --subs <字幕.srt> --ref <参考音频> --ref-text "..." --resume

# 指定输出路径
python scripts/dubbing_pipeline.py --subs <字幕.srt> --ref <参考音频> --ref-text "..." --output <输出.wav>
```

## 参数说明

| 参数 | 必填 | 说明 |
|------|------|------|
| `--subs` | ✅ | 字幕文件路径（.srt 格式） |
| `--ref` | ✅ | 参考音频路径（.wav/.mp3） |
| `--ref-text` | ✅ | 参考音频对应的文本 |
| `--output` | ❌ | 输出音频路径（默认: dubbed.wav） |
| `--resume` | ❌ | 从断点续跑 |
| `--gpu-id` | ❌ | GPU ID（默认 0） |

## GPU 检查

```bash
python scripts/gpu_check.py
```

## 输出

| 文件 | 说明 |
|------|------|
| `dubbed.wav` | 合成后的配音音频（单声道，22050Hz） |
| `.dubbing_checkpoint.json` | 断点文件（完成后自动删除） |

## 脚本位置

```
skills/subtitle-dubbing/
├── SKILL.md
├── CHANGELOG.md               # 版本变更记录
├── references/
│   └── cosyvoice_api.md      # CosyVoice API 详解
└── scripts/
    ├── dubbing_pipeline.py    # 主合成脚本
    └── gpu_check.py          # GPU 检查
```
