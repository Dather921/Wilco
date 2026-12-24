import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{KeywordManager}=require('../../desktop/keywords.cjs'),{encodeKeyword}=require('../../desktop/keyword-lexicon.cjs');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-kws-fixture-'));
for(const name of ['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt','onnxruntime.dll','sherpa-onnx-c-api.dll'])fs.writeFileSync(path.join(dir,name),'fixture');
fs.writeFileSync(path.join(dir,'pronunciations.json'),JSON.stringify({chars:{你:'n i',好:'h ao',助:'zh u',手:'sh ou',修:'x iu',改:'g ai',任:'r en',务:'w u',银:'y in',行:'x ing'},phrases:{银行:'y in h ang'}}));
const settings={keywordEnabled:true,wakePhrase:'你好助手',revisionPhrase:'修改任务',stopPhrase:'好就这样'};
function child(){const c=new EventEmitter();c.stdout=new EventEmitter();c.stderr=new EventEmitter();c.stdin=new EventEmitter();c.writes=[];c.stdin.write=s=>c.writes.push(s);c.stdin.end=()=>{c.exitCode=0;};c.kill=()=>{c.exitCode=0;};return c;}
test('ONNX configuration is explicit, independent from SAPI and excludes the stop phrase',()=>{
 let args;const c=child(),commands=[];
 const k=new KeywordManager('KeywordOnnx.exe',()=>{},(a,d)=>commands.push({a,d}),(_e,a)=>{args=a;return c;},{family:'onnx',resourceDir:dir});
 k.configure(settings);assert.ok(args.includes('--model'));assert.ok(!args.includes('--stop'));assert.ok(!args.includes('好就这样'));assert.ok(!args.includes('--speaker-audio'));
 c.stdout.emit('data','{"type":"ready","engine":"sherpa-onnx","runtime":"2.0.3","device":"cpu","threshold":0.35,"chunkMs":160}\n');k.capture({key:JSON.stringify(['default','']),ready:true});
 c.stdout.emit('data','{"type":"keyword","kind":"wake","engine":"sherpa-onnx","text":"你好助手","threshold":0.35,"audioPositionMs":100,"audioDurationMs":700}\n');
 assert.equal(commands[0].d.keyword.engine,'sherpa-onnx');assert.equal(commands[0].d.keyword.confidence,undefined);assert.equal(commands[0].d.keyword.threshold,.35);assert.equal(k.status.device,'cpu');k.stop();
});
test('lexicon uses phrase readings; unsupported glyphs do not fall back to system speech',()=>{
 assert.equal(encodeKeyword('银行助手',dir),'y in h ang zh u sh ou');let spawns=0;
 const k=new KeywordManager('KeywordOnnx.exe',()=>{},()=>{},()=>{spawns++;return child();},{family:'onnx',resourceDir:dir});
 k.configure({...settings,wakePhrase:'未知助手'});assert.equal(k.status.state,'error');assert.equal(spawns,0);assert.match(k.status.error,/不支持/u);k.stop();
});
test('native unexpected exit retries twice, old process events cannot trigger and disabled stops recovery',t=>{
 t.mock.timers.enable({apis:['setTimeout']});const children=[],commands=[];
 const k=new KeywordManager('KeywordOnnx.exe',()=>{},a=>commands.push(a),()=>{const c=child();children.push(c);return c;},{family:'onnx',resourceDir:dir});
 k.configure(settings);children[0].emit('exit',2);t.mock.timers.tick(1001);assert.equal(children.length,2);
 children[0].stdout.emit('data','{"type":"keyword","kind":"wake"}\n');assert.equal(commands.length,0);
 children[1].emit('exit',2);t.mock.timers.tick(2001);assert.equal(children.length,3);
 children[2].emit('exit',2);t.mock.timers.tick(8000);assert.equal(children.length,3);assert.equal(k.status.state,'error');
 k.configure({...settings,keywordEnabled:false});t.mock.timers.tick(8000);assert.equal(children.length,3);k.stop();
});
