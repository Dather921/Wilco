import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {WebSocket,WebSocketServer} from 'ws';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {bridgeSpeech} from '../../src/speech.mjs';import {Conversation} from '../../src/conversation.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));const wait=async fn=>{for(let i=0;i<200;i++){if(fn())return;await pause(5);}throw Error('composer deadline');};
async function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-composer-')),conversation=new Conversation(path.join(dir,'conversation.json')),wss=new WebSocketServer({port:0,host:'127.0.0.1'});await once(wss,'listening');let peer;const sent=[],received=[],tasks=new Map();
 wss.on('connection',ws=>{peer=ws;ws.on('message',raw=>sent.push(JSON.parse(raw)));});const client=new EventEmitter();client.readyState=1;client.send=raw=>received.push(JSON.parse(raw));const engine=new EventEmitter();engine.list=()=>[...tasks.values()];engine.get=id=>tasks.get(id);engine.control=(id,action,text)=>{const task=tasks.get(id);if(!task)throw Error('missing task');task.version++;task.status=action==='pause'?'paused':action==='cancel'?'cancelled':'queued';if(action==='revise')task.goal=text;return task;};engine.create=async p=>{p.requestGuard();const task={id:'test-task',version:1,goal:p.goal,status:'queued'};tasks.set(task.id,task);return task;};
 const config={confirmTasks:true,speechUrl:`ws://127.0.0.1:${wss.address().port}`};bridgeSpeech(client,{engine,conversation,settings:()=>config});
 t.after(async()=>{client.emit('close');for(const p of wss.clients)p.terminate();await new Promise(r=>wss.close(r));fs.rmSync(dir,{recursive:true,force:true});});
 const send=v=>client.emit('message',JSON.stringify(v)),emit=v=>peer.send(JSON.stringify(v));send({type:'start',microphone:true,output:'audio',composer:true});await wait(()=>peer);emit({type:'session.updated'});await wait(()=>received.some(e=>e.type==='connected'));
 let n=0;const utter=async text=>{const id='speech-'+(++n);emit({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text});await wait(()=>received.some(e=>e.id===id));};
 const propose=async(options=[{label:'方案A',goal:'第一种要求'},{label:'方案B',goal:'第二种要求'}])=>{const id='response-'+(++n);emit({type:'response.created',response:{id}});emit({type:'response.function_call_arguments.done',response_id:id,call_id:'call-'+n,name:'task_propose',arguments:JSON.stringify({goal:options[0].goal,options})});await wait(()=>received.some(e=>e.type==='task_proposal'&&e.proposal.goal===options[0].goal));emit({type:'response.done',response:{id,status:'completed'}});await pause(15);return received.findLast(e=>e.type==='task_proposal').proposal;};
 return {send,emit,sent,received,tasks,conversation,config,utter,propose,engine};
}
test('composer isolates voice questions and choices, keeps validated speech outside chat, and persists only the final selected task',async t=>{
 const f=await fixture(t);await f.utter('想处理一个任务');f.emit({type:'response.created',response:{id:'question'}});f.emit({type:'response.function_call_arguments.done',response_id:'question',call_id:'question-call',name:'composer_question',arguments:JSON.stringify({question:'你希望哪种方案？'})});f.emit({type:'response.done',response:{id:'question',status:'completed'}});await wait(()=>f.received.some(e=>e.text==='你希望哪种方案？'));
 assert.equal(f.conversation.view().length,0);assert.equal(f.received.find(e=>e.text==='你希望哪种方案？').channel,'composer');
 await f.utter('给我两种方案');const p=await f.propose();assert.equal(p.options[1].color,'蓝色');assert.equal(f.tasks.size,0);assert.ok(f.sent.filter(e=>e.type==='response.create').every(e=>e.response.tools.length===0&&e.response.conversation==='none'),'only isolated speech readbacks');
 await f.utter('确认选择');await wait(()=>f.received.some(e=>e.type==='composer_state'&&e.message));assert.equal(f.tasks.size,0);assert.equal(f.conversation.view().length,0);
 await f.utter('蓝色');await wait(()=>f.tasks.size===1);assert.equal(f.tasks.get('test-task').goal,'第二种要求');assert.equal(f.conversation.view().length,1);assert.equal(f.conversation.view()[0].text,'第二种要求');assert.equal(f.conversation.view()[0].taskId,'test-task');assert.equal(f.received.findLast(e=>e.type==='input_state')?.draining,false,'finished capture must receive a non-draining projection');
 f.emit({type:'response.output_text.done',response_id:'late',text:'迟到的中间回答'});await pause(15);assert.equal(f.conversation.view().length,1);
});
test('replaced candidate IDs and cancelled choices cannot commit',async t=>{
 const f=await fixture(t);await f.utter('原始需求');const old=await f.propose();await f.utter('补充新要求');const current=await f.propose([{label:'新方案',goal:'更新后的要求'}]);
 f.send({type:'composer_select',proposalId:old.id,optionId:'option-1'});await wait(()=>f.received.some(e=>e.type==='composer_error'));assert.equal(f.tasks.size,0);
 f.send({type:'composer_select',proposalId:current.id,optionId:'option-1'});await wait(()=>f.tasks.size===1);assert.equal(f.tasks.get('test-task').goal,'更新后的要求');
});
test('cancelling the composer keeps intermediate content out of persisted chat',async t=>{
 const f=await fixture(t);await f.utter('不要保存中间需求');await f.propose();f.send({type:'composer_cancel'});await wait(()=>f.received.some(e=>e.state==='cancelled'));assert.equal(f.tasks.size,0);assert.equal(f.conversation.view().length,0);
});

test('spoken cancel before a candidate closes without creating or storing a task',async t=>{const f=await fixture(t);await f.utter('想做一件事');await f.utter('取消');await wait(()=>f.received.some(e=>e.type==='composer_state'&&e.state==='cancelled'));assert.equal(f.tasks.size,0);assert.equal(f.conversation.view().length,0);});

test('composer clarification records do not reappear as pending chat state after reload',async t=>{const f=await fixture(t);await f.utter('需要确认的需求');f.send({type:'request_correction',source_id:'speech-1'});await wait(()=>f.received.some(e=>e.type==='clarification'));assert.equal(f.received.find(e=>e.type==='clarification').channel,'composer');assert.equal(f.conversation.state.clarification,undefined);assert.equal(f.conversation.view().length,0);});

test('late ASR and response after cancelling an empty composer never leak into chat',async t=>{const f=await fixture(t);f.send({type:'composer_cancel'});await wait(()=>f.received.some(e=>e.state==='cancelled'));f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'late',transcript:'迟到输入'});f.emit({type:'response.output_text.done',response_id:'late-reply',text:'迟到回答'});await pause(30);assert.equal(f.conversation.view().length,0);assert.equal(f.tasks.size,0);});

test('unstructured completion and audio are never shown and repair is bounded to one request',async t=>{
 const f=await fixture(t);await f.utter('今天下午两点定闹钟');
 const bad=async id=>{f.emit({type:'response.created',response:{id}});f.emit({type:'response.output_text.done',response_id:id,text:'好的，已为您设定下午两点的闹钟。'});f.emit({type:'response.output_audio.delta',response_id:id,delta:Buffer.alloc(3200).toString('base64')});f.emit({type:'response.done',response:{id,status:'completed'}});await pause(30);};
 await bad('bad-one');await wait(()=>f.sent.some(e=>e.type==='response.create'));assert.equal(f.sent.find(e=>e.type==='response.create').response.tool_choice,'required');await bad('bad-two');assert.equal(f.sent.filter(e=>e.type==='response.create').length,1);assert.equal(f.received.some(e=>e.text?.includes('已为您设定')),false);assert.equal(f.received.some(e=>e.type==='audio'),false);assert.ok(f.received.some(e=>e.type==='composer_state'&&e.state==='error'));assert.equal(f.tasks.size,0);
});
test('composer sessions require the two structured tools and reject false completion disguised as a question',async t=>{
 const f=await fixture(t);const update=f.sent.find(e=>e.type==='session.update').session;assert.equal(update.tool_choice,'required');assert.deepEqual(update.tools.map(t=>t.name).sort(),['composer_question','task_propose','task_resume']);assert.deepEqual(update.output_modalities,['text']);await f.utter('下午两点');f.emit({type:'response.created',response:{id:'bad-question'}});f.emit({type:'response.function_call_arguments.done',response_id:'bad-question',call_id:'bad-q',name:'composer_question',arguments:JSON.stringify({question:'已为您设定下午两点的闹钟？'})});f.emit({type:'response.done',response:{id:'bad-question',status:'completed'}});await pause(30);assert.equal(f.received.some(e=>e.text?.includes('已为您设定')),false);assert.equal(f.tasks.size,0);
});


test('finish phrase confirms only a unique candidate, never stops an incomplete conversation',async t=>{
 const f=await fixture(t);await f.utter('今天下午两点定闹钟');const p=await f.propose([{label:'两点闹钟',goal:'今天下午两点响铃'}]);await f.utter('好就这样');await wait(()=>f.tasks.size===1);assert.equal(f.tasks.get('test-task').goal,'今天下午两点响铃');assert.ok(f.received.some(e=>e.type==='control_stop'&&e.reason==='composer_finished'));
 const empty=await fixture(t);empty.send({type:'composer_confirm'});await wait(()=>empty.sent.some(e=>e.type==='response.create'));assert.equal(empty.tasks.size,0);assert.equal(empty.received.some(e=>e.type==='control_stop'),false);
 const multi=await fixture(t);await multi.utter('两个选项');await multi.propose();multi.send({type:'composer_confirm'});await wait(()=>multi.received.some(e=>e.type==='composer_state'&&e.message?.includes('颜色')));assert.equal(multi.tasks.size,0);assert.equal(multi.received.some(e=>e.type==='control_stop'),false);
});
test('validated composer speech is audible without chat leakage and mismatched audio is discarded',async t=>{
 const f=await fixture(t);await f.utter('需要定闹钟');f.emit({type:'response.created',response:{id:'question'}});f.emit({type:'response.function_call_arguments.done',response_id:'question',call_id:'q',name:'composer_question',arguments:JSON.stringify({question:'需要几点响铃？'})});f.emit({type:'response.done',response:{id:'question',status:'completed'}});await wait(()=>f.sent.some(e=>e.type==='response.create'&&e.response.conversation==='none'));
 const speak=async(id,text)=>{f.emit({type:'response.created',response:{id}});f.emit({type:'response.output_audio_transcript.done',response_id:id,transcript:text});f.emit({type:'response.output_audio.delta',response_id:id,delta:Buffer.alloc(3200).toString('base64')});f.emit({type:'response.done',response:{id,status:'completed'}});await pause(30);};
 f.emit({type:'response.created',response:{id:'spoken-question'}});f.emit({type:'response.output_audio_transcript.done',response_id:'spoken-question',transcript:'需要几点响铃？'});f.emit({type:'response.output_audio.delta',response_id:'spoken-question',delta:Buffer.alloc(3200).toString('base64')});await wait(()=>f.received.some(e=>e.type==='audio'));assert.equal(f.received.some(e=>e.type==='response_done'&&e.responseId==='spoken-question'),false);f.emit({type:'response.done',response:{id:'spoken-question',status:'completed'}});await pause(20);assert.ok(f.received.some(e=>e.type==='audio'&&e.responseId==='spoken-question'));assert.equal(f.conversation.view().length,0);assert.equal(f.received.some(e=>e.type==='control_stop'),false);
 await f.utter('下午两点');await f.propose([{label:'两点',goal:'下午两点响铃'}]);await speak('wrong-readback','已经设置好了。');assert.equal(f.received.some(e=>e.type==='audio'&&e.responseId==='wrong-readback'),false);assert.equal(f.tasks.size,0);
});


test('cancelled pending composer readback cannot turn the next proposal into read-only feedback',async t=>{
 const f=await fixture(t);await f.utter('原任务');await f.propose([{label:'原候选',goal:'原始要求'}]);f.send({type:'composer_cancel'});await wait(()=>f.received.some(e=>e.state==='cancelled'));f.send({type:'composer_begin'});f.send({type:'composer_confirm'});await pause(20);await f.utter('新任务要求');const next=await f.propose([{label:'新候选',goal:'新的完整要求'}]);assert.equal(next.goal,'新的完整要求');assert.equal(f.tasks.size,0);
});

test('submitted composer accepts read-only receipt audio while task capture is closed',async t=>{
 const f=await fixture(t);await f.utter('建立任务');await f.propose([{label:'任务',goal:'明确任务'}]);await f.utter('呃确认选择');await wait(()=>f.tasks.size===1);await wait(()=>f.sent.some(e=>e.type==='response.create'&&e.response.instructions?.includes('任务已提交，开始执行')));
 f.emit({type:'response.created',response:{id:'receipt-audio'}});f.emit({type:'response.output_audio_transcript.done',response_id:'receipt-audio',transcript:'任务已提交，开始执行。'});f.emit({type:'response.output_audio.delta',response_id:'receipt-audio',delta:Buffer.alloc(3200).toString('base64')});await wait(()=>f.received.some(e=>e.type==='audio'&&e.responseId==='receipt-audio'));assert.ok(f.received.some(e=>e.type==='control_stop'));f.emit({type:'response.done',response:{id:'receipt-audio',status:'completed'}});
});

test('new composer exits armed revision and can answer a different request',async t=>{
 const f=await fixture(t);f.tasks.set('old',{id:'old',title:'旧闹钟',goal:'旧任务',status:'paused',version:2});f.send({type:'pause_input'});f.send({type:'begin_revision',taskId:'old'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));f.send({type:'composer_begin'});await wait(()=>f.sent.findLast(e=>e.type==='session.update')?.session.tool_choice==='required');await f.utter('帮我检查电脑内存');f.emit({type:'response.created',response:{id:'memory'}});f.emit({type:'response.function_call_arguments.done',response_id:'memory',call_id:'memory-q',name:'composer_question',arguments:JSON.stringify({question:'需要检查当前可用内存吗？'})});f.emit({type:'response.done',response:{id:'memory',status:'completed'}});await wait(()=>f.received.some(e=>e.text==='需要检查当前可用内存吗？'));assert.equal(f.tasks.get('old').status,'paused');assert.equal(f.tasks.get('old').version,2);assert.equal(f.conversation.view().length,0);
});


test('revision interim ASR stays temporary and old cumulative item cannot change a new round',async t=>{
 const f=await fixture(t);f.tasks.set('old',{id:'old',title:'旧任务',goal:'旧目标',status:'paused',version:2});f.send({type:'pause_input'});f.send({type:'begin_revision',taskId:'old'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));
 f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'old-stream',transcript:'旧轮的修改内容'});await wait(()=>f.received.some(e=>e.id==='old-stream'));assert.equal(f.received.find(e=>e.id==='old-stream').channel,'revision');assert.equal(f.conversation.view().length,0);
 f.send({type:'composer_begin'});await wait(()=>f.received.some(e=>e.type==='composer_state'&&e.reset));await pause(20);const before=f.received.length;f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'old-stream',transcript:'旧轮累计内容又来了'});await pause(25);assert.equal(f.received.slice(before).some(e=>e.type==='composer_state'&&e.state==='processing'),false);assert.equal(f.received.some(e=>e.text==='旧轮累计内容又来了'),false);await f.utter('新的任务要求');assert.equal(f.conversation.view().length,0);assert.equal(f.tasks.get('old').version,2);
});


test('normal composer cannot pause or revise an old task by inferred task_id',async t=>{
 const f=await fixture(t);f.tasks.set('old',{id:'old',title:'旧闹钟',goal:'旧目标',status:'running',version:3});await f.utter('帮我检查电脑内存');f.emit({type:'response.created',response:{id:'bad-target'}});f.emit({type:'response.function_call_arguments.done',response_id:'bad-target',call_id:'bad-target-call',name:'task_propose',arguments:JSON.stringify({goal:'继续旧闹钟',task_id:'old'})});f.emit({type:'response.done',response:{id:'bad-target',status:'completed'}});await pause(40);assert.equal(f.tasks.get('old').version,3);assert.equal(f.tasks.get('old').status,'running');assert.equal(f.received.some(e=>e.type==='task_proposal'),false);assert.equal(f.conversation.view().length,0);
});


test('resume proposes the same paused task and waits for confirmation without creating a replacement',async t=>{
 const f=await fixture(t);f.tasks.set('paused',{id:'paused',title:'内存检查',goal:'检查内存使用情况',status:'paused',version:2});await f.utter('继续内存检查任务');f.emit({type:'response.created',response:{id:'resume-proposal'}});f.emit({type:'response.function_call_arguments.done',response_id:'resume-proposal',call_id:'resume-call',name:'task_resume',arguments:JSON.stringify({task_id:'paused'})});f.emit({type:'response.done',response:{id:'resume-proposal',status:'completed'}});await wait(()=>f.received.some(e=>e.type==='task_proposal'));assert.equal(f.tasks.get('paused').status,'paused');assert.equal(f.received.findLast(e=>e.type==='task_proposal').proposal.taskId,'paused');await f.utter('确认选择');await wait(()=>f.tasks.get('paused').status==='queued');assert.equal(f.tasks.size,1);assert.equal(f.tasks.get('paused').goal,'检查内存使用情况');assert.ok(f.received.some(e=>e.type==='control_stop'&&e.reason==='composer_finished'));
});

test('ambiguous resume asks which task without changing either task',async t=>{
 const f=await fixture(t);for(const id of ['a','b'])f.tasks.set(id,{id,title:id,goal:'原任务'+id,status:'paused',version:1});await f.utter('继续任务');f.emit({type:'response.created',response:{id:'ambiguous-resume'}});f.emit({type:'response.function_call_arguments.done',response_id:'ambiguous-resume',call_id:'ambiguous-call',name:'task_resume',arguments:'{}'});f.emit({type:'response.done',response:{id:'ambiguous-resume',status:'completed'}});await wait(()=>f.received.some(e=>e.type==='transcript'&&e.text?.includes('要继续哪个任务')));assert.equal(f.received.some(e=>e.type==='task_proposal'),false);assert.equal(f.tasks.get('a').version,1);assert.equal(f.tasks.get('b').version,1);assert.equal(f.conversation.view().length,0);
});

test('revision finish shows a component candidate and keeps microphone open until selection',async t=>{
 const f=await fixture(t);f.tasks.set('old',{id:'old',title:'内存检查',goal:'检查内存',status:'paused',version:2});f.send({type:'pause_input'});f.send({type:'begin_revision',taskId:'old'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));f.send({type:'resume_input'});f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'edit-request',transcript:'同时检查硬盘情况'});await wait(()=>f.received.some(e=>e.id==='edit-request'));const before=f.received.length;f.send({type:'composer_confirm'});await wait(()=>f.received.some(e=>e.type==='task_proposal'));assert.equal(f.received.findLast(e=>e.type==='task_proposal').proposal.taskId,'old');assert.equal(f.tasks.get('old').version,2);assert.equal(f.received.slice(before).some(e=>e.type==='control_stop'),false);assert.equal(f.conversation.view().length,0);await f.utter('呃确认选择');await wait(()=>f.tasks.get('old').version===3);assert.equal(f.tasks.size,1);assert.equal(f.tasks.get('old').goal,'同时检查硬盘情况');assert.ok(f.received.some(e=>e.type==='control_stop'&&e.reason==='composer_finished'));
});

test('stale resume candidate cannot apply after target version changes',async t=>{
 const f=await fixture(t);f.tasks.set('paused',{id:'paused',title:'检查',goal:'原目标',status:'paused',version:1});await f.utter('继续任务');f.emit({type:'response.created',response:{id:'stale-resume'}});f.emit({type:'response.function_call_arguments.done',response_id:'stale-resume',call_id:'stale-resume-call',name:'task_resume',arguments:'{}'});f.emit({type:'response.done',response:{id:'stale-resume',status:'completed'}});await wait(()=>f.received.some(e=>e.type==='task_proposal'));f.tasks.get('paused').version=2;await f.utter('确认选择');await pause(20);assert.equal(f.tasks.get('paused').status,'paused');assert.equal(f.tasks.get('paused').version,2);
});


test('multiple revision targets require selection and spoken finish stays in composer until confirmation',async t=>{
 const f=await fixture(t);f.config.stopPhrase='好就这样';for(const id of ['a','b'])f.tasks.set(id,{id,title:'任务'+id,goal:'原目标'+id,status:'paused',version:1});f.send({type:'pause_input'});f.send({type:'begin_revision'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='choose'));assert.equal(f.received.some(e=>e.type==='task_proposal'),false);f.send({type:'select_revision',taskId:'b'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));f.send({type:'resume_input'});const before=f.received.length;f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'edit-b',transcript:'补充检查硬盘，好就这样'});await wait(()=>f.received.some(e=>e.type==='task_proposal'));assert.equal(f.received.findLast(e=>e.type==='task_proposal').proposal.taskId,'b');assert.equal(f.received.slice(before).some(e=>e.type==='control_stop'),false);f.send({type:'composer_cancel'});await wait(()=>f.received.some(e=>e.type==='composer_state'&&e.state==='cancelled'));assert.equal(f.tasks.get('a').version,1);assert.equal(f.tasks.get('b').version,1);assert.equal(f.conversation.view().length,0);
});


test('spoken cancel modification dismisses a visible revision candidate without applying it',async t=>{
 const f=await fixture(t);f.tasks.set('old',{id:'old',title:'旧任务',goal:'旧目标',status:'paused',version:1});f.send({type:'pause_input'});f.send({type:'begin_revision',taskId:'old'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'cancel-edit',transcript:'增加检查硬盘'});await wait(()=>f.received.some(e=>e.id==='cancel-edit'));f.send({type:'composer_confirm'});await wait(()=>f.received.some(e=>e.type==='task_proposal'));await f.utter('取消修改');await wait(()=>f.received.some(e=>e.type==='composer_state'&&e.state==='cancelled'));assert.equal(f.tasks.get('old').version,1);assert.equal(f.conversation.view().length,0);
});


test('late ASR for native revision finish cannot invalidate its visible candidate',async t=>{
 const f=await fixture(t);f.config.stopPhrase='好就这样';f.tasks.set('old',{id:'old',title:'旧任务',goal:'旧目标',status:'paused',version:1});f.send({type:'pause_input'});f.send({type:'begin_revision',taskId:'old'});await wait(()=>f.received.some(e=>e.type==='revision_state'&&e.state==='armed'));f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'finish-old',transcript:'补充硬盘检查'});await wait(()=>f.received.some(e=>e.id==='finish-old'));f.send({type:'composer_confirm'});await wait(()=>f.received.some(e=>e.type==='task_proposal'));const p=f.received.findLast(e=>e.type==='task_proposal').proposal;f.emit({type:'conversation.item.input_audio_transcription.completed',item_id:'finish-old',transcript:'补充硬盘检查，好就这样'});await pause(30);f.send({type:'composer_select',proposalId:p.id,optionId:'option-1'});await wait(()=>f.tasks.get('old').version===2);assert.equal(f.tasks.size,1);
});
