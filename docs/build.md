**English** · [简体中文](build.zh-CN.md) · [Wilco](../README.md)

# Building Wilco on Windows

## Run the core tests

Use Windows x64, Node.js 24, and npm. The minimum Node.js version declared by the app is 22.19. Run the commands below in PowerShell from the repository root.

```powershell
npm ci
npm test
```

The tests use local fixtures for editing, clarification, scheduling, thread recovery, voice controls, and settings. Run `node --test tests/core/public-setup.test.mjs` to check setup on its own. You can configure models and sign in to Codex when you use the app.

## Build the native components

Install Python 3.13 x64, CMake 3.20 or later, the Visual Studio 2022 Desktop development with C++ workload, the Windows SDK, and .NET Framework 4.x. Open an x64 Developer PowerShell for Visual Studio. Download Electron, then build the Windows helpers.

```powershell
node node_modules/electron/install.js
npm run build:driver
python -m venv artifacts/wake-lab/venv
.\artifacts\wake-lab\venv\Scripts\python.exe -m pip install -r scripts/wake-lab/requirements.txt
python scripts/wake-lab/setup.py
.\artifacts\wake-lab\venv\Scripts\python.exe scripts/build-native-wake.py
npm run build:speaker
```

The wake word build fetches the sherpa-onnx header, license, and keyword model from GitHub. The speaker build reuses that SDK and downloads three ONNX files. The scripts verify model digests and write the output to `native/bin/publish`. Keep the virtual environment at the path shown above even if your system Python is installed elsewhere.

## Prepare the speech runtime

The staging script accepts a dedicated Windows x64 runtime directory. You can use `resources/speech-demo` from an unpacked build of the same Wilco version or assemble the directory from upstream components. Use a clean, trusted directory because the script runs its Python interpreter and native libraries. The app package includes the reference recording, so make sure you have the rights to distribute it.

```text
speech-runtime/
  runtime/python.exe
  runtime/Lib/site-packages/
  transcribe/contract.json
  transcribe/transcribe.dll
  transcribe/ggml*.dll
  cpu/qwen.dll
  cpu/ggml*.dll
  vulkan/qwen.dll          optional, include matching ggml*.dll files
  silero.onnx
  reference.wav
```

| Path | Requirements |
| --- | --- |
| `runtime` | A self-contained [Python 3.13 x64](https://www.python.org/downloads/windows/) installation with the standard library, required DLLs, and packages listed below. For the embeddable distribution, add `Lib\site-packages` to `python313._pth`. |
| `transcribe` | Use the Windows x64 cpu-vulkan release of [transcribe.cpp v0.4.2](https://github.com/handy-computer/transcribe.cpp/releases/tag/v0.4.2). Keep the license files, CPU backends, and `contract.json`. The expected version is 0.4.2 and the header hash is `f99ad4169374b8f3`. |
| `cpu` and `vulkan` | Build the shared libraries from [qwentts.cpp](https://github.com/ServeurpersoCom/qwentts.cpp/tree/2edb35f87b709a070b2d5379f77e5c52a1daa585). The bindings require ABI 6. Keep each set of DLLs in its own directory. A CPU-only build works through the playback service’s CPU fallback. |
| `silero.onnx` | Use a 16 kHz [Silero VAD](https://github.com/snakers4/silero-vad) model with inputs `input`, `state`, and `sr`, and state shape `[2, 1, 128]`. The SHA-256 digest of the file tested with this release is `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3`. |
| `reference.wav` | Supply a clean single-speaker recording you have permission to use, preferably 24 kHz mono. It sets the playback voice. Speaker enrollment in Settings is used separately to filter microphone input. |

This example puts `speech-runtime` next to the repository. Use Python 3.13 x64 for both the target runtime and the installation command.

```powershell
python -m pip install --only-binary=:all: --target ..\speech-runtime\runtime\Lib\site-packages fastapi uvicorn websockets numpy scipy soundfile onnxruntime
```

To build qwentts.cpp, put the source revision linked above and its submodules in `..\qwentts.cpp`. For the CPU build, run the following commands and copy `qwen.dll` and the matching `ggml*.dll` files to `cpu`. For an optional Vulkan build, install the Vulkan SDK, use a separate build directory, and set `-DGGML_VULKAN=ON`.

```powershell
cmake -S ..\qwentts.cpp -B artifacts/qwen-cpu -G "Visual Studio 17 2022" -A x64 -DGGML_NATIVE=OFF -DGGML_CUDA=OFF -DGGML_METAL=OFF -DGGML_VULKAN=OFF -DQWEN_SHARED=ON -DBUILD_SHARED_LIBS=ON
cmake --build artifacts/qwen-cpu --config Release --target qwen
```

Stage the runtime once the files are in place. The script checks the required files and transcribe.cpp contract, copies the service sources from this repository, tests the Python imports, and loads the VAD model. It writes `artifacts/speech-demo` after these checks pass. Move any previous build aside first.

```powershell
python scripts/prepare-speech.py ..\speech-runtime
```

After changing `infra/voice-services`, stage the runtime again before launching from source. Packaging reads the service scripts directly from the repository.

## Launch and package

Set a separate development profile before launching the app. Choose speech models in Settings on first launch. Wilco downloads the required GGUF files on demand. For live tasks, install and sign in to Codex on this PC.

```powershell
$env:VWA_CONFIG_DIR = Join-Path (Get-Location) 'artifacts\dev-profile'
npm start
```

Quit the app, then create and verify an unpacked build. Complete the native and speech runtime steps first. The verifier checks application files, icons, speech assets, native helpers, and model digests. It writes the verification results under `release`.

```powershell
npm run pack
npm run verify
```

Launch the packaged app from `release\win-unpacked\Wilco.exe`. The following test uses an isolated profile and offscreen windows to exercise setup, window closing, tray navigation, and the floating task panel. It substitutes test doubles for tray presentation and keyboard shortcuts.

```powershell
$env:VWA_EDITOR_TEST_ROOT = (Resolve-Path 'release\win-unpacked\resources\app.asar').Path
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
node node_modules/electron/cli.js tests/live/library-lifecycle.cjs
```

Run `npm run dist` to create an installer and ZIP, or `npm run dist:portable` to create a single executable. Default builds are unsigned. Before distributing binaries, review the [third-party notices](../THIRD_PARTY_NOTICES.md) and the actual contents of your package, including the reference recording, runtimes, and models.
