"""Stage a trusted, redistributable Windows speech runtime and the current services."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "artifacts/speech-demo"
REQUIRED = (
    "runtime/python.exe", "transcribe/transcribe.dll", "transcribe/contract.json",
    "cpu/qwen.dll", "silero.onnx", "reference.wav",
)
SKIP = {"__pycache__", ".git", "app-settings.json", ".npmrc"}
EXCLUDED = {".log", ".db", ".sqlite", ".pem", ".pfx", ".key", ".jsonl", ".pyc",
            ".gguf", ".wav", ".mp3", ".pcm", ".safetensors"}


def copy_component(source, destination):
    if source.is_symlink() or source.is_junction():
        raise ValueError(f"Linked runtime path: {source}")
    if source.name in SKIP or source.name.startswith(".env") or source.suffix.lower() in EXCLUDED:
        return
    if source.is_dir():
        destination.mkdir()
        for child in source.iterdir():
            copy_component(child, destination / child.name)
    elif source.is_file():
        shutil.copy2(source, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Prepared runtime root, see docs/build.md")
    args = parser.parse_args()
    source = args.directory.resolve(strict=True)
    if DEST.exists():
        parser.error(f"Move the existing build aside first: {DEST}")
    if source in DEST.parents:
        parser.error("Use a dedicated runtime directory outside the output tree")
    for name in REQUIRED:
        item = source / name
        if item.is_symlink() or not item.is_file() or not item.stat().st_size:
            parser.error(f"Missing or invalid runtime file: {name}")
    abi = json.loads((source / "transcribe/contract.json").read_text("utf8"))
    if abi.get("version") != "0.4.2" or abi.get("header_hash") != "f99ad4169374b8f3":
        parser.error("Expected transcribe.cpp 0.4.2 (header f99ad4169374b8f3)")
    DEST.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DEST.parent) as temp:
        stage = Path(temp) / "speech-demo"
        stage.mkdir()
        for name in ("runtime", "transcribe", "cpu"):
            copy_component(source / name, stage / name)
        if (source / "vulkan/qwen.dll").is_file():
            copy_component(source / "vulkan", stage / "vulkan")
        for name in ("silero.onnx", "reference.wav"):
            shutil.copy2(source / name, stage / name)
        package = json.loads((ROOT / "package.json").read_text("utf8"))
        services = next(item for item in package["build"]["extraResources"]
                        if item["from"] == "infra/voice-services")
        for name in services["filter"]:
            shutil.copy2(ROOT / services["from"] / name, stage / name)
        subprocess.run([stage / "runtime/python.exe", "-I", "-B", "-c",
                        "import sys; sys.path.insert(0, '.'); "
                        "import asr_service, tts_cpu_service, uvicorn, websockets; "
                        "from transcribe_cpu import load_vad; load_vad('silero.onnx')"],
                       cwd=stage, check=True)
        stage.rename(DEST)
    print(f"Speech runtime ready: {DEST}")


if __name__ == "__main__":
    main()
