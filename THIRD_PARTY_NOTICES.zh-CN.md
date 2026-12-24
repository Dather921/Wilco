[English](THIRD_PARTY_NOTICES.md) · **简体中文** · [Wilco](README.zh-CN.md)

# 第三方组件与资源

[Apache-2.0](LICENSE) 适用于 Wilco 自有源代码。下面列出构建和使用时涉及的主要第三方项目及许可来源。再分发桌面包时请随实际构建保留上游要求的许可证、版权声明和 NOTICE。

## 应用及开发依赖

- 窗口、系统托盘与打包使用 Electron 和 electron-builder。Electron 的发行包还包含 Chromium 等组件的许可文件。[Electron](https://github.com/electron/electron) · [electron-builder](https://github.com/electron-userland/electron-builder)
- Node.js 依赖含 ws 和 Pi SDK。精确版本、来源和完整性摘要见 [package-lock.json](package-lock.json)。依赖包自带的许可证适用于相关代码。
- Codex 由用户另行安装并登录。使用服务时适用所选服务商和账号的条款。[Codex](https://github.com/openai/codex)

## 唤醒和说话人过滤

| 组件 | 构建时获取的材料 |
| --- | --- |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) | Apache-2.0。唤醒构建包含 C API、[Zipformer KWS 模型](https://github.com/k2-fsa/sherpa-onnx/issues/3802)及模型清单。 |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT。仓库保留了[许可文本](native/wake/LICENSE-onnxruntime.txt)。 |
| [pypinyin](https://github.com/mozillazg/python-pinyin) | MIT。构建步骤从词典生成唤醒词发音表并复制许可。 |
| [VoxLock](https://github.com/arbazsiddiqui/voxlock) 和 [CAM++](https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common) | 模型源及校验值见[声纹构建脚本](scripts/build-speaker.py)。分发时保留模型来源和对应许可。 |

## 识别、播报与音频

- 语音运行库使用 [Python](https://docs.python.org/3/license.html)、[transcribe.cpp](https://github.com/handy-computer/transcribe.cpp)、[Silero VAD](https://github.com/snakers4/silero-vad)、[qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp) 和相关 Python、GGML 本机库。Windows VC 运行库的分发适用 [Microsoft 许可条款](https://visualstudio.microsoft.com/license-terms/)。
- 识别与播报权重由用户在设置中下载或导入。转换文件和原模型的许可需分别查看。[Fun-ASR Nano](https://huggingface.co/handy-computer/Fun-ASR-Nano-2512-gguf) · [Qwen3-ASR](https://huggingface.co/handy-computer/Qwen3-ASR-0.6B-gguf) · [Qwen3-TTS](https://huggingface.co/Serveurperso/Qwen3-TTS-GGUF) · [下载清单](desktop/speech-models.cjs)
- RC4 Windows 版使用 CosyVoice 仓库内的 `asset/zero_shot_prompt.wav` 作为播报参考音频 `reference.wav`。该项目采用 Apache-2.0 许可证，样例 SHA-256 为 `c7b31d6dbe7cc6a716dded00550db5b50940bf209e424e4ad207b12e657c8ff6`。自行更换录音时请确保拥有录音的使用和分发许可。[CosyVoice 样例](https://github.com/FunAudioLLM/CosyVoice/blob/main/asset/zero_shot_prompt.wav) · [许可证](https://github.com/FunAudioLLM/CosyVoice/blob/main/LICENSE)
- 安装包附有 Silero VAD、qwentts.cpp、GGML 和 cpp-httplib 的许可文本。[运行库许可证](native/licenses)
