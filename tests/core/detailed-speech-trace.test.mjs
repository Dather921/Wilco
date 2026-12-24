import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {WorkbenchTraces} from '../../src/workbench-trace.mjs';import {TTSBroker} from '../../src/tts-broker.mjs';import {createServer} from '../../src/server.mjs';import {taskSpeechText} from '../../src/task-speech.mjs';

test('diagnostic PCM is replayable, quota bounded, chat scoped and clearing fences late writers',()=>{
 const db=new DatabaseSync(':memory:'),traces=new WorkbenchTraces(db,{detailed:true,maxAudioBytes:64,maxTraceAudioBytes:32});
 try{const id=traces.start('main'),pcm=Buffer.alloc(16,3),audio=traces.audio(id,'input:fixture',pcm,16000);assert.equal(traces.audio(id,'input:fixture',pcm,16000),audio);assert.equal(traces.audio(id,'input:fixture',pcm,16000),undefined);
 const view=traces.read(id,'main');assert.equal(view.audio[0].bytes,32);assert.ok(view.events.some(e=>e.name==='audio.limit'));assert.throws(()=>traces.wav(id,audio,'other'),/不属于/);
 const wav=traces.wav(id,audio,'main');assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.length,76);assert.deepEqual(wav.subarray(44),Buffer.concat([pcm,pcm]));traces.clear('main');assert.equal(traces.audio(id,'late',pcm,16000),undefined);assert.equal(db.prepare('SELECT COUNT(*) n FROM workbench_trace_audio').get().n,0);
 }finally{traces.close();db.close();}
});
test('production profile records basic events but never creates detailed content or audio',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-production-trace-')),app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir})});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const trace=app.workbenchTraces,id=trace.start('main');trace.event(id,'tts','audio.first',{bytes:16});trace.detail(id,'private','speech.summary',{text:'PRIVATE_DIAGNOSTIC_TEXT'});assert.equal(trace.audio(id,'private',Buffer.alloc(16),16000),undefined);
 const data=trace.read(id,'main');assert.equal(data.detailed,false);assert.equal(data.details.length,0);assert.equal(data.audio.length,0);assert.equal(data.events.length,2);assert.ok(!JSON.stringify(data).includes('PRIVATE_DIAGNOSTIC_TEXT'));
});
test('audio endpoint requires authentication and exact chat ownership',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-audio-route-')),app=await createServer({port:0,dataDir:dir,detailedTrace:true,settings:()=>({workspace:dir})});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const id=app.workbenchTraces.start('other'),audio=app.workbenchTraces.audio(id,'tts',Buffer.alloc(32),24000),url=app.origin+'/api/workbench-traces/'+id+'/audio/'+audio;
 assert.equal((await fetch(url)).status,401);assert.equal((await fetch(url,{headers:{'x-vwa-token':app.token}})).status,400);
 const current=app.workbenchTraces.start('main'),own=app.workbenchTraces.audio(current,'tts',Buffer.alloc(32),24000),ok=await fetch(app.origin+'/api/workbench-traces/'+current+'/audio/'+own,{headers:{'x-vwa-token':app.token}});assert.equal(ok.status,200);assert.equal(ok.headers.get('content-type'),'audio/wav');assert.equal((await ok.arrayBuffer()).byteLength,76);
});
test('TTS diagnostics distinguish raw audio duration, generated quiet samples, gap and partial failure',async()=>{
 const logs=[],pcm=[];let calls=0;const broker=new TTSBroker({settings:()=>({ttsUrl:'http://fixture'}),send(){},diagnostics:(step,data,bytes)=>{logs.push({step,...data});if(bytes)pcm.push(bytes);},fetchImpl:async()=>{calls++;return new Response(new ReadableStream({start(controller){controller.enqueue(Buffer.alloc(48000));setTimeout(()=>{controller.enqueue(Buffer.alloc(48000));controller.close();},15);}}),{headers:{'x-audio-sample-rate':'24000'}});}});
 await broker.speak({id:'voice',kind:'result',text:'测试完整音频。'});assert.equal(calls,1);assert.equal(Buffer.concat(pcm).length,96000);assert.ok(logs.some(r=>r.step==='tts.request'&&r.text==='测试完整音频。'));assert.ok(logs.some(r=>r.step==='tts.end'&&r.audioMs===2000&&r.longestQuietMs===2000));assert.ok(logs.filter(r=>r.step==='tts.chunk').at(-1).gapMs>0);broker.close();
 const failed=[];const bad=new TTSBroker({settings:()=>({}),send(){},diagnostics:(step,data)=>failed.push({step,...data}),fetchImpl:async()=>new Response(new ReadableStream({start(c){c.enqueue(Buffer.alloc(32));setTimeout(()=>c.error(Error('fixture dropped stream')),5);}}))});await bad.speak({id:'bad',kind:'result',text:'故障音频。'});assert.ok(failed.some(r=>r.step==='tts.chunk'));assert.ok(failed.some(r=>r.step==='tts.error'&&r.error.includes('dropped')));bad.close();
});
test('short speech replies are model organized and do not mechanically prefix the title',async()=>{
 const records=[],text=await taskSpeechText({taskTitle:'请帮我查看内存',kind:'result',text:'实际内存32GB'}, {next:async()=>({content:JSON.stringify({text:'看过了，你的电脑有32GB内存。'})})},{record:record=>records.push(record)});
 assert.equal(text,'看过了，你的电脑有32GB内存。');assert.deepEqual(records.map(r=>r.stage),['input','output','accepted']);
});
