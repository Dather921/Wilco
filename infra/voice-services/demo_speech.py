"""Run one bundled service with a Windows process handle as its lifetime guard."""
import _winapi
import os
from pathlib import Path
import sys
import threading


def monitor_parent(handle):
    _winapi.WaitForSingleObject(handle, _winapi.INFINITE)
    os._exit(0)


if __name__ == '__main__':
    root = Path(__file__).resolve().parent
    models = Path(os.environ.get('TALK_MODEL_DIR', root))
    sys.path.insert(0, str(root))
    parent = _winapi.OpenProcess(_winapi.SYNCHRONIZE, False, os.getppid())
    threading.Thread(target=monitor_parent, args=(parent,), daemon=True).start()
    if sys.argv[1] in ('asr', 'asr-cpu'):
        os.environ['TALK_ASR_DEVICE'] = 'cpu' if sys.argv[1] == 'asr-cpu' else 'auto'
        os.environ.update(TALK_TRANSCRIBE_DIR=str(root / 'transcribe'),
                          TALK_ASR_MODEL=str(models / os.environ.get('TALK_ASR_FILE', 'asr.gguf')),
                          TALK_VAD_PATH=str(root / 'silero.onnx'))
        import uvicorn
        from asr_service import app
        uvicorn.run(app, host='127.0.0.1', port=int(os.environ.get('TALK_ASR_PORT', 18877)), ws_max_size=65536, access_log=False)
    elif sys.argv[1] in ('tts', 'tts-cpu'):
        import tts_cpu_service
        cpu = sys.argv[1] == 'tts-cpu'
        sys.argv = [sys.argv[0], '--root', str(models), '--port', os.environ.get('TALK_TTS_PORT', '18878'),
                    '--model', os.environ.get('TALK_TTS_FILE', 'qwen-talker-1.7b-base-Q4_K_M.gguf'),
                    '--device', 'CPU' if cpu else 'auto',
                    '--library-dir', str(root / ('cpu' if cpu else 'vulkan'))]
        tts_cpu_service.main()
    else:
        raise ValueError('Invalid speech service')
