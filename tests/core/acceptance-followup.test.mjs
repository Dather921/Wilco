import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {approvalAnswer,bridgeApprovalVoice} from '../../src/approval-voice.mjs';
import {TaskSpeechQueue} from '../../src/task-speech.mjs';
import {PcmToneGuard} from '../../src/pcm-quality.mjs';
import {TTSBroker,speechRequests} from '../../src/tts-broker.mjs';
import {AudioPlayer} from '../../web/audio-player.js';
import {decodeEditorTools} from '../../src/editor-tools.mjs';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {createServer} from '../../src/server.mjs';
const require=createRequire(import.meta.url);
const wait=async f=>{const until=Date.now()+3000;while(!f()){if(Date.now()>until)throw Error('deadline');await new Promise(r=>setTimeout(r,5));}};
class Socket extends EventEmitter{readyState=1;sent=[];send(x){this.sent.push(JSON.parse(x));}close(){this.readyState=3;this.emit('close');}}

test('voice yes/no is explicit and never guesses approval from ambiguous dictation',()=>{
 for(const [s,want] of [['是的。',true],['否',false],['不可以',false],['不同意',false],['不是不可以',null],['是周六吗',null],['删除文件吧',null]])assert.equal(approvalAnswer(s),want);
});

test('ASR approval binds one pending question and duplicate finals cannot approve twice',()=>{
 const client=new Socket(),up=new Socket(),engine=new EventEmitter();let answers=[];
 const task={sessionId:'main',status:'waiting',pending:{id:'q1',kind:'approval'}};
 engine.get=()=>task;engine.answer=(...args)=>answers.push(args);
 const bridge=bridgeApprovalVoice(client,{engine,executionId:'e1',questionId:'q1',chatId:'main',settings:()=>({speechBackend:'standalone'}),createSocket:()=>up});
 up.emit('open');up.emit('message',JSON.stringify({type:'session.updated'}));
 client.emit('message',JSON.stringify({type:'audio',seq:0,audio:Buffer.alloc(320).toString('base64')}));
 assert.equal(up.sent.at(-1).type,'input_audio_buffer.append');
 up.emit('message',JSON.stringify({type:'conversation.item.input_audio_transcription.completed',transcript:'不是不可以'}));assert.equal(answers.length,0);
 up.emit('message',JSON.stringify({type:'conversation.item.input_audio_transcription.completed',transcript:'否'}));
 up.emit('message',JSON.stringify({type:'conversation.item.input_audio_transcription.completed',transcript:'是'}));
 assert.equal(answers.length,1);assert.deepEqual(answers[0],['e1','q1','否',false]);assert.equal(engine.listenerCount('tasks'),0);bridge.close();
});

test('resolved or cross-chat questions close voice ASR without invoking an approval',()=>{
 for(const mode of ['stale','other-chat']){
  const client=new Socket(),up=new Socket(),engine=new EventEmitter();let answers=0;
  const task={sessionId:mode==='other-chat'?'other':'main',status:'waiting',pending:{id:'q',kind:'approval'}};
  engine.get=()=>task;engine.answer=()=>answers++;
  const bridge=bridgeApprovalVoice(client,{engine,executionId:'e',questionId:'q',chatId:'main',settings:()=>({speechBackend:'standalone'}),createSocket:()=>up});
  if(mode==='stale'){task.pending=null;engine.emit('tasks');}
  up.emit('message',JSON.stringify({type:'conversation.item.input_audio_transcription.completed',transcript:'是'}));
  assert.equal(answers,0);assert.equal(client.readyState,3);bridge.close();
 }
});

test('resolved approval audio is removed after interruption while result feedback survives',async()=>{
 let valid=true;const events=[],states=[];
 const q=new TaskSpeechQueue({settings:()=>({ttsUrl:'http://fixture'}),isCurrent:f=>f.kind!=='question'||valid,send:e=>events.push(e),record:(_f,s)=>states.push(s),fetchImpl:async()=>new Response(Buffer.alloc(2400))});
 try{
  q.enqueue({id:'ask',questionId:'q1',kind:'question',text:'是否批准？'});await wait(()=>events.some(e=>e.type==='editor_audio_end'));
  q.setPaused(true);await wait(()=>!q.processing);valid=false;q.invalidate();q.enqueue({id:'result',kind:'result',text:'已完成。'});q.setPaused(false);
  await wait(()=>events.some(e=>e.responseId==='result:play:1'&&e.type==='editor_audio_end'));
  assert.equal(events.filter(e=>e.type==='editor_audio_start'&&e.responseId.startsWith('ask')).length,1);
  q.acknowledge('result:play:1','complete');await wait(()=>!q.processing);assert.ok(states.includes('stale'));
 }finally{q.close();}
});

test('interrupted synthesized result resumes cached samples without another inference',async()=>{
 let calls=0;const events=[];
 const pcm=Buffer.alloc(2400);for(let i=0;i<1200;i++)pcm.writeInt16LE(i%100,i*2);
 const q=new TaskSpeechQueue({settings:()=>({}),send:e=>events.push(e),fetchImpl:async()=>{calls++;return new Response(pcm);}});
 try{q.enqueue({id:'result',kind:'result',text:'已完成。'});await wait(()=>events.some(e=>e.type==='editor_audio_end'));
  q.acknowledge('result:play:1','progress',400);q.setPaused(true);await wait(()=>!q.processing);q.setPaused(false);
  await wait(()=>events.some(e=>e.responseId==='result:play:2'&&e.type==='editor_audio_end'));
  const replay=events.find(e=>e.type==='editor_audio'&&e.responseId==='result:play:2');assert.deepEqual(Buffer.from(replay.audio,'base64'),pcm.subarray(800));assert.equal(calls,1);
  q.acknowledge('result:play:2','complete');await wait(()=>!q.processing);
 }finally{q.close();}
});

test('strong sustained high tone is rejected, normal voice-range and broadband audio are accepted',()=>{
 const tone=hz=>{const b=Buffer.alloc(24000);for(let i=0;i<12000;i++)b.writeInt16LE(Math.round(Math.sin(i*2*Math.PI*hz/24000)*6000),i*2);return b;};
 assert.throws(()=>new PcmToneGuard(24000).inspect(tone(3000)),/高频/);
 assert.doesNotThrow(()=>new PcmToneGuard(24000).inspect(tone(180)));
 const b=Buffer.alloc(24000);let seed=17;for(let i=0;i<12000;i++){seed=(seed*16807)%2147483647;b.writeInt16LE((seed%12000)-6000,i*2);}assert.doesNotThrow(()=>new PcmToneGuard(24000).inspect(b));
});

test('TTS rejects encoded audio and holds suspicious initial PCM before playback',async()=>{
 for(const [type,pcm]of [['audio/wav',Buffer.alloc(400)],['audio/pcm',(()=>{const b=Buffer.alloc(24000);for(let i=0;i<12000;i++)b.writeInt16LE(Math.round(Math.sin(i*Math.PI/4)*6000),i*2);return b;})()]]){
  const events=[],tts=new TTSBroker({settings:()=>({}),send:e=>events.push(e),fetchImpl:async()=>new Response(pcm,{headers:{'Content-Type':type}})});
  await tts.speak({id:'bad',kind:'result',text:'测试。'});assert.ok(events.some(e=>e.type==='editor_audio_cancel'));assert.ok(!events.some(e=>e.type==='editor_audio'));tts.close();
 }
 assert.equal(speechRequests('一句话。第二句补充。').length,1);
});

function context(){const created=[];return {currentTime:0,state:'running',destination:{},created,createBuffer:(_c,n,rate)=>({duration:n/rate,getChannelData:()=>new Float32Array(n)}),createBufferSource:()=>{const s={connect(){},start(){},stop(){}};created.push(s);return s;}};}
const frame=(seq,samples=2400)=>({responseId:'r',sequence:seq,rate:24000,audio:Buffer.alloc(samples*2).toString('base64')});
test('correct prose can rebind a candidate to its original task without a redundant rewrite',()=>{
 const text='保留原有测试，负数抛出RangeError。';
 const response={tool_calls:[{id:'c',type:'function',function:{name:'remember_task',arguments:JSON.stringify({route:'enqueue_existing',candidateId:'candidate',taskId:'task',agentId:'agent',text,requirements:'模型另一个表述',constraints:['保留原有测试']})}}]};
 const input={taskCandidates:[{id:'candidate',constraints:[]}],blocks:[{id:'block',taskCandidateId:'candidate',text}],agents:[{id:'agent',taskId:'task'}]};
 assert.equal(decodeEditorTools(response,input).intent.requirements,text);
 response.tool_calls[0].function.arguments=JSON.stringify({...JSON.parse(response.tool_calls[0].function.arguments),text:'改变用户要求'});
 assert.throws(()=>decodeEditorTools(response,input),/同时修改/);
});
test('player buffers fragmented onset, drains short finals, rejects gaps and changed sample rate',()=>{
 const ctx=context(),metrics=[],p=new AudioPlayer(ctx,e=>metrics.push(e));
 try{p.receive(frame(1));p.receive(frame(2));assert.equal(ctx.created.length,0);p.receive(frame(3));assert.equal(ctx.created.length,1);assert.equal(p.get('r').scheduled,7200);p.finish('r');ctx.created[0].onended();assert.ok(metrics.some(e=>e.stage==='complete'));assert.ok(metrics.some(e=>e.stage==='progress'&&e.endedSamples===7200));}finally{p.dispose();}
 for(const mode of ['gap','rate']){const c=context(),events=[],q=new AudioPlayer(c,e=>events.push(e));try{q.receive(frame(1));q.receive(mode==='gap'?frame(3):{...frame(2),rate:48000});assert.ok(q.get('r').cancelled);assert.ok(events.some(e=>e.stage==='error'));}finally{q.dispose();}}
 const c=context(),q=new AudioPlayer(c);try{q.receive(frame(1,12));q.finish('r');assert.equal(c.created.length,1);}finally{q.dispose();}
});

test('Codex opening uses canonical exact-thread deep link and propagates installation failure',async()=>{
 const {openAgentThread}=require('../../desktop/open-agent.cjs');let url;
 const id='01a23797-bda8-7193-80a8-e779b1c35e66';
 assert.equal((await openAgentThread({backend:'codex',threadId:id},{openExternal:async value=>{url=value;}},{findDesktop:async()=>null})).requested,true);assert.equal(url,'codex://threads/'+id);
 await assert.rejects(openAgentThread({backend:'pi',threadId:id},{}),/没有/);
 await assert.rejects(openAgentThread({backend:'codex',threadId:'new'},{}),/无效/);
 await assert.rejects(openAgentThread({backend:'codex',threadId:id},{openExternal:async()=>{throw Error();}},{findDesktop:async()=>null}),/原任务仍会继续/);
});

test('only an explicitly requested Codex task opens its own thread, once across adapter notifications',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-open-agent-')),opened=[];
 const id='01a23797-bda8-7193-80a8-e779b1c35e66';
 const app=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:dir,settings:()=>({workspace:dir,confirmTasks:false,pi:{agentBackend:'codex'}}),
  codexExecutor:{async run(a){a.event('adapter_state',{threadId:id,mode:'native'});a.event('adapter_state',{threadId:id,turnId:'turn'});return {result:'受控结果'};},async close(){}},
  openAgentThread:async request=>{opened.push(request);return {requested:true};}});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const one=await app.dispatcher.dispatch({route:'spawn_new_task',agentBackend:'codex',requirements:'仅受控任务，不打开界面。'},{confirmed:true});
 await wait(()=>app.dispatcher.state.items.find(i=>i.id===one.workItemId)?.status==='completed');assert.equal(opened.length,0);
 const two=await app.dispatcher.dispatch({route:'spawn_new_task',agentBackend:'codex',openAgent:true,requirements:'受控任务，同时打开Codex。'},{confirmed:true});
 await wait(()=>app.dispatcher.state.items.find(i=>i.id===two.workItemId)?.status==='completed');await wait(()=>opened.length===1);assert.deepEqual(opened,[{threadId:id,backend:'codex'}]);
 assert.equal(app.dispatcher.state.items.find(i=>i.id===two.workItemId).openedThreadId,id);
});


test('Codex launch follows the registered package manifest instead of an obsolete Codex.exe shell',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-desktop-manifest-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));await fs.mkdir(path.join(directory,'app'));
 await fs.writeFile(path.join(directory,'app','ChatGPT.exe'),'current');await fs.writeFile(path.join(directory,'app','Codex.exe'),'obsolete');
 await fs.writeFile(path.join(directory,'AppxManifest.xml'),'<Package><Application Executable="app/ChatGPT.exe" Id="App" /></Package>');
 const {desktopExecutable,openAgentThread}=require('../../desktop/open-agent.cjs');const executable=await desktopExecutable(directory);assert.equal(executable,path.join(directory,'app','ChatGPT.exe'));
 const {EventEmitter}=await import('node:events');let actual;
 await openAgentThread({backend:'codex',threadId:'01a23797-bda8-7193-80a8-e779b1c35e66'},{},{findDesktop:async()=>executable,spawnProcess:(file,args)=>{actual={file,args};const child=new EventEmitter();child.unref=()=>{};queueMicrotask(()=>child.emit('spawn'));return child;}});assert.equal(actual.file,executable);assert.match(actual.args[0],/^codex:\/\/threads\//);
 await fs.writeFile(path.join(directory,'AppxManifest.xml'),'<Application Id="App" Executable="../outside.exe"/>');assert.equal(await desktopExecutable(directory),null);
});


test('local Codex app launch uses the registered executable without any thread or work arguments',async()=>{
 const {openCodexApp}=require('../../desktop/open-agent.cjs'),{EventEmitter}=await import('node:events');let received;
 const result=await openCodexApp({},{findDesktop:async()=>'/registered/ChatGPT.exe',spawnProcess:(file,args)=>{received={file,args};const child=new EventEmitter();child.unref=()=>{};queueMicrotask(()=>child.emit('spawn'));return child;}});
 assert.deepEqual(received,{file:'/registered/ChatGPT.exe',args:[]});assert.equal(result.requested,true);assert.equal(result.application,'codex');assert.equal(result.threadId,undefined);
 await assert.rejects(openCodexApp({openExternal:async()=>{throw Error();}},{findDesktop:async()=>null}),/没有创建工作任务/);
});
