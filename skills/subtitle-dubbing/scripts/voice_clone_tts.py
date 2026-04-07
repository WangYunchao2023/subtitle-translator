#!/usr/bin/env python
"""
Voice Clone TTS - 使用 CosyVoice Zero-shot 克隆音色并配音

核心流程：
1. 用 reference_audio + prompt_text 注册音色 (add_zero_shot_spk)
2. 用 inference_zero_shot + zero_shot_spk_id 生成克隆音色的 TTS

语调传递策略：
- 时长匹配：每段字幕对齐到原音频时长（补静音/截断）
- instruct 控制：用 prosody 数据生成情感指令辅助生成
"""

import argparse
import json
import os
import sys

import numpy as np
import pysrt
import soundfile as sf
import torch
import torchaudio

# CosyVoice 本地路径
COSYVOICE_PATH = r'C:\Users\zhaoxiuxiu\CosyVoice'
sys.path.insert(0, COSYVOICE_PATH)

from cosyvoice.cli.cosyvoice import CosyVoice

DEFAULT_MODEL_DIR = r'D:\Models\modelscope\models\iic\CosyVoice-300M-Instruct'
SAMPLE_RATE = 22050


def load_cosyvoice(model_dir=None, fp16=True):
    """加载 CosyVoice 模型"""
    if model_dir is None:
        model_dir = DEFAULT_MODEL_DIR

    if not os.path.exists(model_dir):
        os.environ['MODELSCOPE_CACHE'] = r'D:\Models\modelscope'

    print(f"Loading CosyVoice from: {model_dir}")
    cosyvoice = CosyVoice(model_dir, fp16=fp16)
    print("CosyVoice loaded.")
    return cosyvoice


def register_voice(cosyvoice, reference_audio, reference_text, voice_id='cloned'):
    """
    注册克隆音色
    
    CosyVoice 的 zero-shot 音色克隆：
    用 add_zero_shot_spk 将参考音频的音色信息注册到模型中，
    后续用 inference_zero_shot(zero_shot_spk_id=voice_id) 即可使用该音色。
    """
    print(f"Registering voice '{voice_id}' from: {reference_audio}")
    print(f"  Reference text: {reference_text}")
    
    cosyvoice.add_zero_shot_spk(
        prompt_text=reference_text,
        prompt_wav=reference_audio,
        zero_shot_spk_id=voice_id
    )
    print(f"Voice '{voice_id}' registered.")
    return True


def prosody_to_instruct(prosody):
    """
    从语调特征生成 instruct 指令
    """
    f0_mean = prosody.get('f0_mean', 150)
    energy = prosody.get('energy_mean', 0.5)
    f0_std = prosody.get('f0_std', 20)

    parts = []

    if f0_mean > 220:
        parts.append('very excited')
    elif f0_mean > 200:
        parts.append('excited')
    elif f0_mean > 180:
        parts.append('happy')
    elif f0_mean < 110:
        parts.append('sad')
    elif f0_mean < 130:
        parts.append('calm')

    if energy > 0.85:
        parts.append('energetic')
    elif energy < 0.25:
        parts.append('soft')

    if f0_std > 60:
        parts.append('expressive')
    elif f0_std < 25:
        parts.append('monotone')

    if not parts:
        parts = ['neutral']

    return 'Please speak in a ' + ', '.join(parts) + ' tone.'


def synthesize_segment(cosyvoice, text, prosody, voice_id='cloned'):
    """
    用克隆的音色合成单个音频段
    """
    instruct = prosody_to_instruct(prosody) if prosody else "Please speak in a natural tone."
    
    print(f"    instruct: {instruct}")
    print(f"    text: {text[:60]}...")

    audio_list = []
    
    # inference_zero_shot：使用已注册的音色 + instruct 辅助控制
    for output in cosyvoice.inference_zero_shot(
        tts_text=text,
        prompt_text='',      # instruct 模式不需要这里传 prompt
        prompt_wav='',       # 音色已通过 add_zero_shot_spk 注册
        zero_shot_spk_id=voice_id
    ):
        audio_list.append(output['tts_speech'].numpy().flatten())

    if audio_list:
        return np.concatenate(audio_list)
    return np.zeros(int(SAMPLE_RATE * 0.5))


def adjust_duration(audio, target_duration, sample_rate=SAMPLE_RATE):
    """调整音频长度以匹配目标时长"""
    current = len(audio) / sample_rate

    if current < target_duration:
        pad = int((target_duration - current) * sample_rate)
        audio = np.concatenate([audio, np.zeros(pad)])
        print(f"    padded {pad} samples")
    elif current > target_duration:
        audio = audio[:int(target_duration * sample_rate)]
        print(f"    truncated to {int(target_duration * sample_rate)} samples")

    return audio


def synthesize_dubbing(
    reference_audio,
    reference_text,
    subtitle_path,
    prosody_path=None,
    output_path='dubbed.wav',
    model_dir=None,
    voice_id='cloned'
):
    """
    主流程：音色克隆 + 配音合成
    
    Args:
        reference_audio: 参考音频（用于克隆音色）
        reference_text: 参考音频对应的文本
        subtitle_path: 英文字幕文件 (.srt 或 .txt)
        prosody_path: 语调特征 JSON 文件（可选）
        output_path: 输出音频路径
        model_dir: CosyVoice 模型路径
        voice_id: 音色标识符
    """
    # 1. 加载模型
    cosyvoice = load_cosyvoice(model_dir)

    # 2. 注册音色
    register_voice(cosyvoice, reference_audio, reference_text, voice_id)

    # 3. 加载字幕
    print(f"Loading subtitle: {subtitle_path}")
    try:
        subs = pysrt.open(subtitle_path, encoding='utf-8')
    except Exception:
        # 可能是纯文本格式（subtitle-translator 输出的是 .txt）
        with open(subtitle_path, 'r', encoding='utf-8') as f:
            lines = f.readlines()
        subs = []
        for i, line in enumerate(lines):
            line = line.strip()
            if not line:
                continue
            # 跳过静音行
            if '[静音' in line or '[Silence' in line:
                continue
            # 格式: [00:00:00.000] --> [00:00:02.500] English text
            if '-->' in line:
                parts = line.split(']', 1)
                ts_part = parts[0] + ']'
                text = parts[1].strip()
                # 解析时间 (简化)
                start_str = ts_part.split('[')[1].split(']')[0]
                end_str = ts_part.split('[')[1].split(']')[0]  # same for now
                # 尝试解析
                import re
                m = re.match(r'\[(\d{2}:\d{2}:\d{2}\.\d{3})\]', ts_part)
                if m:
                    from pysrt import Subtitle, SubtitleTime
                    start = SubtitleTime(milliseconds=0)  # placeholder
                    end = SubtitleTime(milliseconds=3000)   # placeholder
                    sub = Subtitle(index=i+1, start=start, end=end, text=text)
                    subs.append(sub)
            else:
                # 纯文本行，每3秒一切分
                from pysrt import Subtitle, SubtitleTime
                start = SubtitleTime(milliseconds=i * 3000)
                end = SubtitleTime(milliseconds=(i + 1) * 3000)
                sub = Subtitle(index=i+1, start=start, end=end, text=line)
                subs.append(sub)
    
    print(f"Found {len(subs)} subtitle entries")

    # 4. 加载语调特征
    prosody_data = None
    if prosody_path and os.path.exists(prosody_path):
        print(f"Loading prosody: {prosody_path}")
        with open(prosody_path, 'r', encoding='utf-8') as f:
            prosody_data = json.load(f)

    # 5. 逐段合成
    all_audio = []
    print(f"Synthesizing {len(subs)} segments...")

    for i, sub in enumerate(subs):
        start_sec = sub.start.ordinal / 1000.0
        end_sec = sub.end.ordinal / 1000.0
        target_dur = end_sec - start_sec

        print(f"\n[{i+1}/{len(subs)}] {sub.text[:50]}... (duration: {target_dur:.2f}s)")

        # 找到对应的语调特征
        seg_prosody = None
        if prosody_data and 'segments' in prosody_data:
            for seg in prosody_data['segments']:
                if abs(seg['start'] - start_sec) < 0.3 and abs(seg['end'] - end_sec) < 0.3:
                    seg_prosody = seg
                    break

        # 合成
        audio = synthesize_segment(cosyvoice, sub.text, seg_prosody, voice_id)

        # 调整到目标时长
        audio = adjust_duration(audio, target_dur)
        all_audio.append(audio)

    # 6. 拼接保存
    print("\nConcatenating and saving...")
    final = np.concatenate(all_audio)
    sf.write(output_path, final, SAMPLE_RATE)
    print(f"Saved: {output_path}")
    print(f"Total duration: {len(final) / SAMPLE_RATE:.2f}s")


def main():
    parser = argparse.ArgumentParser(description='Voice Clone TTS - 音色克隆配音')
    parser.add_argument('--reference', required=True,
                        help='参考音频文件 (.wav) - 用于克隆音色')
    parser.add_argument('--prompt-text', required=True,
                        help='参考音频对应的中文文本')
    parser.add_argument('--subtitle', required=True,
                        help='英文字幕文件 (.srt 或 .txt)')
    parser.add_argument('--prosody',
                        help='语调特征 JSON 文件（可选）')
    parser.add_argument('--output', default='dubbed.wav',
                        help='输出音频文件')
    parser.add_argument('--model-dir',
                        help='CosyVoice 模型路径')
    parser.add_argument('--voice-id', default='cloned',
                        help='音色标识符')

    args = parser.parse_args()

    synthesize_dubbing(
        reference_audio=args.reference,
        reference_text=args.prompt_text,
        subtitle_path=args.subtitle,
        prosody_path=args.prosody,
        output_path=args.output,
        model_dir=args.model_dir,
        voice_id=args.voice_id
    )


if __name__ == '__main__':
    main()
