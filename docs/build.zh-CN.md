[English](build.md) · **简体中文** · [Wilco](../README.zh-CN.md)

# 在 Windows 上构建 Wilco

## 运行核心测试

在 Windows x64 上使用 Node.js 24 和 npm。应用声明的最低 Node.js 版本是 22.19。下文所有命令在仓库根目录的 PowerShell 中运行。

```powershell
npm ci
npm test
```

测试使用本地夹具，覆盖编辑、澄清、任务调度、线程恢复、语音控制和配置。可单独执行 `node --test tests/core/public-setup.test.mjs`。给应用配置模型和登录 Codex 属于实际使用步骤。

## 构建原生组件

准备 Python 3.13 x64、CMake 3.20+、Visual Studio 2022 的 C++ 桌面工作负载、Windows SDK 和 .NET Framework 4.x。使用 VS 的 x64 开发者 PowerShell。先获取 Electron，再编译桌面组件。

```powershell
node node_modules/electron/install.js
npm run build:driver
python -m venv artifacts/wake-lab/venv
.\artifacts\wake-lab\venv\Scripts\python.exe -m pip install -r scripts/wake-lab/requirements.txt
python scripts/wake-lab/setup.py
.\artifacts\wake-lab\venv\Scripts\python.exe scripts/build-native-wake.py
npm run build:speaker
```

唤醒组件需要从 GitHub 获取 sherpa-onnx 头文件、许可和 KWS 模型，声纹组件复用唤醒组件的 SDK 并下载三个 ONNX 文件。下载脚本检查模型摘要。编译结果位于 `native/bin/publish`。使用安装在其他位置的 Python 时也要保留这里的虚拟环境路径。

## 准备语音运行库

构建脚本接受一个单独的 Windows x64 运行库目录。有相同版本的 Wilco 目录版时，可以使用其 `resources/speech-demo`。也可以按下表从上游组件组装。请使用干净的专用目录，导入时会执行其中的 Python 和本机库。打包会包含这里的参考音频，应当拥有相应授权。

```text
speech-runtime/
  runtime/python.exe
  runtime/Lib/site-packages/
  transcribe/contract.json
  transcribe/transcribe.dll
  transcribe/ggml*.dll
  cpu/qwen.dll
  cpu/ggml*.dll
  vulkan/qwen.dll          可选，配套同一构建的 ggml*.dll
  silero.onnx
  reference.wav
```

| 目录或文件 | 上游和要求 |
| --- | --- |
| `runtime` | 可独立运行的 [Python 3.13 x64](https://www.python.org/downloads/windows/)，含标准库、相应 DLL 和下方依赖。使用嵌入式发行版时，把 `Lib\site-packages` 加入 `python313._pth`。 |
| `transcribe` | [transcribe.cpp v0.4.2](https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.4.2) Windows x64 的 cpu-vulkan 发行文件，保留许可、CPU 后端和 `contract.json`。绑定检查版本 0.4.2，头文件哈希为 `f99ad4169374b8f3`。 |
| `cpu` 和 `vulkan` | [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp/tree/2edb35f87b709a070b2d5379f77e5c52a1daa585) 的动态库，绑定要求 ABI 6。每组 DLL 放在各自目录。只有 CPU 版也可使用，播报服务会回退到 CPU。 |
| `silero.onnx` | [Silero VAD](https://github.com/snakers4/silero-vad) 的 16 kHz 兼容模型。输入为 `input`、`state`、`sr`，状态形状为 `[2, 1, 128]`。本版验证过的文件 SHA-256 为 `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`。 |
| `reference.wav` | 有权使用的单人干净参考音频，建议 24 kHz 单声道。用于合成播报音色。用户在设置中登记的声音仅用于说话人过滤。 |

以下示例将专用运行库放在仓库旁的 `speech-runtime` 中。目标 Python 和执行 pip 的 Python 都使用 3.13 x64。

```powershell
python -m pip install --only-binary=:all: --target ..\speech-runtime\runtime\Lib\site-packages fastapi uvicorn websockets numpy scipy soundfile onnxruntime
```

需要构建 qwentts.cpp 时，将上述版本源码及子模块放在 `..\qwentts.cpp`。以下为 CPU 版本的构建命令。将生成的 `qwen.dll` 和对应的 `ggml*.dll` 放入 `cpu`。可选的 Vulkan 构建需安装 Vulkan SDK，换用独立的构建目录并设 `-DGGML_VULKAN=ON`。

```powershell
cmake -S ..\qwentts.cpp -B artifacts/qwen-cpu -G "Visual Studio 17 2022" -A x64 -DGGML_NATIVE=OFF -DGGML_CUDA=OFF -DGGML_METAL=OFF -DGGML_VULKAN=OFF -DQWEN_SHARED=ON -DBUILD_SHARED_LIBS=ON
cmake --build artifacts/qwen-cpu --config Release --target qwen
```

运行库准备好后执行导入。脚本检查接口版本和必需文件，使用仓库内的服务源码，执行 Python 导入和 VAD 加载检查，成功后才写入 `artifacts/speech-demo`。若该目录已存在，请先移走旧构建。修改 `infra/voice-services` 后，源码启动前需重新导入。打包直接读取仓库内的服务源码。

```powershell
python scripts/prepare-speech.py ..\speech-runtime
```

## 启动与打包

开发时使用独立的配置目录。首次启动后在设置中选择语音模型，应用会按需下载 GGUF 文件。需要真实执行任务时，请在本机安装并登录 Codex。

```powershell
$env:VWA_CONFIG_DIR = Join-Path (Get-Location) 'artifacts\dev-profile'
npm start
```

退出应用后构建目录版并核对资源。`npm run verify` 会检查应用文件、图标、语音资源、原生程序和模型摘要，在 `release` 下写出校验结果。若只有核心测试环境，先完成上面的原生组件与语音运行库步骤。

```powershell
npm run pack
npm run verify
```

成品入口为 `release\win-unpacked\Wilco.exe`。以下测试使用隔离配置和离屏窗口，覆盖首次设置、关闭窗口、托盘导航和悬浮任务窗。托盘显示和快捷键使用测试替身。

```powershell
$env:VWA_EDITOR_TEST_ROOT = (Resolve-Path 'release\win-unpacked\resources\app.asar').Path
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node node_modules/electron/cli.js tests/live/library-lifecycle.cjs
```

`npm run dist` 生成安装程序和 ZIP，`npm run dist:portable` 生成单文件版。默认构建未签名。分发前需核对[第三方许可](../THIRD_PARTY_NOTICES.zh-CN.md)和实际随包资源，特别是参考录音、运行库和模型。
