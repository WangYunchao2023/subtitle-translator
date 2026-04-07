#!/usr/bin/env python
"""
Forced Aligner - 使用 WhisperX 进行字幕和音频的对齐

通过 Whisper 自动识别音频中的文字和时间戳，
然后将识别结果与已有字幕进行对齐，
输出修正后的字幕时间轴
"""

import argparse
import os
import sys

import numpy as np
import pysrt
import torch
import torchaudio

# WhisperX 相关依赖
try:
    import whisperx
    HAS_WHISPERX = True
except ImportError:
    HAS_WHISPERX = False
    print("Error: whisperx is required. Install with: pip install whisperx")
    sys.exit(1)


def load_audio(audio_path, target_sr=16000):
    """加载并重采样音频"""
    audio, sr = torchaudio.load(audio_path)
    if sr != target_sr:
        resampler = torchaudio.transforms.Resample(sr, target_sr)
        audio = resampler(audio)
    return audio.squeeze().numpy()


def align_subtitles(audio_path, subtitle_path, output_path=None, model_size="medium", device=None):
    """
    使用 WhisperX 对齐字幕
    
    Args:
        audio_path: 音频文件路径
        subtitle_path: 原始字幕文件路径
        output_path: 输出字幕文件路径
        model_size: Whisper 模型大小 (tiny, base, small, medium, large)
        device: 计算设备 (cuda/cpu)
    """
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    
    print(f"Loading audio from: {audio_path}")
    audio = load_audio(audio_path)
    print(f"Audio loaded: {len(audio)} samples")
    
    # 加载原始字幕
    print(f"Loading subtitles from: {subtitle_path}")
    original_subs = pysrt.open(subtitle_path, encoding='utf-8')
    original_text = ' '.join([sub.text for sub in original_subs])
    print(f"Original subtitle text: {original_text[:100]}...")
    
    # 加载 Whisper 模型
    print(f"Loading Whisper {model_size} model...")
    model = whisperx.load_model(model_size, device)
    
    # 转写音频
    print("Transcribing audio...")
    result = model.transcribe(audio, language='zh')  # 中文
    
    # 获取词级别的时间戳
    print("Aligning with word-level timestamps...")
    model_a, metadata = whisperx.load_align_model(language_code='zh')
    result = whisperx.align(result["segments"], model_a, metadata, audio, device)
    
    # 提取词级别时间戳
    words_info = []
    for segment in result['segments']:
        for word in segment.get('words', []):
            words_info.append({
                'word': word['word'],
                'start': word['start'],
                'end': word['end'],
                'confidence': word.get('probability', 1.0)
            })
    
    print(f"Found {len(words_info)} words")
    
    # 简单的时间轴调整：将 Whisper 结果与原始字幕时间轴进行对齐
    # 这里使用最近邻匹配方法
    aligned_subs = adjust_subtitle_timing(original_subs, words_info)
    
    # 保存对齐后的字幕
    if output_path is None:
        output_path = subtitle_path.replace('.srt', '_aligned.srt')
    
    print(f"Saving aligned subtitles to: {output_path}")
    aligned_subs.save(output_path, encoding='utf-8')
    
    return aligned_subs


def adjust_subtitle_timing(original_subs, words_info, threshold=0.5):
    """
    根据 Whisper 词级时间戳调整字幕时间轴
    
    使用动态时间规整(DTW)思想，将原始字幕中的每句话
    与 Whisper 识别的词序列进行匹配
    """
    # 构建词级时间轴字符串
    word_times = [(w['start'], w['end'], w['word']) for w in words_info]
    
    aligned = pysrt.SubtitleFile()
    
    for sub in original_subs:
        # 获取当前字幕的文本
        sub_text = sub.text.strip()
        if not sub_text:
            continue
        
        # 找到时间轴上最接近的词
        sub_start_sec = sub.start.ordinal / 1000.0
        sub_end_sec = sub.end.ordinal / 1000.0
        
        # 在 word_times 中找到与当前字幕时间重叠的词
        matching_words = []
        for w_start, w_end, w_word in word_times:
            if abs(w_start - sub_start_sec) < threshold or abs(w_end - sub_end_sec) < threshold:
                matching_words.append((w_start, w_end, w_word))
        
        if matching_words:
            # 使用匹配词的时间更新字幕时间
            new_start = min(w[0] for w in matching_words)
            new_end = max(w[1] for w in matching_words)
            
            # 确保时间有效
            if new_end > new_start:
                sub.start = pysrt.SubtitleTime(milliseconds=int(new_start * 1000))
                sub.end = pysrt.SubtitleTime(milliseconds=int(new_end * 1000))
        
        aligned.append(sub)
    
    return aligned


def transcribe_with_timestamps(audio_path, model_size="medium", device=None):
    """
    仅使用 WhisperX 进行转写，不依赖已有字幕
    
    返回带时间戳的字幕文件
    """
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    
    print(f"Loading audio from: {audio_path}")
    audio = load_audio(audio_path)
    
    print(f"Loading Whisper {model_size} model...")
    model = whisperx.load_model(model_size, device)
    
    print("Transcribing...")
    result = model.transcribe(audio, language='zh')
    
    # 加载对齐模型
    model_a, metadata = whisperx.load_align_model(language_code='zh')
    result = whisperx.align(result["segments"], model_a, metadata, audio, device)
    
    # 转换为 SRT 格式
    subs = pysrt.SubtitleFile()
    for i, segment in enumerate(result['segments']):
        text = segment['text'].strip()
        if not text:
            continue
        
        start = pysrt.SubtitleTime(milliseconds=int(segment['start'] * 1000))
        end = pysrt.SubtitleTime(milliseconds=int(segment['end'] * 1000))
        
        sub = pysrt.Subtitle(index=i+1, start=start, end=end, text=text)
        subs.append(sub)
    
    return subs


def main():
    parser = argparse.ArgumentParser(description='WhisperX 字幕对齐工具')
    parser.add_argument('--audio', required=True, help='音频文件路径')
    parser.add_argument('--subtitle', help='原始字幕文件路径 (用于对齐已有字幕)')
    parser.add_argument('--output', help='输出字幕文件路径')
    parser.add_argument('--model', default='medium', 
                        choices=['tiny', 'base', 'small', 'medium', 'large'],
                        help='Whisper 模型大小')
    parser.add_argument('--transcribe', action='store_true', 
                        help='仅转写，不使用已有字幕')
    parser.add_argument('--device', default=None,
                        help='设备 (cuda/cpu), 默认自动选择')
    
    args = parser.parse_args()
    
    if not HAS_WHISPERX:
        print("Error: whisperx is not installed")
        print("Install with: pip install whisperx")
        sys.exit(1)
    
    if args.transcribe:
        # 仅转写模式
        subs = transcribe_with_timestamps(args.audio, args.model, args.device)
        output_path = args.output or args.audio.replace('.wav', '_transcribed.srt').replace('.mp3', '_transcribed.srt')
        subs.save(output_path, encoding='utf-8')
        print(f"Saved to: {output_path}")
    else:
        if args.subtitle is None:
            print("Error: --subtitle is required when not using --transcribe")
            sys.exit(1)
        align_subtitles(args.audio, args.subtitle, args.output, args.model, args.device)
    
    print("Done!")


if __name__ == '__main__':
    main()
