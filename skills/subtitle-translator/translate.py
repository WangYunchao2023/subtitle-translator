#!/usr/bin/env python3
"""
Subtitle Translator - Exact replica of working notebook approach
"""

import os
import sys
import time
import re
import json
import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

# ============ Config ============
API_KEY = 'sk-cp-z2IHfo1wFCK7NjqnaKd5KobLTERFDqQ7_2s5xeeO91lBaqnFF_GgbvJ3qApmmBz_KEywvT_LYB1lTKBQ641oas7a_suqdE1xM85oECrk-M0b3gsKb7Hr5tM'
TARGET_MODEL = 'MiniMax-M2.7'
BATCH_SIZE = 40
CONTEXT_SIZE = 6


def clean_remaining_chinese(text):
    """强行剔除字符串中残留的中文字符（作为最后的保底手段）"""
    return re.sub(r'[\u4e00-\u9fff]+', '', text)


def contains_chinese(text):
    """检测字符串是否包含中文字符"""
    return re.search(r'[\u4e00-\u9fff]', text) is not None


def call_minimax_openai_style(api_key, model_name, system_prompt, user_prompt):
    url = "https://api.minimax.chat/v1/chat/completions"
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    payload = {
        "model": model_name,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt}
        ],
        "temperature": 0.01,
        "stream": False
    }
    session = requests.Session()
    session.trust_env = False
    try:
        response = session.post(url, headers=headers, json=payload, timeout=400, verify=False)
        res_json = response.json()
        if "choices" in res_json:
            return res_json["choices"][0]["message"]["content"], None
        return None, str(res_json)
    except Exception as e:
        return None, str(e)


def parse_subtitle_file(filepath):
    """Parse subtitle file"""
    with open(filepath, "r", encoding="utf-8-sig") as f:
        all_lines = [l.strip() for l in f.read().split('\n') if l.strip()]
    
    segments = []
    regex = r'^\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*-->\s*\[(\d{2}:\d{2}:\d{2}\.\d{3})\]\s*(.*)$'
    
    for line in all_lines:
        match = re.match(regex, line)
        if not match:
            continue
        start, end, text = match.groups()
        segments.append({
            'startTime': start,
            'endTime': end,
            'text': text,
            'translation': ''
        })
    
    return segments


def main():
    if len(sys.argv) < 2:
        print('Usage: python translate.py <input_file>')
        sys.exit(1)
    
    input_file = sys.argv[1]
    work_dir = os.path.dirname(input_file)
    
    print(f'Input: {input_file}\n')
    
    segments = parse_subtitle_file(input_file)
    total_lines = len(segments)
    print(f'Parsed: {total_lines} lines\n')
    
    # Build full lines array
    all_lines = [f"[{s['startTime']}] --> [{s['endTime']}] {s['text']}" for s in segments]
    
    system_prompt = """You are an English Translation Robot.
RULES:
1. OUTPUT: 100% English only.
2. NO CHINESE: If you see Chinese names (e.g. 汪精卫), convert them to Pinyin (e.g. Wang Jingwei).
3. NO CHINESE: If you see idioms, translate the meaning into English.
4. FORMAT: Keep [timestamp] --> [timestamp] at the start of each line.
5. LINE COUNT: Output exactly the same number of lines as provided.
6. ZERO CHINESE characters allowed in response."""
    
    final_results = []
    
    for i in range(0, total_lines, BATCH_SIZE):
        batch_start = i
        batch_end = min(i + BATCH_SIZE, total_lines)
        target_lines = all_lines[batch_start:batch_end]
        count = len(target_lines)
        
        prev_context = all_lines[max(0, batch_start - CONTEXT_SIZE):batch_start]
        next_context = all_lines[batch_end:min(batch_end + CONTEXT_SIZE, total_lines)]
        
        print(f'[Batch {len(final_results)//BATCH_SIZE + 1}] Lines {batch_start+1}-{batch_end}...')
        
        user_prompt = f"""[CONTEXT - DO NOT OUTPUT]:
{chr(10).join(prev_context)}

[TARGET - TRANSLATE TO 100% ENGLISH]:
{chr(10).join(target_lines)}

[INSTRUCTION]:
Translate [TARGET] to English. Output exactly {count} lines.
If there are names like '汪精卫' or '老润', use 'Wang Jingwei' or 'Lao Run'.
ABSOLUTELY NO CHINESE ALLOWED."""
        
        success = False
        batch_final = []
        
        for attempt in range(4):
            raw_text, error = call_minimax_openai_style(API_KEY, TARGET_MODEL, system_prompt, user_prompt)
            if error:
                print(f'  Error: {error[:50]}, retry...')
                time.sleep(5)
                continue
            
            # Parse response - extract lines starting with timestamp
            pattern = re.compile(r'^\[\d{2}:\d{2}:\d{2}\.\d{3}\]\s*-->\s*\[\d{2}:\d{2}:\d{2}\.\d{3}\].*')
            extracted = [l.strip() for l in raw_text.split('\n') if pattern.match(l.strip())]
            
            # Find start position
            if len(extracted) >= count:
                first_ts = target_lines[0][:29]
                start_idx = -1
                for idx, line in enumerate(extracted):
                    if first_ts in line:
                        start_idx = idx
                        break
                if start_idx != -1:
                    batch_final = extracted[start_idx:start_idx + count]
                else:
                    batch_final = extracted[:count]
            
            # Check if we got enough lines
            if len(batch_final) == count:
                full_batch_str = "".join(batch_final)
                if contains_chinese(full_batch_str):
                    print(f'  Warning: Chinese detected, retry...')
                    attempt += 1
                    time.sleep(2)
                    continue
                
                success = True
                print(f'  OK ({len(batch_final)} lines)')
                final_results.extend(batch_final)
                break
            else:
                print(f'  Warning: Got {len(batch_final)}/{count} lines, retry...')
                time.sleep(2)
        
        if not success:
            print(f'  FAILED after 4 attempts - using original')
            final_results.extend(target_lines)
        
        # Save progress
        output_path = os.path.join(work_dir, 'merged_video_en.txt')
        with open(output_path, 'w', encoding='utf-8') as f:
            f.write('\n'.join(final_results))
    
    print(f'\nDone! Output: {output_path}')


if __name__ == '__main__':
    main()
