"""Pinned ABI-6 qwentts.cpp adapter with explicit CPU/Vulkan selection."""
import ctypes as C
import math
import os
from pathlib import Path
import time

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly



class Init(C.Structure):
    _fields_ = [('abi_version', C.c_int), ('talker_path', C.c_char_p),
                ('codec_path', C.c_char_p), ('use_fa', C.c_bool),
                ('clamp_fp16', C.c_bool), ('max_batch', C.c_int),
                ('codec_chunk_sec', C.c_float), ('device', C.c_char_p)]


class Audio(C.Structure):
    _fields_ = [('samples', C.POINTER(C.c_float)), ('n_samples', C.c_int),
                ('sample_rate', C.c_int), ('channels', C.c_int)]


class Ref(C.Structure):
    _fields_ = [('ref_spk_emb', C.POINTER(C.c_float)), ('ref_spk_dim', C.c_int),
                ('ref_codes', C.POINTER(C.c_int32)), ('ref_T', C.c_int),
                ('num_codebooks', C.c_int)]


class Params(C.Structure):
    _fields_ = [('abi_version', C.c_int), ('text', C.c_char_p),
                ('lang', C.c_char_p), ('instruct', C.c_char_p), ('speaker', C.c_char_p),
                ('ref_audio_24k', C.POINTER(C.c_float)), ('ref_n_samples', C.c_int),
                ('ref_text', C.c_char_p), ('seed', C.c_int64), ('max_new_tokens', C.c_int),
                ('temperature', C.c_float), ('top_k', C.c_int), ('top_p', C.c_float),
                ('repetition_penalty', C.c_float), ('subtalker_temperature', C.c_float),
                ('subtalker_top_k', C.c_int), ('subtalker_top_p', C.c_float),
                ('dump_dir', C.c_char_p), ('cancel', C.c_void_p),
                ('cancel_user_data', C.c_void_p), ('on_chunk', C.c_void_p),
                ('on_chunk_user_data', C.c_void_p),
                ('ref_spk_emb', C.POINTER(C.c_float)), ('ref_spk_dim', C.c_int),
                ('ref_codes', C.POINTER(C.c_int32)), ('ref_T', C.c_int)]


def bind(lib, name, types, result=C.c_int):
    f = getattr(lib, name)
    f.argtypes, f.restype = types, result
    return f


def select_vulkan(directory):
    # Query this GGML build so the selected name matches the runtime ordering.
    with os.add_dll_directory(str(directory)):
        ggml = C.CDLL(str(directory / 'ggml.dll'))
        base = C.CDLL(str(directory / 'ggml-base.dll'))
        count = bind(ggml, 'ggml_backend_dev_count', [], C.c_size_t)
        get = bind(ggml, 'ggml_backend_dev_get', [C.c_size_t], C.c_void_p)
        name = bind(base, 'ggml_backend_dev_name', [C.c_void_p], C.c_char_p)
        kind = bind(base, 'ggml_backend_dev_type', [C.c_void_p], C.c_int)
        describe = bind(base, 'ggml_backend_dev_description', [C.c_void_p], C.c_char_p)
        memory = bind(base, 'ggml_backend_dev_memory',
                      [C.c_void_p, C.POINTER(C.c_size_t), C.POINTER(C.c_size_t)], None)
        candidates = []
        for i in range(count()):
            dev = get(i)
            device = name(dev).decode()
            if not device.startswith('Vulkan') or kind(dev) not in (1, 2):
                continue
            free, total = C.c_size_t(), C.c_size_t()
            memory(dev, C.byref(free), C.byref(total))
            label = describe(dev).decode(errors='replace')
            candidates.append((kind(dev) == 1, free.value, total.value, device, label))
        if not candidates:
            raise RuntimeError('No Vulkan adapter')
        return max(candidates)[-2:]


class Qwen:
    def __init__(self, root, model, device='CPU', library_dir=None):
        self.ctx = None
        self.ref = Ref()
        library_dir = (library_dir or root/'qwen-build/Release').resolve()
        self.dll_directory = os.add_dll_directory(str(library_dir))
        self.lib = C.CDLL(str(library_dir/'qwen.dll'))
        self.version = bind(self.lib, 'qt_version', [], C.c_char_p)().decode()
        self.error = bind(self.lib, 'qt_last_error', [], C.c_char_p)
        self.synthesize = bind(self.lib, 'qt_synthesize',
                               [C.c_void_p, C.POINTER(Params), C.POINTER(Audio)])
        self.init_params = bind(self.lib, 'qt_init_default_params', [C.POINTER(Init)], None)
        self.tts_params = bind(self.lib, 'qt_tts_default_params', [C.POINTER(Params)], None)
        ip = Init()
        self.init_params(C.byref(ip))
        if ip.abi_version != 6:
            raise RuntimeError(f'Unexpected native ABI {ip.abi_version}')
        ip.talker_path = str((root/model).resolve()).encode()
        ip.codec_path = str((root/'qwen-tokenizer-12hz-Q8_0.gguf').resolve()).encode()
        ip.device = device.encode()
        start = time.perf_counter()
        self.ctx = bind(self.lib, 'qt_init', [C.POINTER(Init)], C.c_void_p)(C.byref(ip))
        self.load_ms = (time.perf_counter()-start)*1000
        if not self.ctx:
            raise RuntimeError(self.error().decode())
        reference = root / 'reference.wav'
        if not reference.exists():
            reference = Path(__file__).with_name('reference.wav')
        raw, rate = sf.read(reference, dtype='float32')
        if raw.ndim > 1:
            raw = raw.mean(axis=1)
        g = math.gcd(rate, 24000)
        raw = np.ascontiguousarray(resample_poly(raw, 24000//g, rate//g), dtype=np.float32)
        start = time.perf_counter()
        rc = bind(self.lib, 'qt_extract_voice_ref',
                  [C.c_void_p, C.POINTER(C.c_float), C.c_int, C.POINTER(Ref)])(
                      self.ctx, raw.ctypes.data_as(C.POINTER(C.c_float)), raw.size, C.byref(self.ref))
        self.reference_ms = (time.perf_counter()-start)*1000
        if rc:
            raise RuntimeError(self.error().decode())
        self.details = {'version': self.version, 'backend': device, 'cpu_threads': 8,
                        'reference': 'reference.wav',
                        'conditioning': 'cached x-vector-only', 'seed': 20261130,
                        'abi_sizes': {'Init': C.sizeof(Init), 'Params': C.sizeof(Params)}}

    def generate(self, text, callback, max_seconds, stop_event=None):
        p = Params()
        self.tts_params(C.byref(p))
        p.text = text.encode()
        p.lang = b'chinese' if any('\u3400' <= ch <= '\u9fff' for ch in text) else b'english'
        p.seed = 20261130
        p.max_new_tokens = min(2048, max(160, len(text)*12))
        p.ref_spk_emb = self.ref.ref_spk_emb
        p.ref_spk_dim = self.ref.ref_spk_dim
        start = time.perf_counter()
        chunk_t = C.CFUNCTYPE(C.c_bool, C.POINTER(C.c_float), C.c_int, C.c_void_p)
        cancel_t = C.CFUNCTYPE(C.c_bool, C.c_void_p)
        errors = []

        @chunk_t
        def chunk(data, count, _):
            try:
                if count:
                    callback(np.ctypeslib.as_array(data, shape=(count,)).copy())
                return not (stop_event and stop_event.is_set()) and time.perf_counter()-start <= max_seconds
            except BaseException as error:
                errors.append(repr(error))
                return False

        @cancel_t
        def cancel(_):
            return bool(stop_event and stop_event.is_set()) or time.perf_counter()-start > max_seconds

        p.on_chunk = C.cast(chunk, C.c_void_p)
        p.cancel = C.cast(cancel, C.c_void_p)
        audio = Audio()
        rc = self.synthesize(self.ctx, C.byref(p), C.byref(audio))
        bind(self.lib, 'qt_audio_free', [C.POINTER(Audio)], None)(C.byref(audio))
        if errors or rc:
            raise RuntimeError(f'Qwen status {rc}: {self.error().decode()}, callback errors={errors}')
        return 24000

    def close(self):
        if self.ctx:
            bind(self.lib, 'qt_voice_ref_free', [C.POINTER(Ref)], None)(C.byref(self.ref))
            bind(self.lib, 'qt_free', [C.c_void_p], None)(self.ctx)
            self.ctx = None
        self.dll_directory.close()
