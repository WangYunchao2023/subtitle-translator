# UTF-8
"""
Dubbing Audio Synthesis - CosyVoice Zero-shot Voice Clone
Input: .srt subtitle file + reference audio -> dubbed.wav
"""
import os
import sys
import re
import json
import argparse

PYTHON = r'D:\Anaconda3\envs\whisperx\python.exe'
sys.stdout.reconfigure(encoding='utf-8', errors='replace')


def get_gpu_info():
    """Check GPU status"""
    import torch
    if not torch.cuda.is_available():
        return None, "CPU"
    gpu_id = torch.cuda.current_device()
    name = torch.cuda.get_device_name(gpu_id)
    total_mem = torch.cuda.get_device_properties(gpu_id).total_memory / 1e9
    allocated = torch.cuda.memory_allocated(gpu_id) / 1e9
    free = total_mem - allocated
    return gpu_id, "GPU %d: %s (%.1f/%.1f GB free)" % (gpu_id, name, free, total_mem)


def parse_srt(srt_path):
    """Parse SRT file, return list of {start, end, duration, text}"""
    subs = []
    pattern = re.compile(
        r'\d+\n(\d{2}:\d{2}:\d{2},\d{3}) --> (\d{2}:\d{2}:\d{2},\d{3})\n(.+?)(?=\n\n|\n*$)',
        re.DOTALL)

    def parse_ts(ts):
        h, m, s = ts.split(':')
        s, ms = s.split(',')
        return int(h)*3600 + int(m)*60 + int(s) + int(ms)/1000.0

    with open(srt_path, 'r', encoding='utf-8') as f:
        content = f.read()
    for m in pattern.finditer(content):
        start = parse_ts(m.group(1))
        end = parse_ts(m.group(2))
        text = m.group(3).strip()
        if text:
            subs.append({
                'start': start,
                'end': end,
                'duration': end - start,
                'text': text
            })
    return subs


def load_checkpoint(checkpoint_path):
    """Load checkpoint for resume"""
    if os.path.exists(checkpoint_path):
        with open(checkpoint_path, 'r', encoding='utf-8') as f:
            return json.load(f)
    return None


def save_checkpoint(checkpoint_path, processed, total):
    """Save checkpoint"""
    with open(checkpoint_path, 'w', encoding='utf-8') as f:
        json.dump({'processed': processed, 'total': total}, f)


def synthesize(subs, ref_text, ref_audio, output_wav,
               checkpoint_path=None, gpu_id=0):
    """Synthesize dubbed audio with CosyVoice (GPU/fp16)"""
    import numpy as np
    import soundfile as sf
    import torch

    sys.path.insert(0, r'C:\Users\zhaoxiuxiu\CosyVoice')
    from cosyvoice.cli.cosyvoice import CosyVoice

    device = 'cuda:%d' % gpu_id if torch.cuda.is_available() else 'cpu'
    print("  Loading CosyVoice (device=%s, fp16=True)..." % device)
    cosyvoice = CosyVoice(
        r'D:\Models\modelscope\models\iic\CosyVoice-300M-Instruct',
        fp16=True)

    print("  Registering voice: %.30s... + %s" % (ref_text, ref_audio))
    cosyvoice.add_zero_shot_spk(ref_text, ref_audio, 'cloned')

    start_idx = 0
    all_audio = []
    if checkpoint_path:
        ckpt = load_checkpoint(checkpoint_path)
        if ckpt:
            start_idx = ckpt['processed']
            print("  [RESUME] Resuming from segment %d/%d" % (start_idx + 1, len(subs)))

    total = len(subs)
    for i in range(start_idx, total):
        sub = subs[i]
        text = sub['text']
        target_dur = sub['duration']

        print("  [%d/%d] %.40s... (%.2fs)" % (i + 1, total, text, target_dur))

        audio_list = []
        for output in cosyvoice.inference_zero_shot(text, '', '', 'cloned'):
            audio_list.append(output['tts_speech'].numpy().flatten())

        audio = np.concatenate(audio_list) if audio_list else np.zeros(int(22050 * 0.5))
        current_dur = len(audio) / 22050.0

        # Pad or truncate to match target duration
        if current_dur < target_dur:
            pad = int((target_dur - current_dur) * 22050)
            audio = np.concatenate([audio, np.zeros(pad)])
        elif current_dur > target_dur:
            audio = audio[:int(target_dur * 22050)]

        all_audio.append(audio)

        # Save checkpoint every 5 segments
        if checkpoint_path and (i + 1) % 5 == 0:
            save_checkpoint(checkpoint_path, i + 1, total)

    final = np.concatenate(all_audio)
    sf.write(output_wav, final, 22050)
    if checkpoint_path and os.path.exists(checkpoint_path):
        os.remove(checkpoint_path)
    print("  Done: %.1fs -> %s" % (len(final) / 22050.0, output_wav))
    return output_wav


def main():
    parser = argparse.ArgumentParser(description='Dubbing Audio Synthesis')
    parser.add_argument('--subs', required=True,
                        help='Subtitle file (.srt)')
    parser.add_argument('--ref', required=True,
                        help='Reference audio path (.wav/.mp3)')
    parser.add_argument('--ref-text', required=True,
                        help='Reference audio text')
    parser.add_argument('--output', default=None,
                        help='Output .wav path (default: dubbed.wav)')
    parser.add_argument('--resume', action='store_true',
                        help='Resume from checkpoint')
    parser.add_argument('--gpu-id', type=int, default=0,
                        help='GPU ID')
    args = parser.parse_args()

    gpu_id, gpu_info = get_gpu_info()
    print("\n=== GPU: %s ===\n" % gpu_info)

    subs_path = os.path.abspath(args.subs)
    ref_audio = os.path.abspath(args.ref)
    output_wav = os.path.abspath(args.output) if args.output else os.path.join(
        os.path.dirname(subs_path), 'dubbed.wav')
    ckpt_path = os.path.join(os.path.dirname(output_wav), '.dubbing_checkpoint.json')

    # Load subtitles
    print("[Step 1] Loading subtitles: %s" % subs_path)
    if not os.path.exists(subs_path):
        print("  [ERROR] Subtitle file not found: %s" % subs_path)
        sys.exit(1)
    subs = parse_srt(subs_path)
    print("  %d subtitle entries loaded" % len(subs))

    # Check reference audio
    if not os.path.exists(ref_audio):
        print("  [ERROR] Reference audio not found: %s" % ref_audio)
        sys.exit(1)

    # Resume logic
    if args.resume and not os.path.exists(output_wav):
        print("  [RESUME] Output not found, starting fresh")
        args.resume = False

    # Synthesize
    print("\n[Step 2] CosyVoice synthesis (GPU/fp16)")
    if os.path.exists(output_wav):
        print("  [SKIP] Output exists: %s" % output_wav)
    else:
        synthesize(
            subs,
            args.ref_text,
            ref_audio,
            output_wav,
            checkpoint_path=ckpt_path if args.resume else None,
            gpu_id=args.gpu_id
        )

    print("\n=== ALL DONE ===")
    print("  Output: %s" % output_wav)


if __name__ == '__main__':
    main()
