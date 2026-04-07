# UTF-8
"""
GPU检查工具 - 验证CosyVoice配音环境的GPU可用性
运行方式: python gpu_check.py
"""
import subprocess
import sys

PYTHON = r'D:\Anaconda3\envs\whisperx\python.exe'

def check_cuda():
    """检查CUDA可用性"""
    result = subprocess.run(
        [PYTHON, '-c', 'import torch; print("CUDA:", torch.cuda.is_available()); print("GPU:", torch.cuda.get_device_name(0) if torch.cuda.is_available() else "N/A"); print("Mem:", round(torch.cuda.get_device_properties(0).total_memory/1e9, 1), "GB")'],
        capture_output=True, text=True
    )
    return result.returncode == 0, result.stdout, result.stderr

def check_gpu_process():
    """检查GPU是否被占用"""
    result = subprocess.run(
        ['nvidia-smi', '--query-gpu=utilization.gpu,memory.used,memory.free', '--format=csv,noheader'],
        capture_output=True, text=True
    )
    if result.returncode == 0:
        return result.stdout.strip()
    return "Unable to get GPU info"

def main():
    print("=" * 50)
    print("GPU Environment Check")
    print("=" * 50)

    ok, stdout, stderr = check_cuda()
    if ok:
        for line in stdout.strip().split('\n'):
            print(f"  {line}")
    else:
        print(f"  [ERROR] {stderr[-200:]}")

    print(f"\n  Current GPU status:")
    print(f"  {check_gpu_process()}")

    # 测试CosyVoice能否用GPU加载
    print(f"\n  Testing CosyVoice GPU load...")
    result = subprocess.run(
        [PYTHON, '-c', '''
import sys, torch
sys.path.insert(0, r"C:\\Users\\zhaoxiuxiu\\CosyVoice")
from cosyvoice.cli.cosyvoice import CosyVoice
cosyvoice = CosyVoice(r"D:\\Models\\modelscope\\models\\iic\\CosyVoice-300M-Instruct", fp16=True)
print("  llm device:", next(cosyvoice.model.llm.parameters()).device)
print("  flow device:", next(cosyvoice.model.flow.parameters()).device)
print("  GPU mem used:", round(torch.cuda.memory_allocated(0)/1e9, 2), "GB")
'''],
        capture_output=True, text=True, timeout=120
    )
    if result.returncode == 0:
        output = [l for l in result.stdout.strip().split('\n') if l.strip()]
        for line in output[-3:]:
            print(f"  {line}")
        print(f"\n  [OK] GPU available, CosyVoice loaded successfully")
    else:
        err = result.stderr or result.stdout
        print(f"  [FAIL] CosyVoice GPU load failed: {err[-300:]}")

if __name__ == '__main__':
    main()
