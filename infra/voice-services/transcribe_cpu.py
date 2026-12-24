"""Windows CPU/Vulkan transcribe.cpp 0.4.2 bindings and per-stream Silero state."""
import ctypes as C
import os
from pathlib import Path

import numpy as np
import onnxruntime as ort


class LoadParams(C.Structure):
    _fields_ = [('struct_size', C.c_uint64), ('backend', C.c_int),
                ('device', C.c_void_p), ('no_mmap', C.c_bool)]


class SessionParams(C.Structure):
    _fields_ = [('struct_size', C.c_uint64), ('n_threads', C.c_int),
                ('kv_type', C.c_int), ('n_ctx', C.c_int32)]


class RunParams(C.Structure):
    _fields_ = [('struct_size', C.c_uint64), ('task', C.c_int),
                ('timestamps', C.c_int), ('pnc', C.c_int), ('itn', C.c_int),
                ('diarize', C.c_int), ('language', C.c_char_p),
                ('target_language', C.c_char_p), ('keep_special_tags', C.c_bool),
                ('family', C.c_void_p), ('spec_k_drafts', C.c_int32),
                ('vocabulary', C.POINTER(C.c_char_p)), ('n_vocabulary', C.c_int32),
                ('prompt', C.c_char_p), ('prefix', C.c_char_p)]


def bind(lib, name, args, result=C.c_int):
    f = getattr(lib, name)
    f.argtypes, f.restype = args, result
    return f


def ok(status, operation):
    if status != 0:
        raise RuntimeError(f'{operation}: native status {status}')


class DeviceInfo(C.Structure):
    _fields_ = [('size', C.c_uint64), ('name', C.c_char_p), ('description', C.c_char_p),
                ('kind', C.c_char_p), ('device_id', C.c_char_p), ('total', C.c_uint64),
                ('free', C.c_uint64), ('type', C.c_int)]


class LocalRecognizer:
    def __init__(self, runtime, model_file, threads, cpu=False):
        runtime = Path(runtime).resolve()
        model_file = Path(model_file).resolve(strict=True)
        os.environ['TRANSCRIBE_BACKENDS'] = 'cpu' if cpu else 'cpu,vulkan'
        self.dll_dir = os.add_dll_directory(str(runtime))
        lib = self.lib = C.CDLL(str(runtime / 'transcribe.dll'))
        version = bind(lib, 'transcribe_version', [], C.c_char_p)().decode()
        if version != '0.4.2':
            raise RuntimeError(f'transcribe.cpp ABI 0.4.2 required, found {version}')
        init = bind(lib, 'transcribe_init_backends', [C.c_char_p])
        ok(init(str(runtime).encode()), 'backend registration')
        ptr = C.c_void_p
        bind(lib, 'transcribe_model_load_params_init', [C.POINTER(LoadParams)], None)
        bind(lib, 'transcribe_session_params_init', [C.POINTER(SessionParams)], None)
        bind(lib, 'transcribe_run_params_init', [C.POINTER(RunParams)], None)
        bind(lib, 'transcribe_model_load_file', [C.c_char_p, C.POINTER(LoadParams), C.POINTER(ptr)])
        bind(lib, 'transcribe_model_backend', [ptr], C.c_char_p)
        bind(lib, 'transcribe_session_init', [ptr, C.POINTER(SessionParams), C.POINTER(ptr)])
        bind(lib, 'transcribe_run', [ptr, C.POINTER(C.c_float), C.c_int, C.POINTER(RunParams)])
        bind(lib, 'transcribe_full_text', [ptr], C.c_char_p)
        bind(lib, 'transcribe_session_free', [ptr], None)
        bind(lib, 'transcribe_model_free', [ptr], None)
        self.model, self.session = ptr(), ptr()
        self.name = model_file.stem
        lp, sp, self.rp = LoadParams(), SessionParams(), RunParams()
        lib.transcribe_model_load_params_init(C.byref(lp))
        lp.backend = 1 if cpu else 0  # AUTO prefers a discrete GPU.
        try:
            ok(lib.transcribe_model_load_file(str(model_file).encode(), C.byref(lp),
                                               C.byref(self.model)), 'load model')
            self.backend = lib.transcribe_model_backend(self.model).decode()
            selected = bind(lib, 'transcribe_model_device', [ptr], ptr)(self.model)
            info = DeviceInfo()
            bind(lib, 'transcribe_device_info_init', [C.POINTER(DeviceInfo)], None)(C.byref(info))
            get_info = bind(lib, 'transcribe_device_get_info', [ptr, C.POINTER(DeviceInfo)])
            ok(get_info(selected, C.byref(info)), 'device info')
            self.device = (info.description or info.name or b'CPU').decode(errors='replace')
            lib.transcribe_session_params_init(C.byref(sp))
            sp.n_threads = threads
            ok(lib.transcribe_session_init(self.model, C.byref(sp), C.byref(self.session)), 'init')
            lib.transcribe_run_params_init(C.byref(self.rp))
            self.rp.itn = 2 if 'nano' in model_file.name.lower() else 0
            # Compile accelerator kernels before the first real utterance.
            if self.backend.lower() != 'cpu':
                self.transcribe(bytes(32000))
        except Exception:
            self.close()
            raise

    def transcribe(self, pcm, language='zh'):
        self.rp.language = b'en' if language == 'en' else b'zh'
        samples = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        data = samples.ctypes.data_as(C.POINTER(C.c_float))
        ok(self.lib.transcribe_run(self.session, data, samples.size, C.byref(self.rp)), 'run')
        return (self.lib.transcribe_full_text(self.session) or b'').decode().strip()

    def close(self):
        if self.session:
            self.lib.transcribe_session_free(self.session)
            self.session = None
        if self.model:
            self.lib.transcribe_model_free(self.model)
            self.model = None
        self.dll_dir.close()


def load_vad(filename):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    return ort.InferenceSession(filename, opts, providers=['CPUExecutionProvider'])


class SileroStream:
    def __init__(self, model):
        self.model = model
        self.context = np.zeros(64, dtype=np.float32)
        self.state = np.zeros((2, 1, 128), dtype=np.float32)

    def probability(self, pcm):
        samples = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        window = np.concatenate((self.context, samples))
        score, self.state = self.model.run(None, {
            'input': window[None, :], 'state': self.state, 'sr': np.array(16000, dtype=np.int64)
        })
        self.context = samples[-64:]
        return float(score.item())
