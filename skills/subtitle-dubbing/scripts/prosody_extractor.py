#!/usr/bin/env python
"""
Prosody Extractor - 提取音频的音高(F0)、能量、语速等语调特征

基于中文字幕文件的时间戳，从对应音频段落中提取：
- F0 (基频) 的统计特征：均值、标准差、最小值、最大值
- 能量特征：均值、标准差
- 语速：字符/秒

输出 JSON 格式，便于后续配音时进行语调控制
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

# 可选的依赖，用于 F0 提取
try:
    import pyworld as pw
    HAS_PYWORLD = True
except ImportError:
    HAS_PYWORLD = False
    print("Warning: pyworld not installed, F0 extraction will use basic method")

try:
    import parselmouth
    HAS_PARSELMOUTH = True
except ImportError:
    HAS_PARSELMOUTH = False


def extract_f0_pyworld(audio, sample_rate):
    """使用 pyworld 提取 F0"""
    audio = audio.astype(np.float64)
    f0, t = pw.harvest(audio, sample_rate, f0_floor=50, f0_ceil=600, f0fsize=1024)
    return f0, t


def extract_f0_basic(audio, sample_rate):
    """基础 F0 提取方法（当没有 pyworld 时使用）"""
    # 使用自相关方法进行简单的基础频率估计
    # 这是一个简化版本
    audio = audio / np.max(np.abs(audio) + 1e-8)
    
    # 计算音频的功率谱
    n = len(audio)
    window = np.hanning(n)
    audio_windowed = audio * window
    spectrum = np.abs(np.fft.rfft(audio_windowed))
    freqs = np.fft.rfftfreq(n, 1/sample_rate)
    
    # 找到 50-500 Hz 范围内的峰值频率
    valid_mask = (freqs >= 50) & (freqs <= 500)
    if np.any(valid_mask):
        peak_idx = np.argmax(spectrum[valid_mask])
        peak_freq = freqs[valid_mask][peak_idx]
        return peak_freq
    return 150.0  # 默认 F0


def compute_energy(audio):
    """计算音频能量"""
    return np.sqrt(np.mean(audio ** 2))


def analyze_segment(audio, sample_rate):
    """分析单个音频段落，返回语调特征"""
    result = {}
    
    # 能量
    result['energy_mean'] = float(compute_energy(audio))
    result['energy_std'] = float(np.std(audio))
    
    # F0 提取
    if HAS_PYWORLD:
        try:
            f0, _ = extract_f0_pyworld(audio, sample_rate)
            f0_valid = f0[f0 > 0]  # 过滤无效值
            if len(f0_valid) > 0:
                result['f0_mean'] = float(np.mean(f0_valid))
                result['f0_std'] = float(np.std(f0_valid))
                result['f0_min'] = float(np.min(f0_valid))
                result['f0_max'] = float(np.max(f0_valid))
            else:
                result['f0_mean'] = 150.0
                result['f0_std'] = 20.0
                result['f0_min'] = 100.0
                result['f0_max'] = 200.0
        except Exception as e:
            print(f"Warning: F0 extraction failed, using default values: {e}")
            result['f0_mean'] = 150.0
            result['f0_std'] = 20.0
            result['f0_min'] = 100.0
            result['f0_max'] = 200.0
    else:
        # 使用基础方法
        result['f0_mean'] = float(extract_f0_basic(audio, sample_rate))
        result['f0_std'] = 20.0
        result['f0_min'] = result['f0_mean'] - 30
        result['f0_max'] = result['f0_mean'] + 30
    
    return result


def prosody_to_instruct(prosody):
    """
    将语调特征转换为 CosyVoice instruct 指令
    
    这是一个启发式方法，根据 F0 和能量特征推断语调类型
    """
    f0_mean = prosody.get('f0_mean', 150)
    f0_std = prosody.get('f0_std', 20)
    energy = prosody.get('energy_mean', 0.5)
    
    emotions = []
    
    # 根据 F0 判断语调
    if f0_mean > 200:
        emotions.append('excited')
    elif f0_mean > 180:
        emotions.append('happy')
    elif f0_mean < 120:
        emotions.append('sad')
    
    # 根据能量判断强度
    if energy > 0.8:
        emotions.append('energetic')
    elif energy < 0.3:
        emotions.append('soft')
    
    # 根据 F0 变化判断
    if f0_std > 50:
        emotions.append('expressive')
    
    if not emotions:
        emotions = ['neutral']
    
    return 'Please speak in a ' + ', '.join(emotions) + ' tone.'


def main():
    parser = argparse.ArgumentParser(description='提取音频语调特征')
    parser.add_argument('--audio', required=True, help='音频文件路径 (.wav/.mp3)')
    parser.add_argument('--subtitle', required=True, help='字幕文件路径 (.srt)')
    parser.add_argument('--output', required=True, help='输出 JSON 文件路径')
    parser.add_argument('--sample-rate', type=int, default=22050, help='采样率')
    parser.add_argument('--translate', action='store_true', help='生成语调对应的 instruct 文本')
    
    args = parser.parse_args()
    
    # 加载音频
    print(f"Loading audio: {args.audio}")
    audio, sr = torchaudio.load(args.audio)
    
    # 转换采样率
    if sr != args.sample_rate:
        resampler = torchaudio.transforms.Resample(sr, args.sample_rate)
        audio = resampler(audio)
    
    audio = audio.numpy().flatten()
    print(f"Audio loaded: {len(audio)} samples at {args.sample_rate} Hz")
    
    # 加载字幕
    print(f"Loading subtitle: {args.subtitle}")
    subs = pysrt.open(args.subtitle, encoding='utf-8')
    print(f"Found {len(subs)} subtitle entries")
    
    # 提取每段音频的语调特征
    segments = []
    for i, sub in enumerate(subs):
        start_time = sub.start.ordinal / 1000.0  # 转换为秒
        end_time = sub.end.ordinal / 1000.0
        
        # 计算样本位置
        start_sample = int(start_time * args.sample_rate)
        end_sample = int(end_time * args.sample_rate)
        
        # 提取音频段落
        segment_audio = audio[start_sample:end_sample]
        
        if len(segment_audio) == 0:
            print(f"Warning: Empty segment at index {i}")
            continue
        
        # 分析语调
        prosody = analyze_segment(segment_audio, args.sample_rate)
        prosody['index'] = i
        prosody['start'] = start_time
        prosody['end'] = end_time
        prosody['duration'] = end_time - start_time
        
        # 计算语速 (字符/秒)
        text = sub.text
        if prosody['duration'] > 0:
            prosody['speech_rate'] = len(text) / prosody['duration']
        else:
            prosody['speech_rate'] = 0
        
        # 生成 instruct 指令
        if args.translate:
            prosody['instruct'] = prosody_to_instruct(prosody)
        
        segments.append(prosody)
        
        if (i + 1) % 10 == 0:
            print(f"Processed {i + 1}/{len(subs)} segments")
    
    # 保存结果
    result = {
        'audio_file': os.path.basename(args.audio),
        'subtitle_file': os.path.basename(args.subtitle),
        'sample_rate': args.sample_rate,
        'segments': segments
    }
    
    print(f"Saving results to: {args.output}")
    with open(args.output, 'w', encoding='utf-8') as f:
        json.dump(result, f, indent=2, ensure_ascii=False)
    
    print(f"Done! Extracted prosody for {len(segments)} segments")
    
    # 打印统计信息
    if segments:
        avg_f0 = np.mean([s['f0_mean'] for s in segments])
        avg_energy = np.mean([s['energy_mean'] for s in segments])
        print(f"Average F0: {avg_f0:.1f} Hz")
        print(f"Average Energy: {avg_energy:.3f}")


if __name__ == '__main__':
    main()
