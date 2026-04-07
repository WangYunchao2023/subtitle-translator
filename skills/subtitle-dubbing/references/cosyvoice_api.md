# CosyVoice API 详解

## 模型版本

| 模型 | 特点 | 适用场景 |
|------|------|----------|
| CosyVoice-300M-SFT | 预训练音色 | 直接使用内置音色 |
| CosyVoice-300M | Zero-shot 克隆 | 声音克隆 |
| CosyVoice-300M-Instruct | Zero-shot + 指令控制 | 配音、情感控制 |
| CosyVoice2-0.5B | 更好的质量，支持细粒度控制 | 生产环境 |
| CosyVoice3-0.5B | 跨语言、细粒度控制 | 多语言配音 |

## 快速开始

### 1. 初始化

```python
import sys
sys.path.append(r'C:\Users\zhaoxiuxiu\CosyVoice')
from cosyvoice.cli.cosyvoice import CosyVoice

# 设置模型缓存路径
import os
os.environ['MODELSCOPE_CACHE'] = r'D:\Models\modelscope'

# 加载模型
cosyvoice = CosyVoice('D:/Models/modelscope/models/iic/CosyVoice-300M-Instruct')
```

### 2. 音色克隆 (Zero-shot)

```python
# 添加自定义音色
cosyvoice.add_zero_shot_spk(
    prompt_text="希望你以后能够做的比我还好呦。",  # 参考文本
    prompt_wav="reference.wav",                     # 参考音频
    zero_shot_spk_id="my_voice"                    # 音色ID
)

# 使用克隆的音色合成
for output in cosyvoice.inference_zero_shot(
    tts_text="要合成的文本",
    prompt_text="",       # 留空
    prompt_wav="",        # 留空
    zero_shot_spk_id="my_voice"  # 使用注册的音色ID
):
    audio = output['tts_speech']
    # audio 是 torch.Tensor，shape [1, samples]
```

### 3. 情感控制 (Instruct)

```python
# 使用 instruct 控制情感
for output in cosyvoice.inference_instruct(
    tts_text="This is an exciting announcement!",
    spk_id='',            # 留空
    instruct_text="Please speak in a excited and energetic tone."
):
    audio = output['tts_speech']
```

### 4. 音色 + 情感组合

```python
# 先注册音色
cosyvoice.add_zero_shot_spk(
    prompt_text="希望你以后能够做的比我还好呦。",
    prompt_wav="reference.wav",
    zero_shot_spk_id="my_voice"
)

# 使用音色 + instruct
for output in cosyvoice.inference_instruct(
    tts_text="This is an exciting announcement!",
    spk_id='',  # 必须留空
    instruct_text="Please speak in a excited and energetic tone."
):
    # 问题：instruct 模式不支持直接指定 zero_shot_spk_id
    # 需要通过 prompt_text 和 prompt_wav 传入
    audio = output['tts_speech']
```

## API 参考

### CosyVoice 类

```python
CosyVoice(model_dir, load_jit=False, load_trt=False, fp16=False, trt_concurrent=1)
```

**参数：**
- `model_dir`: 模型目录路径或 ModelScope 模型ID
- `load_jit`: 是否加载 JIT 编译版本 (加速)
- `load_trt`: 是否加载 TensorRT 版本 (加速)
- `fp16`: 是否使用 FP16 推理 (加速，需要 GPU)
- `trt_concurrent`: TRT 并发数

### 方法

#### list_available_spks()

返回预训练音色列表。

```python
spks = cosyvoice.list_available_spks()
print(spks)  # ['中文女', '中文男', '英文女', '英文男', ...]
```

#### add_zero_shot_spk(prompt_text, prompt_wav, zero_shot_spk_id)

注册零样本音色。

```python
cosyvoice.add_zero_shot_spk(
    prompt_text="希望你以后能够做的比我还好呦。",
    prompt_wav="reference.wav",
    zero_shot_spk_id="my_voice"
)
```

#### inference_sft(tts_text, spk_id, stream=False, speed=1.0)

使用预训练音色合成。

```python
for output in cosyvoice.inference_sft(
    tts_text="你好，这是测试。",
    spk_id="中文女",  # 或 spk_id='' 使用默认
    stream=False,
    speed=1.0
):
    audio = output['tts_speech']
```

#### inference_zero_shot(tts_text, prompt_text, prompt_wav, zero_shot_spk_id='', stream=False, speed=1.0)

零样本音色克隆合成。

```python
for output in cosyvoice.inference_zero_shot(
    tts_text="要合成的英文文本",
    prompt_text="希望你以后能够做的比我还好呦。",  # 参考文本
    prompt_wav="reference.wav",                    # 参考音频
    zero_shot_spk_id="my_voice"                   # 或留空
):
    audio = output['tts_speech']
```

#### inference_instruct(tts_text, spk_id, instruct_text, stream=False, speed=1.0)

指令控制合成。

```python
for output in cosyvoice.inference_instruct(
    tts_text="This is a happy message!",
    spk_id='',  # 必须留空
    instruct_text="Please speak in a happy and cheerful tone."
):
    audio = output['tts_speech']
```

## Instruct 支持的指令

### 情感指令

```
Please speak in a {emotion} tone.
```

支持的情感：
- happy, sad, angry, surprised, fearful, disgusted, neutral
- excited, energetic, calm, relaxed
- passionate, enthusiastic

### 语速指令

```
Please speak faster.
Please speak slower.
Please speak at a moderate speed.
```

### 口音指令

```
Please speak in a {accent} accent.
- British, American, Australian
```

### 特殊效果

```
Please whisper.
Please shout.
Please speak loudly/softly.
```

### 组合指令

```
Please speak in a happy and energetic tone, slightly faster than normal.
```

## 输出格式

```python
for output in cosyvoice.inference_xxx(...):
    # output 是字典，包含：
    # - 'tts_speech': torch.Tensor, shape [1, samples]
    # - 可能包含其他元数据
    
    audio = output['tts_speech']
    sample_rate = cosyvoice.sample_rate  # 22050 Hz
    
    # 转换为 numpy
    audio_np = audio.numpy().flatten()
```

## 保存音频

```python
import torchaudio
import soundfile as sf
import numpy as np

# 方法1：使用 torchaudio
torchaudio.save("output.wav", audio, cosyvoice.sample_rate)

# 方法2：使用 soundfile
audio_np = audio.numpy().flatten()
sf.write("output.wav", audio_np, cosyvoice.sample_rate)
```

## 性能优化

### GPU 加速

```python
import torch
print(torch.cuda.is_available())  # 确认 GPU 可用

# 使用 FP16
cosyvoice = CosyVoice('model_path', fp16=True)
```

### JIT 加速

```python
# 首次调用会编译，之后会更快
cosyvoice = CosyVoice('model_path', load_jit=True)
```

## 常见问题

### Q: 如何同时使用音色克隆和情感控制？

A: CosyVoice-300M-Instruct 的 `inference_instruct` 目前不支持直接指定 `zero_shot_spk_id`。解决方案：

1. **方案1**：在 instruct_text 中描述音色特征
```python
instruct_text = "Use a deep male voice with a calm tone."
```

2. **方案2**：先生成音色样本，再用样本作为参考
```python
# 先生成克隆音色的参考音频
for out in cosyvoice.inference_zero_shot(...):
    ref_audio = out['tts_speech']

# 再用参考音频进行 instruct
for out in cosyvoice.inference_instruct(
    tts_text="...",
    spk_id='',  # 需要修改源码支持
    instruct_text="..."
):
    pass
```

3. **方案3**：使用时长匹配和语速控制模拟语调
```python
# 根据原音频每段的时长调整输出语速
for output in cosyvoice.inference_zero_shot(..., speed=1.2):
    # speed > 1 加速，< 1 减速
    pass
```

### Q: 合成声音与参考声音不像怎么办？

A: 尝试以下方法：
1. 使用更长的参考音频（5-10秒）
2. 参考音频要清晰、无噪声
3. 参考文本与目标文本语言一致
4. 换用不同的参考音频

### Q: 音频有杂音怎么办？

A: 
1. 使用 soundfile 保存而不用 torchaudio
2. 后处理进行降噪
3. 确保输入音频质量好

## 完整示例

```python
import sys
import os
import json
import numpy as np
import pysrt
import soundfile as sf
import torch
import torchaudio

sys.path.append(r'C:\Users\zhaoxiuxiu\CosyVoice')
from cosyvoice.cli.cosyvoice import CosyVoice

# 配置
MODEL_DIR = r'D:\Models\modelscope\models\iic\CosyVoice-300M-Instruct'
os.environ['MODELSCOPE_CACHE'] = r'D:\Models\modelscope'

# 1. 加载模型
print("Loading CosyVoice...")
cosyvoice = CosyVoice(MODEL_DIR, fp16=True)

# 2. 注册音色
print("Registering voice...")
cosyvoice.add_zero_shot_spk(
    prompt_text="希望你以后能够做的比我还好呦。",
    prompt_wav="reference.wav",
    zero_shot_spk_id="my_voice"
)

# 3. 加载字幕
subs = pysrt.open("english.srt", encoding='utf-8')

# 4. 加载语调数据（可选）
with open("prosody.json", 'r') as f:
    prosody_data = json.load(f)

# 5. 合成
all_audio = []
for i, sub in enumerate(subs):
    # 获取目标时长
    start = sub.start.ordinal / 1000.0
    end = sub.end.ordinal / 1000.0
    target_duration = end - start
    
    # 合成
    instruct = "Please speak in a natural tone."
    for output in cosyvoice.inference_instruct(
        tts_text=sub.text,
        spk_id='',
        instruct_text=instruct
    ):
        audio = output['tts_speech'].numpy().flatten()
    
    # 调整时长
    current_duration = len(audio) / cosyvoice.sample_rate
    if current_duration < target_duration:
        silence = np.zeros(int((target_duration - current_duration) * cosyvoice.sample_rate))
        audio = np.concatenate([audio, silence])
    elif current_duration > target_duration:
        audio = audio[:int(target_duration * cosyvoice.sample_rate)]
    
    all_audio.append(audio)
    print(f"[{i+1}/{len(subs)}] Done")

# 6. 保存
final_audio = np.concatenate(all_audio)
sf.write("dubbed.wav", final_audio, cosyvoice.sample_rate)
print("Done!")
```
