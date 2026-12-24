"""Prepare an isolated wake-word experiment; no product settings are read."""
import hashlib
import json
from pathlib import Path
import tarfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / 'artifacts' / 'wake-lab'
NAME = 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20'
URL = f'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/{NAME}.tar.bz2'
API_URL = 'https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/assets/331699066'
SIZE = 32885699
SHA256 = '68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6'

def main():
    DEST.mkdir(parents=True, exist_ok=True)
    archive = DEST / f'{NAME}.tar.bz2'
    if not archive.exists() or hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() != SHA256:
        temp = archive.with_suffix('.download')
        request = urllib.request.Request(API_URL, headers={'User-Agent': 'Talk-Wake-Lab/1', 'Accept': 'application/octet-stream'})
        with urllib.request.urlopen(request, timeout=30) as response:
            download_url = response.geturl()
        def part(index):
            first, last = index * 4194304, min(SIZE, (index + 1) * 4194304) - 1
            req = urllib.request.Request(download_url, headers={'Range': f'bytes={first}-{last}', 'User-Agent': 'Talk-Wake-Lab/1'})
            with urllib.request.urlopen(req, timeout=45) as response:
                if response.status != 206 or response.headers.get('Content-Range') != f'bytes {first}-{last}/{SIZE}':
                    raise RuntimeError('Model server did not honor the verified download range')
                data = response.read()
            if len(data) != last - first + 1:
                raise RuntimeError('Incomplete model download range')
            print(f'Downloaded model part {index + 1}/8', flush=True)
            return data
        try:
            with ThreadPoolExecutor(max_workers=8) as pool:
                with temp.open('wb') as out:
                    for data in pool.map(part, range(8)):
                        out.write(data)
        except Exception:
            print('Range download unavailable; using official single-stream download.', flush=True)
            with urllib.request.urlopen(request, timeout=60) as response, temp.open('wb') as out:
                while data := response.read(1024 * 1024):
                    out.write(data)
                    print(f'Downloaded {out.tell()}/{SIZE} bytes', flush=True)
        with temp.open('rb') as src:
            if hashlib.file_digest(src, 'sha256').hexdigest() != SHA256:
                raise RuntimeError('Official model SHA256 mismatch')
        temp.replace(archive)
    with tarfile.open(archive) as bundle:
        bundle.extractall(DEST, filter='data')
    files = []
    for item in sorted((DEST / NAME).rglob('*')):
        if item.is_file():
            with item.open('rb') as src:
                digest = hashlib.file_digest(src, 'sha256').hexdigest()
            files.append({'file': item.relative_to(DEST).as_posix(), 'bytes': item.stat().st_size, 'sha256': digest})
    (DEST / 'model-manifest.json').write_text(json.dumps({'url': URL, 'archive_sha256': SHA256, 'files': files}, indent=2), encoding='utf-8')
    print(json.dumps({'ready': True, 'model': NAME, 'files': len(files)}))

if __name__ == '__main__':
    main()
