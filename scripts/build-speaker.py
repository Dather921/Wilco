"""Build the optional in-memory speaker filter alongside the current Windows KWS."""
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sdk = root / "artifacts/wake-native"
cache = root / "artifacts/speaker/models"
dest = root / "native/bin/publish/speaker"
vox = "https://github.com/arbazsiddiqui/voxlock/releases/download/sherpa-onnx-models/"
cam = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/"
models = {
    "voxlock_chunk_int8.onnx": (vox, "df61a9d0062b0adbcf1182302b1eb8b815f15ac47ea4923e8e164c1aff64121d"),
    "voxlock_enroll.onnx": (vox, "5d06048c156bb8cd422d29848e6d38fb26a7b39f6f7fd92eccf2a6ed1ce003c6"),
    "3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx": (cam, "e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25"),
}


def prepare():
    cache.mkdir(parents=True, exist_ok=True)
    dest.mkdir(parents=True, exist_ok=True)
    for name, (url, digest) in models.items():
        model = cache / name
        if not model.is_file() or hashlib.sha256(model.read_bytes()).hexdigest() != digest:
            partial = model.with_suffix(".tmp")
            subprocess.run(["curl.exe", "-fsSL", "--retry", "2", "--max-time", "240",
                            "-o", str(partial), url + name], check=True)
            if hashlib.sha256(partial.read_bytes()).hexdigest() != digest:
                raise ValueError(f"Invalid model download: {name}")
            partial.replace(model)
        shutil.copy2(model, dest / name)
    build = sdk / "build"
    subprocess.run(["cmake", "-S", str(root/"native/wake"), "-B", str(build), "-G",
                    "Visual Studio 17 2022", "-A", "x64", f"-DSHERPA_SDK={sdk}"], check=True)
    subprocess.run(["cmake", "--build", str(build), "--config", "Release",
                    "--target", "SpeakerOnnx"], check=True)
    shutil.copy2(build / "Release/SpeakerOnnx.exe", dest.parent / "wake/SpeakerOnnx.exe")
    shutil.copy2(dest.parent / "wake/LICENSE-sherpa-onnx.txt", dest / "LICENSE-Apache-2.0.txt")
    (dest / "models.json").write_text(json.dumps({
        "VoxLock": "https://github.com/arbazsiddiqui/voxlock (Apache-2.0)",
        "CAM++": "https://modelscope.cn/models/iic/speech_campplus_sv_zh-cn_16k-common (Apache-2.0)",
        "models": {name: {"source": url + name, "sha256": digest}
                   for name, (url, digest) in models.items()}
    }, indent=2), encoding="utf8")


if __name__ == "__main__":
    prepare()
