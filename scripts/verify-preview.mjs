import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import * as asar from '@electron/asar';
const root=process.cwd(),output=path.resolve(process.argv[2]||'release'),archive=path.join(output,'win-unpacked/resources/app.asar');
const pkg=JSON.parse(await fs.readFile('package.json','utf8')),files=[];
const excluded=new Set(pkg.build.files.filter(file=>file.startsWith('!')).map(file=>file.slice(1)));
async function walk(directory){for(const e of await fs.readdir(directory,{withFileTypes:true})){const file=path.join(directory,e.name);if(excluded.has(file.replaceAll('\\','/')))continue;if(e.isDirectory())await walk(file);else files.push(file);}}
for(const folder of ['src','web','desktop'])await walk(folder);
const included=files.filter(file=>![...excluded].some(glob=>path.matchesGlob(file,glob)));
for(const file of included){const source=await fs.readFile(file),packed=asar.extractFile(archive,file);if(!source.equals(packed))throw Error('Packaged source mismatch: '+file);}
for(const entry of asar.listPackage(archive)){
 const name=entry.replaceAll('\\','/').replace(/^\//,'');
 if((name.startsWith('web/')||name.startsWith('desktop/'))&&[...excluded].some(glob=>path.matchesGlob(name,glob)))throw Error('Development UI unexpectedly packaged: '+name);
}
const audioRoot=path.join(output,'win-unpacked/resources/speech-demo');
for(const file of ['runtime/python.exe','silero.onnx','transcribe/transcribe.dll','cpu/qwen.dll','reference.wav']){
  const source=await fs.readFile(path.join('artifacts/speech-demo',file));
  if(!source.length || !source.equals(await fs.readFile(path.join(audioRoot,file))))throw Error('Speech resource mismatch: '+file);
}
if((await fs.readdir(audioRoot,{recursive:true})).some(name=>name.endsWith('.gguf')))throw Error('Speech weights must be downloaded during setup');
for(const file of ['demo_speech.py','asr_service.py','tts_cpu_service.py','qwen_cpp_backend.py','streaming.py','transcribe_cpu.py']){
 if(!(await fs.readFile(path.join(audioRoot,file))).equals(await fs.readFile(path.join('infra/voice-services',file))))throw Error('Outdated speech runtime: '+file);
}
const packedPackage=JSON.parse(asar.extractFile(archive,'package.json')),packedVersion=packedPackage.version;if(![pkg.version,pkg.version+'-private'].includes(packedVersion))throw Error('Packaged version mismatch');
const windowsIcon=await fs.readFile(path.join(output,'win-unpacked/resources/Wilco.ico'));
if(!windowsIcon.equals(await fs.readFile(pkg.build.win.icon)))throw Error('Wilco.ico mismatch');
const {NtExecutable,NtExecutableResource}=await import('pe-library');
const program=await fs.readFile(path.join(output,'win-unpacked/Wilco.exe'));
const icons=NtExecutableResource.from(NtExecutable.from(program,{ignoreCert:true})).entries.filter(entry=>entry.type===3);
const sizes=windowsIcon.readUInt16LE(4);
if(!sizes)throw Error('Wilco.ico is empty');
for(let i=0;i<sizes;i++){
  const entry=6+i*16;
  const start=windowsIcon.readUInt32LE(entry+12);
  const bytes=windowsIcon.subarray(start,start+windowsIcon.readUInt32LE(entry+8));
  if(!icons.some(icon=>bytes.equals(Buffer.from(icon.bin))))throw Error('Wilco.exe missing icon '+i);
}
console.log('Verified Wilco.exe and external icon sizes:',sizes);
const driver=await fs.readFile('native/bin/publish/WindowsDriver.exe');if(!driver.equals(await fs.readFile(path.join(output,'win-unpacked/resources/driver/WindowsDriver.exe'))))throw Error('Driver mismatch');
for(const name of ['WindowsInspect.exe','InputMonitor.exe','WindowProbe.exe']){const original=await fs.readFile('native/bin/publish/'+name);const bundled=await fs.readFile(path.join(output,'win-unpacked/resources/driver',name));if(!original.equals(bundled))throw Error('Driver mismatch: '+name);}
const wakeRoot=path.join(output,'win-unpacked/resources/driver/wake');
const speakerRoot=path.join(output,'win-unpacked/resources/driver/speaker');
const speaker=JSON.parse(await fs.readFile('native/bin/publish/speaker/models.json','utf8'));
for(const [file,model] of Object.entries(speaker.models)){
  const data=await fs.readFile(path.join(speakerRoot,file));
  if(createHash('sha256').update(data).digest('hex')!==model.sha256)throw Error('Speaker model mismatch: '+file);
}
const speakerExecutable=await fs.readFile('native/bin/publish/wake/SpeakerOnnx.exe');
if(!speakerExecutable.equals(await fs.readFile(path.join(wakeRoot,'SpeakerOnnx.exe'))))throw Error('Speaker helper mismatch');
const wakeManifest=JSON.parse(await fs.readFile('native/bin/publish/wake/manifest.json','utf8'));
for(const item of wakeManifest.files){const source=await fs.readFile(path.join('native/bin/publish/wake',item.file)),packed=await fs.readFile(path.join(wakeRoot,item.file));if(!source.equals(packed)||createHash('sha256').update(packed).digest('hex')!==item.sha256)throw Error('Wake resource mismatch: '+item.file);}
try{await fs.access(path.join(output,'win-unpacked/resources/driver/KeywordListener.exe'));throw Error('Legacy SAPI helper must not ship');}catch(error){if(error.code!=='ENOENT')throw error;}
const entries=asar.listPackage(archive);if(entries.some(name=>/^[/\\](?:artifacts|release|sandbox|data)[/\\]/.test(name)))throw Error('Unexpected private/build directory in archive');
if(entries.some(name=>name.replaceAll('\\','/').endsWith('/desktop/dev-records.cjs')))throw Error('Development record purge must not ship');
const runtime=path.join(output,'win-unpacked/resources/app.asar.unpacked');
if(pkg.build.asarUnpack?.includes('node_modules/**')){
 await fs.access(path.join(runtime,'src/pi-runner.mjs'));
 for(const name of ['pi-tui','pi-ai','pi-agent-core','pi-coding-agent']){const directory=path.join(runtime,'node_modules/@earendil-works',name),meta=JSON.parse(await fs.readFile(path.join(directory,'package.json'),'utf8'));if(meta.version!=='1.2.0')throw Error('Unexpected SDK version');await fs.access(path.join(directory,meta.main||'dist/index.js'));}
}
let executable;
for(const candidate of [`Wilco-${packedVersion}-windows.exe`,`Wilco-Setup-${packedVersion}-windows.exe`,'win-unpacked/Wilco.exe']){const file=path.join(output,candidate);try{await fs.access(file);executable=file;break;}catch{}}
if(!executable)throw Error('Packaged executable missing');
const sha256=createHash('sha256').update(await fs.readFile(executable)).digest('hex');
const archiveSha256=createHash('sha256').update(await fs.readFile(archive)).digest('hex');
await fs.writeFile(executable+'.sha256',sha256+'\n');const report={version:packedVersion,sourceFiles:included.length,matched:true,driverMatched:true,driverCount:5,wake:{engine:'sherpa-onnx',files:wakeManifest.files.length,threshold:wakeManifest.threshold,device:wakeManifest.device,chunkMs:wakeManifest.chunkMs},detailedDiagnostics:packedPackage.talkDiagnostics===true,executable,sha256,archiveSha256};await fs.writeFile(path.join(output,'manifest.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
