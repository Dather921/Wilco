"""Temporary loopback Qwen Base CPU/Vulkan service; no user-text logging."""
import argparse
import os
import json
from pathlib import Path
import queue
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from qwen_cpp_backend import Qwen, select_vulkan


class State:
    def __init__(self, root, model, device='CPU', library_dir=None):
        self.adapter = device
        if device == 'auto':
            device, self.adapter = select_vulkan(library_dir)
        self.device = device
        self.backend = 'qwentts.cpp-' + ('vulkan' if device.startswith('Vulkan') else 'cpu')
        self.model = Qwen(root, model, device, library_dir)
        self.lock = threading.Lock()
        self.voice = Path(model).stem + '-reference-' + device.lower()
        self.model.generate('你好，我在。', lambda _: None, 60)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def reply(self, status, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path != '/health':
            return self.reply(404, {'error': 'Not found'})
        self.reply(200, {'ready': True, 'pid': os.getpid(), 'role': 'tts', 'backend': 'qwentts.cpp',
                        'task': 'Base', 'device': self.server.state.device, 'adapter': self.server.state.adapter, 'streaming': True,
                        'sample_rate': 24000, 'reference_cached': True,
                        'fixed_voice': True, 'voice_profile': self.server.state.voice,
                        'busy': self.server.state.lock.locked()})

    def do_POST(self):
        if self.path not in ['/v1/speech', '/v1/audio/speech']:
            return self.reply(404, {'error': 'Not found'})
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 8192:
                raise ValueError()
            self.connection.settimeout(10)
            body = json.loads(self.rfile.read(size))
            text = body.get('text', body.get('input', '')).strip()
            if not isinstance(text, str) or not 1 <= len(text) <= 400:
                raise ValueError()
        except (ValueError, TypeError, AttributeError, TimeoutError):
            self.close_connection = True
            return self.reply(400, {'error': 'Expected text of 1–400 characters'})
        state = self.server.state
        if not state.lock.acquire(blocking=False):
            return self.reply(429, {'error': 'TTS busy; retry after current speech'})
        packets = queue.Queue(maxsize=4)
        cancelled = threading.Event()
        deadline = time.monotonic() + 90

        def put(packet):
            while not cancelled.is_set() and time.monotonic() < deadline:
                try:
                    packets.put(packet, timeout=.1)
                    return
                except queue.Full:
                    pass
            cancelled.set()

        def chunk(samples):
            if not np.all(np.isfinite(samples)):
                raise ValueError('Non-finite audio')
            put((np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes())

        def produce():
            try:
                state.model.generate(text, chunk, 90, cancelled)
                put(None)
            except BaseException:
                put(RuntimeError('Synthesis failed'))
            finally:
                state.lock.release()

        threading.Thread(target=produce, daemon=True, name='qwen-cpu-synthesis').start()
        sent_headers = False
        try:
            while True:
                try:
                    item = packets.get(timeout=.2)
                except queue.Empty:
                    if time.monotonic() >= deadline:
                        raise TimeoutError()
                    continue
                if isinstance(item, Exception):
                    raise item
                if not sent_headers:
                    if not item:
                        raise RuntimeError('No audio generated')
                    self.send_response(200)
                    for key, value in {
                        'Content-Type': 'audio/pcm', 'Transfer-Encoding': 'chunked',
                        'X-Audio-Sample-Rate': '24000', 'X-Audio-Format': 'pcm16le',
                        'X-Talk-Voice': 'Reference', 'X-Talk-Voice-Profile': state.voice,
                        'X-Talk-TTS-Backend': state.backend, 'Cache-Control': 'no-store'
                    }.items():
                        self.send_header(key, value)
                    self.end_headers()
                    sent_headers = True
                if item is None:
                    self.wfile.write(b'0\r\n\r\n')
                    self.wfile.flush()
                    break
                self.wfile.write(f'{len(item):x}\r\n'.encode() + item + b'\r\n')
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError, RuntimeError):
            self.close_connection = True
            if not sent_headers:
                try:
                    self.reply(503, {'error': 'Speech unavailable or cancelled'})
                except OSError:
                    pass
        finally:
            cancelled.set()


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--model', default='qwen-talker-1.7b-base-Q4_K_M.gguf')
    p.add_argument('--port', type=int, default=18878)
    p.add_argument('--device', default='CPU')
    p.add_argument('--library-dir', type=Path)
    args = p.parse_args()
    state = State(args.root.resolve(), args.model, args.device, args.library_dir)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    server.state = state
    print(json.dumps({'ready': True, 'port': args.port, 'backend': state.backend, 'device': state.device}), flush=True)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        state.model.close()


if __name__ == '__main__':
    main()
