import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {WebSocket,WebSocketServer} from 'ws';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {bridgeSpeech} from '../../src/speech.mjs';import {Conversation} from '../../src/conversation.mjs';import {AudioPlayer} from '../../web/audio-player.js';
import {notificationFor,notificationValid,feedbackOutput,safeSpokenFeedback} from '../../src/feedback.mjs';
const wait=async fn=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,5));}throw new Error('Timed out');};
async function bridge(t,options={}){
 const wss=new WebSocketServer({port:0,host:'127.0.0.1'});await once(wss,'listening');let peer;const sent=[],received=[],trace=[];
 wss.on('connection',ws=>{peer=ws;ws.on('message',raw=>sent.push(JSON.parse(raw)));});
 const client=new EventEmitter();client.readyState=1;client.send=raw=>received.push(JSON.parse(raw));
 const engine=new EventEmitter(),tasks=new Map((options.initialTasks||[]).map(t=>[t.id,t]));let changes=0;
 engine.get=id=>{if(!tasks.has(id))throw new Error('missing');return tasks.get(id);};engine.list=()=>[...tasks.values()];
 engine.create=async p=>{p.requestGuard?.();const task={id:'task-'+tasks.size,version:1,status:'running',goal:p.goal,title:p.goal,feedbackOrigin:p.feedbackOrigin};tasks.set(task.id,task);return task;};
 engine.control=(id,action,text)=>{changes++;const task=engine.get(id);task.version++;task.goal=text;return task;};engine.answer=()=>{};
 bridgeSpeech(client,{engine,conversation:options.conversation,settings:()=>({speechUrl:`ws://127.0.0.1:${wss.address().port}`,...options}),trace:{write:(kind,data)=>trace.push({kind,data})}});
 t.after(async()=>{client.emit('close');for(const c of wss.clients)c.terminate();await new Promise(r=>wss.close(r));});
 client.emit('message',JSON.stringify({type:'start',preference:'always',microphone:options.microphone}));await wait(()=>sent.length);peer.send(JSON.stringify({type:'session.updated'}));await wait(()=>received.some(e=>e.type==='connected'));
 return {engine,tasks,sent,received,trace,client,disconnect:(code,reason)=>peer.close(code,reason),changes:()=>changes,emit:e=>peer.send(JSON.stringify(e)),call:(id,name,args,response_id)=>peer.send(JSON.stringify({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args),response_id}))};
}

test('upstream close records transport evidence and tells the client the response was interrupted',async t=>{
 const f=await bridge(t);f.emit({type:'response.created',response:{id:'interrupted'}});f.disconnect(1011,'upstream unavailable');
 await wait(()=>f.received.some(e=>e.type==='disconnected'));const event=f.received.find(e=>e.type==='disconnected');assert.equal(event.code,1011);assert.equal(event.reason,'upstream unavailable');assert.ok(f.trace.some(e=>e.kind==='upstream.close'&&e.data.code===1011));assert.ok(f.trace.some(e=>e.kind==='session.end'));
});

test('user text escapes a feedback cancellation with no acknowledgement and late done cannot release the new reply',async t=>{
 const f=await bridge(t,{notificationTimeoutMs:60000,microphone:false});f.tasks.set('fresh',{id:'fresh',version:1,status:'review',result:'已完成'});f.engine.emit('event',{kind:'result',taskId:'fresh'});
 await wait(()=>f.sent.some(e=>e.type==='response.create'&&e.response.conversation==='none'));
 f.emit({type:'response.created',response:{id:'stuck-feedback'}});await new Promise(r=>setTimeout(r,10));
 f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000001',text:'讨论新的需求',output:'text'}));
 await new Promise(r=>setTimeout(r,3200));await wait(()=>f.sent.some(e=>e.type==='response.create'&&e.response.conversation!=='none'));assert.equal(f.sent.filter(e=>e.type==='response.create'&&e.response.conversation!=='none').length,1);
 assert.ok(f.trace.some(e=>e.kind==='notification.user_priority_release'));assert.equal(f.received.some(e=>e.type==='error'),false);
 f.emit({type:'response.created',response:{id:'new-user-reply'}});f.emit({type:'response.done',response:{id:'stuck-feedback',status:'cancelled'}});await new Promise(r=>setTimeout(r,10));
 f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000002',text:'另一个输入',output:'text'}));await wait(()=>f.received.some(e=>e.type==='text_error'));assert.match(f.received.find(e=>e.type==='text_error').message,/上一轮/);
});
test('TF09 connecting migrated terminal history is silent while fresh results and pending questions remain visible',async t=>{
 const initialTasks=Array.from({length:7},(_,i)=>({id:'old-'+i,version:1,status:i===0?'failed':'review',result:'旧结果'}));
 const f=await bridge(t,{initialTasks,notificationTimeoutMs:30});await new Promise(r=>setTimeout(r,70));assert.equal(f.sent.filter(e=>e.type==='response.create').length,0);assert.equal(f.received.filter(e=>e.type==='transcript').length,0);
 f.tasks.set('new',{id:'new',version:1,status:'review',result:'新结果'});f.engine.emit('event',{kind:'result',taskId:'new'});await wait(()=>f.received.some(e=>e.taskId==='new'&&e.type==='transcript'));
 const q=await bridge(t,{initialTasks:[{id:'pending',version:1,status:'waiting',pending:{id:'q1',question:'需要哪个文件？'}}],notificationTimeoutMs:30});await wait(()=>q.received.some(e=>e.noticeKind==='question'));
});

test('TF09 notification timeout does not disconnect an unrelated foreground response',async t=>{
 const f=await bridge(t,{notificationTimeoutMs:25});f.emit({type:'response.created',response:{id:'foreground'}});await new Promise(r=>setTimeout(r,10));f.tasks.set('done',{id:'done',version:1,status:'review',result:'已完成'});f.engine.emit('event',{kind:'result',taskId:'done'});await wait(()=>f.received.some(e=>e.noticeKind==='result'));await new Promise(r=>setTimeout(r,3100));assert.ok(!f.received.some(e=>e.type==='error'));assert.ok(!f.sent.some(e=>e.type==='response.cancel'));
});

test('A02 same-source create then revise is rejected; fresh user revision works',async t=>{
 const f=await bridge(t);f.emit({type:'response.created',response:{id:'user-turn'}});f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'u1',transcript:'创建一个文件'});
 f.call('c1','task_create',{goal:'创建文件'});await wait(()=>f.tasks.size===1);
 f.call('c2','task_control',{task_id:'task-0',action:'revise',text:'模型自行补充'});await wait(()=>f.sent.some(e=>e.item?.call_id==='c2'));
 assert.equal(f.changes(),0);assert.equal(f.tasks.get('task-0').version,1);assert.ok(f.trace.some(e=>e.data.reason==='source_already_consumed'));
 f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'u2',transcript:'文件叫乙.txt，请调整原任务'});
 f.call('c3','task_control',{task_id:'task-0',action:'revise',text:'文件叫乙.txt'});await wait(()=>f.changes()===1);assert.equal(f.tasks.get('task-0').version,2);
});
test('A03 A04 A06 answered pending notices expire; feedback tools cannot mutate',async t=>{
 const f=await bridge(t);f.emit({type:'response.created',response:{id:'user-response'}});await wait(()=>true);
 for(const id of ['a','b'])f.tasks.set(id,{id,version:1,status:'waiting',title:id,pending:{id:'q-'+id,question:'确认操作',kind:'approval'},feedbackOrigin:{output:'audio'}});
 await new Promise(r=>setTimeout(r,15));
 f.engine.emit('event',{kind:'question',taskId:'a'});f.engine.emit('event',{kind:'question',taskId:'b'});
 f.tasks.get('a').pending=null;f.tasks.get('a').status='running';f.engine.emit('event',{kind:'answer',taskId:'a'});
 f.emit({type:'response.done',response:{id:'user-response',status:'completed'}});await wait(()=>f.sent.some(e=>e.type==='response.create'));
 const request=f.sent.find(e=>e.type==='response.create');assert.deepEqual(request.response.tools,[]);assert.equal(request.response.conversation,'none');
 f.emit({type:'response.created',response:{id:'feedback-b'}});f.call('invalid','task_create',{goal:'do not execute'},'feedback-b');await new Promise(r=>setTimeout(r,20));assert.equal(f.tasks.size,2);assert.ok(f.trace.some(e=>e.data.reason==='feedback_is_read_only'));
 f.tasks.get('b').pending=null;f.tasks.get('b').status='running';f.engine.emit('event',{kind:'answer',taskId:'b'});
 f.emit({type:'response.output_audio.delta',response_id:'feedback-b',delta:'AAAA'});f.emit({type:'response.done',response:{id:'feedback-b',status:'completed'}});await new Promise(r=>setTimeout(r,20));
 assert.ok(f.received.some(e=>e.type==='interrupt'&&e.responseId==='feedback-b'));assert.equal(f.received.filter(e=>e.type==='audio').length,0);
});
test('A07 exact short readback only; long model output is never released',async t=>{
 const f=await bridge(t);const task={id:'a',version:1,status:'review',result:'完整结果表格'.repeat(100),feedbackOrigin:{output:'audio'}};f.tasks.set('a',task);f.engine.emit('event',{kind:'result',taskId:'a'});await wait(()=>f.sent.some(e=>e.type==='response.create'));
 assert.equal(f.tasks.get('a').result,task.result);assert.equal(f.received.filter(e=>e.type==='transcript').length,0);f.emit({type:'response.created',response:{id:'decision'}});f.emit({type:'response.output_text.done',response_id:'decision',text:JSON.stringify({decision:'notify',reasonCode:'result',evidenceIds:['notice-a-1-result-'],message:'结果已返回，可以在对话中查看完整结果。'})});f.emit({type:'response.done',response:{id:'decision',status:'completed'}});await wait(()=>f.sent.filter(e=>e.type==='response.create').length===2);f.emit({type:'response.created',response:{id:'long'}});
 f.emit({type:'response.output_audio_transcript.done',response_id:'long',item_id:'i',event_id:'e',transcript:'额外文字'.repeat(60)});f.emit({type:'response.output_audio.delta',response_id:'long',delta:'AAAA'});f.emit({type:'response.done',response:{id:'long',status:'completed'}});await new Promise(r=>setTimeout(r,25));assert.equal(f.received.filter(e=>e.type==='audio').length,0);assert.ok(f.trace.some(e=>e.data.reason==='unverified_readback'));
});
test('A08 task output retains source policy while explicit override wins',()=>{
 assert.equal(feedbackOutput('auto','audio'),'audio');assert.equal(feedbackOutput('never','audio'),'text');assert.equal(feedbackOutput('always','text'),'audio');
 const task={id:'a',version:1,status:'waiting',pending:{id:'q'}};const notice=notificationFor(task,'question',{output:'audio'});assert.ok(notificationValid(notice,task));assert.ok(!notificationValid(notice,{...task,version:2}));assert.ok(!notificationValid(notice,{...task,pending:null}));assert.ok(safeSpokenFeedback(notice.speech,notice.speech));
});
function context(){const c={state:'running',currentTime:0,destination:{},created:[],createBuffer:(_n,len,rate)=>({duration:len/rate,getChannelData:()=>new Float32Array(len)}),createBufferSource(){const s={connect(){},start(at){this.at=at;},stop(){this.stopped=true;}};c.created.push(s);return s;}};return c;}
test('A09 A10 A11 player separates generation completion, cancellation, gaps and suspension',()=>{
 const c=context(),events=[],p=new AudioPlayer(c,e=>events.push(e));const frame=(id,sequence)=>({responseId:id,sequence,rate:16000,audio:Buffer.alloc(3200).toString('base64')});
 p.receive(frame('a',1));p.finish('a');assert.ok(events.some(e=>e.stage==='generation_done'));assert.ok(!events.some(e=>e.stage==='complete'));
 p.receive(frame('b',1));p.receive(frame('b',2));assert.equal(c.created.length,1,'short onset stays buffered');p.receive(frame('b',3));p.cancel('a','stale');assert.ok(c.created[0].stopped);assert.ok(!c.created[1].stopped);
 p.receive(frame('a',2));assert.equal(c.created.length,2);p.receive(frame('b',5));assert.ok(events.some(e=>e.stage==='error'&&e.reason==='non_contiguous_sequence'&&e.responseId==='b'));assert.ok(c.created[1].stopped);
 c.state='suspended';c.onstatechange();assert.equal(events.at(-1).reason,'suspended');p.mute(true);assert.equal(events.at(-1).reason,'muted');assert.ok(events.every(e=>!('audio' in e)));p.dispose();
});
test('SP08 prolonged quiet PCM is diagnosed without discarding content or affecting another reply',()=>{
 const c=context(),events=[],p=new AudioPlayer(c,e=>events.push(e));for(let i=1;i<=4;i++)p.receive({responseId:'quiet',sequence:i,rate:16000,audio:Buffer.alloc(32000).toString('base64')});assert.equal(events.filter(e=>e.stage==='quality_warning').length,1);assert.equal(p.get('quiet').scheduled,64000);
 const pcm=Buffer.alloc(32000);for(let i=0;i<pcm.length;i+=2)pcm.writeInt16LE(5000,i);p.receive({responseId:'normal',sequence:1,rate:16000,audio:pcm.toString('base64')});assert.ok(!events.some(e=>e.stage==='quality_warning'&&e.responseId==='normal'));p.dispose();
});

test('A01 legacy migration backs up and only restores complete trace evidence',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-migration-'));try{
  const file=path.join(dir,'conversation.json');const legacy={messages:[{id:'i',role:'assistant',text:'尾段'},{id:'unknown',role:'assistant',text:'保留'}],links:{},receipts:{}};fs.writeFileSync(file,JSON.stringify(legacy));fs.mkdirSync(path.join(dir,'voice-traces'));
  fs.writeFileSync(path.join(dir,'voice-traces','fixture.jsonl'),[{type:'response.output_audio_transcript.done',response_id:'r',item_id:'i',event_id:'1',transcript:'首段'},{type:'response.output_audio_transcript.done',response_id:'r',item_id:'i',event_id:'2',transcript:'尾段'},{type:'response.done',response:{id:'r',status:'completed'}}].map(data=>JSON.stringify({kind:'upstream.receive',data})).concat(JSON.stringify({kind:'session.start',data:{}})).join('\n'));
  const c=new Conversation(file);assert.equal(c.view()[0].text,'首段尾段');assert.equal(c.view()[1].incomplete,true);const backup=fs.readdirSync(dir).find(n=>n.endsWith('.bak'));assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,backup))),legacy);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('A08 later text response does not mute an earlier audio task, explicit never does',async t=>{
 const f=await bridge(t);f.tasks.set('audio-task',{id:'audio-task',version:1,status:'running',feedbackOrigin:{sourceId:'voice-source',output:'audio'}});
 f.client.emit('message',JSON.stringify({type:'set_output',output:'text',preference:'auto'}));f.client.emit('message',JSON.stringify({type:'pause_input'}));
 f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000000',text:'另一个文字问题',output:'text'}));await wait(()=>f.sent.some(e=>e.type==='response.create'));
 assert.deepEqual(f.sent.find(e=>e.type==='response.create').response.output_modalities,['text']);f.emit({type:'response.created',response:{id:'typed'}});await new Promise(r=>setTimeout(r,10));
 Object.assign(f.tasks.get('audio-task'),{status:'review',result:'result'});f.engine.emit('event',{kind:'result',taskId:'audio-task'});f.emit({type:'response.done',response:{id:'typed',status:'completed'}});
 await wait(()=>f.sent.filter(e=>e.type==='response.create').length===2);assert.deepEqual(f.sent.filter(e=>e.type==='response.create').at(-1).response.output_modalities,['text']);f.emit({type:'response.created',response:{id:'decide-audio'}});f.emit({type:'response.output_text.done',response_id:'decide-audio',text:JSON.stringify({decision:'notify',reasonCode:'result',evidenceIds:['notice-audio-task-1-result-'],message:'结果已返回。'})});f.emit({type:'response.done',response:{id:'decide-audio',status:'completed'}});await wait(()=>f.sent.filter(e=>e.type==='response.create').length===3);assert.deepEqual(f.sent.filter(e=>e.type==='response.create').at(-1).response.output_modalities,['audio']);
 f.emit({type:'response.created',response:{id:'audio-feedback'}});await new Promise(r=>setTimeout(r,10));f.client.emit('message',JSON.stringify({type:'set_output',output:'text',preference:'never'}));
 f.emit({type:'response.output_audio.delta',response_id:'audio-feedback',delta:'AAAA'});await new Promise(r=>setTimeout(r,20));assert.equal(f.received.filter(e=>e.type==='audio').length,0);
});

test('W6 tool event storm does not invoke Quick or create chat bubbles',async t=>{const f=await bridge(t);f.tasks.set('long',{id:'long',version:1,status:'running'});const start=f.sent.filter(e=>e.type==='response.create').length;for(let i=0;i<3000;i++)f.engine.emit('event',{kind:'tool_end',taskId:'long',result:{step:i}});await new Promise(r=>setTimeout(r,20));assert.equal(f.sent.filter(e=>e.type==='response.create').length,start);assert.equal(f.received.filter(e=>e.type==='transcript').length,0);});
test('W7 notification evaluation timeout provides essential text without a model answer',async t=>{const f=await bridge(t,{notificationTimeoutMs:30});f.tasks.set('done',{id:'done',version:1,status:'review',result:'测试工作完成。'});f.engine.emit('event',{kind:'result',taskId:'done'});await wait(()=>f.received.some(e=>e.type==='transcript'&&e.noticeKind==='result'));assert.ok(f.received.find(e=>e.noticeKind==='result').text.includes('完成'));});

test('W7 async task acceptance after response.done still releases the foreground turn',async t=>{
 const f=await bridge(t);let resolve;const original=f.engine.create;f.engine.create=async p=>{await new Promise(r=>resolve=r);return original(p);};
 f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'late-user',transcript:'创建测试任务'});f.emit({type:'response.created',response:{id:'late-response'}});f.call('late-call','task_create',{goal:'test'},'late-response');await wait(()=>resolve);f.emit({type:'response.done',response:{id:'late-response',status:'completed'}});await new Promise(r=>setTimeout(r,15));resolve();await wait(()=>f.tasks.size===1);await wait(()=>f.received.some(e=>e.type==='turn_state'&&e.busy===false));
});

test('W7 user text takes priority over a slow notification decision',async t=>{const f=await bridge(t);f.client.emit('message',JSON.stringify({type:'pause_input'}));f.tasks.set('background',{id:'background',version:1,status:'running'});f.engine.emit('event',{kind:'accepted',taskId:'background'});await wait(()=>f.sent.some(e=>e.type==='response.create'));f.emit({type:'response.created',response:{id:'slow-notice'}});await new Promise(r=>setTimeout(r,10));f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000099',text:'我有新的问题',output:'text'}));await wait(()=>f.received.some(e=>e.type==='text_accepted'));f.emit({type:'response.done',response:{id:'slow-notice',status:'cancelled'}});await wait(()=>f.sent.filter(e=>e.type==='response.create').length===2);assert.ok(!f.sent.filter(e=>e.type==='response.create').at(-1).response.conversation);});

test('W6 W7 defer merges a progress candidate without chat or TTS and rechecks later',async t=>{const f=await bridge(t,{notificationIntervalMs:30,notificationTimeoutMs:1000});f.tasks.set('progress',{id:'progress',version:1,status:'running'});f.engine.emit('event',{kind:'accepted',taskId:'progress'});await wait(()=>f.sent.some(e=>e.type==='response.create'));f.emit({type:'response.created',response:{id:'defer-one'}});f.emit({type:'response.output_text.done',response_id:'defer-one',text:JSON.stringify({decision:'defer',reasonCode:'no_change',evidenceIds:['notice-progress-1-accepted-']})});f.emit({type:'response.done',response:{id:'defer-one',status:'completed'}});await wait(()=>f.sent.filter(e=>e.type==='response.create').length===2);assert.ok(f.sent.filter(e=>e.type==='response.create').every(e=>e.response.output_modalities[0]==='text'));f.emit({type:'response.created',response:{id:'defer-two'}});f.emit({type:'response.output_text.done',response_id:'defer-two',text:JSON.stringify({decision:'suppress',reasonCode:'still_no_change',evidenceIds:['notice-progress-1-accepted-']})});f.emit({type:'response.done',response:{id:'defer-two',status:'completed'}});await new Promise(r=>setTimeout(r,30));assert.equal(f.received.filter(e=>e.type==='transcript'||e.type==='audio').length,0);});

test('W6 long-running progress is sampled once per interval before Quick evaluation',async t=>{const f=await bridge(t);f.tasks.set('long-sampled',{id:'long-sampled',version:1,status:'running',createdAt:new Date(Date.now()-120000).toISOString(),steps:12});for(let i=0;i<1000;i++)f.engine.emit('event',{kind:'tool_end',taskId:'long-sampled',name:'read_file'});await wait(()=>f.sent.some(e=>e.type==='response.create'));assert.equal(f.sent.filter(e=>e.type==='response.create').length,1);assert.equal(f.received.filter(e=>e.type==='transcript').length,0);});

test('UC10 revision binds one task, upserts cumulative ASR, drains once, rejects late tools',async t=>{
 const f=await bridge(t,{initialTasks:[{id:'original',title:'蓝色文件',goal:'蓝色',status:'paused',version:1}]});
 f.client.emit('message',JSON.stringify({type:'pause_input'}));f.client.emit('message',JSON.stringify({type:'begin_revision'}));await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));
 f.client.emit('message',JSON.stringify({type:'resume_input'}));
 for(const transcript of ['改成红色','改成红色，并保留标题'])f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'rev-user',transcript});
 await new Promise(r=>setTimeout(r,30));assert.equal(f.changes(),0);f.call('rogue','task_create',{goal:'must not create'},'rogue-response');
 f.client.emit('message',JSON.stringify({type:'pause_input'}));await new Promise(r=>setTimeout(r,2800));await wait(()=>f.received.some(e=>e.state==='applied'||e.state==='error'));assert.equal(f.changes(),1,JSON.stringify(f.received.filter(e=>e.type==='revision_state')));assert.equal(f.tasks.size,1);assert.equal(f.tasks.get('original').goal,'改成红色，并保留标题');
 f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'rev-user',transcript:'迟到的旧转写'});f.call('late-revision','task_create',{goal:'late'},'old-response');await new Promise(r=>setTimeout(r,30));assert.equal(f.changes(),1);assert.equal(f.tasks.size,1);
});
test('UC10 ambiguous targets require selection, cancellation and version changes never revise',async t=>{
 const f=await bridge(t,{initialTasks:['a','b'].map(id=>({id,title:id,goal:id,status:'paused',version:1}))});f.client.emit('message',JSON.stringify({type:'pause_input'}));f.client.emit('message',JSON.stringify({type:'begin_revision'}));await wait(()=>f.received.some(e=>e.state==='choose'));assert.equal(f.changes(),0);
 f.client.emit('message',JSON.stringify({type:'select_revision',taskId:'b'}));await wait(()=>f.received.some(e=>e.state==='armed'));f.client.emit('message',JSON.stringify({type:'cancel_revision'}));await wait(()=>f.received.some(e=>e.state==='cancelled'));assert.equal(f.changes(),0);
 f.client.emit('message',JSON.stringify({type:'begin_revision',taskId:'b'}));await new Promise(r=>setTimeout(r,20));f.tasks.get('b').version++;f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000081',text:'改成九点'}));await wait(()=>f.received.some(e=>e.type==='text_error'));assert.equal(f.changes(),0);
});
test('UC10 typed revision is deterministic and same-id retry applies only once',async t=>{
 const f=await bridge(t,{initialTasks:[{id:'a',title:'原任务',status:'paused',version:1}]});f.client.emit('message',JSON.stringify({type:'pause_input'}));const msg={type:'text',id:'text-00000000-0000-4000-8000-000000000082',text:'修改任务，改成九点'};f.client.emit('message',JSON.stringify(msg));await wait(()=>f.received.some(e=>e.type==='text_accepted'));f.client.emit('message',JSON.stringify(msg));await new Promise(r=>setTimeout(r,25));assert.equal(f.changes(),1);assert.equal(f.tasks.get('a').goal,'改成九点');assert.equal(f.sent.filter(e=>e.type==='response.create').length,0);
});
test('TF11 cancelled feedback without response.done releases its turn and retains voice socket',async t=>{
 const f=await bridge(t,{notificationTimeoutMs:40});f.tasks.set('notice',{id:'notice',title:'done',version:1,status:'review',result:'完成'});f.engine.emit('event',{kind:'result',taskId:'notice'});await wait(()=>f.sent.some(e=>e.type==='response.create'));f.emit({type:'response.created',response:{id:'stuck-feedback'}});await new Promise(r=>setTimeout(r,3200));assert.ok(!f.received.some(e=>e.type==='error'));assert.ok(f.trace.some(e=>e.kind==='notification.timeout_release'));
 f.client.emit('message',JSON.stringify({type:'pause_input'}));f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000083',text:'新的普通问题'}));await wait(()=>f.received.some(e=>e.type==='text_accepted'));f.emit({type:'response.output_text.done',response_id:'stuck-feedback',text:'迟到内容'});await new Promise(r=>setTimeout(r,20));assert.ok(!f.received.some(e=>e.text==='迟到内容'));
});

test('UC10 completed revision still permits verified task-result feedback',async t=>{
 const f=await bridge(t,{initialTasks:[{id:'a',title:'原任务',status:'paused',version:1}]});f.client.emit('message',JSON.stringify({type:'pause_input'}));f.client.emit('message',JSON.stringify({type:'text',id:'text-00000000-0000-4000-8000-000000000084',text:'修改任务，改成红色'}));await wait(()=>f.changes()===1);Object.assign(f.tasks.get('a'),{status:'review',result:'已改成红色'});f.engine.emit('event',{kind:'result',taskId:'a'});await wait(()=>f.sent.some(e=>e.type==='response.create'));assert.equal(f.sent.find(e=>e.type==='response.create').response.conversation,'none');
});

test('completion timeout delivers substantive proxy conclusion without redispatching a task',async t=>{
 const f=await bridge(t,{notificationTimeoutMs:25,microphone:false});f.tasks.set('proxy',{id:'proxy',version:1,status:'review',result:'## 检查结果\n|服务|状态|\n|---|---|\n|代理|运行|\n---\n### 总结\n代理服务运行正常。系统代理已生效。'});f.engine.emit('event',{kind:'result',taskId:'proxy'});
 await wait(()=>f.received.some(e=>e.noticeKind==='result'&&e.type==='transcript'));const msg=f.received.find(e=>e.noticeKind==='result'&&e.type==='transcript');assert.match(msg.text,/^代理服务运行正常。/);assert.match(msg.text,/详情/);assert.equal(f.tasks.size,1);assert.equal(f.changes(),0);assert.ok(f.sent.filter(e=>e.type==='response.create').every(e=>e.response.conversation==='none'&&e.response.tools.length===0));
});
