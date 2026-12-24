**English** · [简体中文](THIRD_PARTY_NOTICES.zh-CN.md) · [Wilco](README.md)

# Third-party components and resources

The [Apache License 2.0](LICENSE) covers Wilco’s own source code. This page identifies the main third-party components used during development and at runtime. When redistributing a desktop build, include the licenses, copyright notices, and NOTICE files required by the components in that build.

## Application and development dependencies

- Wilco uses Electron and electron-builder for desktop windows, the system tray, and packaging. The Electron distribution includes license files for Chromium and other components. [Electron](https://github.com/electron/electron) · [electron-builder](https://github.com/electron-userland/electron-builder)
- Node.js dependencies include ws and the Pi SDK. Each package carries its own license. For exact versions, sources, and integrity digests, see [package-lock.json](package-lock.json).
- Users install and sign in to Codex separately. The terms of the selected provider and account apply to the services used. [Codex](https://github.com/openai/codex)

## Wake word and speaker filtering

| Component | Materials used in the build |
| --- | --- |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0. The wake word build includes the C API, the [Zipformer keyword spotting model](https://github.com/k2-fsa/sherpa-onnx/issues/3802), and a model manifest. |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT. The repository includes the [license text](native/wake/LICENSE-onnxruntime.txt). |
| [pypinyin](https://github.com/mozillazg/python-pinyin) | MIT. The build generates a pronunciation table from the dictionary and copies the license. |
| [VoxLock](https://github.com/arbazsiddiqui/voxlock) and [CAM++](https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common) | The [speaker build script](scripts/build-speaker.py) lists model sources and digests. Preserve the source details and applicable licenses when distributing the models. |

## Recognition, playback, and audio

- The speech runtime uses Python, transcribe.cpp, Silero VAD, qwentts.cpp, and related Python and native GGML libraries. The Windows VC runtime has separate redistribution terms. [Python](https://docs.python.org/3/license.html) · [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) · [Silero VAD](https://github.com/snakers4/silero-vad) · [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp) · [Microsoft license terms](https://visualstudio.microsoft.com/license-terms/)
- Users download or import recognition and synthesis weights in Settings. Review the terms for both the converted files and the original models. [Fun-ASR Nano](https://huggingface.co/handy-computer/Fun-ASR-Nano-2512-gguf) · [Qwen3-ASR](https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf) · [Qwen3-TTS](https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF) · [Download manifest](desktop/speech-models.cjs)
- The RC4 Windows release uses the CosyVoice sample `asset/zero_shot_prompt.wav` as `reference.wav` for the playback voice. The source repository publishes it under Apache-2.0. The SHA-256 digest is `c7b31d6dbe7cc6a716dded00550db5b50940bf209e424e4ad207b12e657c8ff6`. Builders using another voice must have permission to distribute the recording. [CosyVoice sample](https://github.com/FunAudioLLM/CosyVoice/blob/main/asset/zero_shot_prompt.wav) · [License](https://github.com/FunAudioLLM/CosyVoice/blob/main/LICENSE)
- The release includes license texts for Silero VAD, qwentts.cpp, GGML and cpp-httplib. [Runtime licenses](native/licenses)
