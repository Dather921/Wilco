"""Build-only Python tool. The shipped KWS runtime has no Python dependency."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import urllib.request

ROOT=Path(__file__).resolve().parents[1]
SDK=ROOT/'artifacts/wake-native'
OUTPUT=ROOT/'native/bin/publish/wake'
MODEL=ROOT/'artifacts/wake-lab/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20'
LIB=ROOT/'artifacts/wake-lab/venv/Lib/site-packages/sherpa_onnx/lib'

def github_file(repo,filename,ref='v2.0.3'):
    request=urllib.request.Request(f'https://api.github.com/repos/{repo}/contents/{filename}?ref={ref}',headers={'User-Agent':'Talk-native-wake-build'})
    data=json.load(urllib.request.urlopen(request,timeout=30))
    return base64.b64decode(data['content'])

def prepare():
    SDK.mkdir(parents=True,exist_ok=True);OUTPUT.mkdir(parents=True,exist_ok=True)
    header=(SDK/'c-api.h').read_bytes() if (SDK/'c-api.h').is_file() else github_file('k2-fsa/sherpa-onnx','sherpa-onnx/c-api/c-api.h')
    if hashlib.sha256(header).hexdigest()!='1f738de63a206328253ff471edda96b011fa1bd6f2a028f82967a7761abc2edd':
        raise RuntimeError('Pinned sherpa-onnx v2.0.3 header hash mismatch')
    (SDK/'c-api.h').write_bytes(header)
    for name in ['sherpa-onnx-c-api.lib','sherpa-onnx-c-api.dll','onnxruntime.dll']:
        shutil.copy2(LIB/name,(SDK if name.endswith('.lib') else OUTPUT)/name)
    model_manifest=json.loads((MODEL.parent/'model-manifest.json').read_text(encoding='utf8'))
    model_hashes={Path(item['file']).name:item['sha256'] for item in model_manifest['files']}
    for src,target in [('encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx','encoder.onnx'),('decoder-epoch-13-avg-2-chunk-8-left-64.onnx','decoder.onnx'),('joiner-epoch-13-avg-2-chunk-8-left-64.int8.onnx','joiner.onnx'),('tokens.txt','tokens.txt'),('en.phone','en.phone')]:
        if hashlib.sha256((MODEL/src).read_bytes()).hexdigest()!=model_hashes[src]:raise RuntimeError('Model hash mismatch: '+src)
        shutil.copy2(MODEL/src,OUTPUT/target)
    from pypinyin import pinyin,Style
    from pypinyin.constants import PHRASES_DICT
    from pypinyin.contrib.tone_convert import to_initials,to_finals_tone
    allowed={line.split()[0] for line in (MODEL/'tokens.txt').read_text(encoding='utf8').splitlines()}
    def encode(text):
        tokens=[]
        for item in pinyin(text,style=Style.TONE):
            for token in [to_initials(item[0],strict=False),to_finals_tone(item[0],strict=False)]:
                if token:tokens.append(token)
        return ' '.join(tokens) if tokens and all(t in allowed for t in tokens) else None
    chars={chr(cp):encode(chr(cp)) for cp in range(0x3400,0xa000)}
    chars={k:v for k,v in chars.items() if v}
    phrases={k:encode(k) for k in PHRASES_DICT if 2<=len(k)<=8 and all('\u3400'<=c<='\u9fff' for c in k)}
    phrases={k:v for k,v in phrases.items() if v}
    (OUTPUT/'pronunciations.json').write_text(json.dumps({'source':'pypinyin 0.55.0 (MIT)','chars':chars,'phrases':phrases},ensure_ascii=False,separators=(',',':')),encoding='utf8')
    if not (OUTPUT/'LICENSE-sherpa-onnx.txt').is_file():
        (OUTPUT/'LICENSE-sherpa-onnx.txt').write_bytes(github_file('k2-fsa/sherpa-onnx','LICENSE'))
    shutil.copy2(ROOT/'native/wake/LICENSE-onnxruntime.txt',OUTPUT/'LICENSE-onnxruntime.txt')
    pin_license=next((LIB.parents[1]/'pypinyin-0.55.0.dist-info/licenses').rglob('LICENSE*'))
    shutil.copy2(pin_license,OUTPUT/'LICENSE-pypinyin.txt')
    # VC runtime files are redistributed app-locally, never installed globally.
    redist=os.environ.get('VCToolsRedistDir')
    runtime=Path(redist)/'x64/Microsoft.VC143.CRT' if redist else None
    if runtime and runtime.is_dir():
        for file in runtime.glob('*.dll'):
            shutil.copy2(file,OUTPUT/file.name)
    else:
        for name in ['msvcp140.dll','msvcp140_1.dll','msvcp140_2.dll','vcruntime140.dll','vcruntime140_1.dll','concrt140.dll']:
            source=Path(os.environ['SystemRoot'])/'System32'/name
            if not source.is_file():raise RuntimeError(f'App-local VC runtime file missing: {name}')
            shutil.copy2(source,OUTPUT/name)
    notices={'engine':'sherpa-onnx 2.0.3','model':'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20','modelArchiveSha256':'68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6','modelLicense':'Apache-2.0, confirmed by upstream maintainers at https://github.com/k2-fsa/sherpa-onnx/issues/3802','runtimeSource':'sherpa-onnx-core 2.0.3 Windows wheel','lexiconSource':'pypinyin 0.55.0, MIT','vcRuntime':'Microsoft VC143 CRT app-local redistributable; https://visualstudio.microsoft.com/license-terms/','headerSha256':hashlib.sha256(header).hexdigest()}
    (OUTPUT/'THIRD-PARTY.json').write_text(json.dumps(notices,indent=2),encoding='utf8')
    print(json.dumps({'characters':len(chars),'phrases':len(phrases),'lexiconBytes':(OUTPUT/'pronunciations.json').stat().st_size}),flush=True)

def main():
    prepare()
    build=SDK/'build'
    subprocess.run(['cmake','-S',str(ROOT/'native/wake'),'-B',str(build),'-G','Visual Studio 17 2022','-A','x64',f'-DSHERPA_SDK={SDK}'],check=True)
    subprocess.run(['cmake','--build',str(build),'--config','Release','--target','KeywordOnnx'],check=True)
    shutil.copy2(build/'Release/KeywordOnnx.exe',OUTPUT/'KeywordOnnx.exe')
    write_manifest()

def write_manifest():
    records=[]
    for file in sorted(OUTPUT.glob('*')):
        if file.is_file() and file.name not in ('manifest.json', 'SpeakerOnnx.exe'):records.append({'file':file.name,'bytes':file.stat().st_size,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()})
    (OUTPUT/'manifest.json').write_text(json.dumps({'runtime':'2.0.3','device':'cpu','threshold':.35,'chunkMs':160,'files':records},indent=2),encoding='utf8')
    print('Native ONNX wake resources built and hashed.',flush=True)

if __name__=='__main__':main()
