import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';import {createServer} from '../../src/server.mjs';import {editorToolReply} from '../fixtures/editor-tool-reply.mjs';
const wait=async condition=>{const end=Date.now()+5000;while(!condition()){if(Date.now()>end)throw Error('round transport deadline');await new Promise(r=>setTimeout(r,10));}};
test('clarification keeps socket and surface alive, starts answer round without wake and submits after answer',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-rounds-')),upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
 let peer,ws,stops=0,settles=0,releaseReview;const inputs=[],events=[];
 upstream.on('connection',p=>{peer=p;p.on('message',raw=>{if(JSON.parse(raw).type==='session.update')p.send('{"type":"session.updated"}');});});
 const app=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:directory,onEditorStop:()=>stops++,onEditorSettled:()=>settles++,settings:()=>({workspace:directory,speechUrl:'ws://127.0.0.1:'+upstream.address().port,editorSpeechOutput:'off'}),editorGateway:{next:async messages=>{
  const input=JSON.parse(messages[1].content);inputs.push(input);
  if(input.phase==='review')await new Promise(resolve=>releaseReview=resolve);
  return editorToolReply(input.phase==='clarification_review'?{kind:'dispatch',text:'查询电脑内存。',intent:{route:'spawn_new_task',requirements:'查询电脑内存。',readOnly:true}}:input.phase==='review'||input.forceComplete?{kind:'question',question:'要查询哪一项电脑信息？'}:{kind:'wait'});
 }},gateway:{next:async()=>({content:'测试查询结果'})}});
 t.after(async()=>{ws?.terminate();for(const p of upstream.clients)p.terminate();await app.close();await new Promise(r=>upstream.close(r));await fs.rm(directory,{recursive:true,force:true});});
 ws=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});ws.on('message',raw=>events.push(JSON.parse(raw)));await once(ws,'open');ws.send('{"type":"start","fresh":true}');await wait(()=>events.some(e=>e.type==='editor_ready'));
 const say=(id,text)=>peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text}));
 peer.send(JSON.stringify({type:'input_audio_buffer.speech_started',item_id:'request'}));say('request','帮我查询电脑信息');await wait(()=>inputs.length);say('stop','好就这样');await wait(()=>releaseReview);
 assert.equal(stops,1);assert.equal(settles,0);assert.equal(app.dispatcher.state.items.length,0);assert.equal(ws.readyState,WebSocket.OPEN);
 releaseReview();await wait(()=>events.some(e=>e.type==='editor_answer_ready'));
 const doc=app.editors.get('main').state.id;ws.send('{"type":"start","fresh":true}');await wait(()=>events.filter(e=>e.type==='editor_ready').length===2);
 say('answer1','内存');say('answer2','只查询容量');await wait(()=>app.editors.get('main').state.answerPreview?.includes('只查询容量'));
 assert.ok(!app.editors.get('main').view().text.includes('只查询容量'));assert.equal(app.editors.get('main').state.id,doc);
 say('answer-end','好就这样');await wait(()=>settles===1);assert.equal(stops,2);assert.equal(app.dispatcher.state.items.length,1);assert.match(inputs.at(-1).utterance,/内存\n只查询容量/);
 assert.equal(app.dispatcher.inputSessions.size,0);assert.equal(app.editors.get('main').view().text,'查询电脑内存。');
});

test('dispatch-time navigation ambiguity keeps the answer round alive and creates no business execution',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-nav-answer-')),upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
 let peer,ws,settles=0;const events=[],opened=[];
 upstream.on('connection',p=>{peer=p;p.on('message',raw=>{if(JSON.parse(raw).type==='session.update')p.send('{"type":"session.updated"}');});});
 const app=await createServer({port:0,dataDir:directory,onEditorSettled:()=>settles++,settings:()=>({workspace:directory,speechUrl:'ws://127.0.0.1:'+upstream.address().port,editorSpeechOutput:'off'}),
 specialTaskGateway:{next:async messages=>{const input=JSON.parse(messages[1].content);return {content:JSON.stringify({kind:'special',actions:[{tool:'open_task',query:input.request.includes('报销乙')?'报销乙':'报销',target:'talk'}],work:null})};}},
 editorGateway:{next:async messages=>{const input=JSON.parse(messages[1].content);return editorToolReply(input.phase==='clarification_review'?{kind:'actions',actions:[{kind:'edit',patches:input.blocks.filter(b=>b.taskCandidateId===input.taskCandidates[0].id).map(b=>({id:b.id,version:b.version,text:'打开报销乙任务'}))},{kind:'dispatch',candidateId:input.taskCandidates[0].id,text:'打开报销乙任务',intent:{route:'spawn_new_task',requirements:'打开报销乙任务'}}]}:input.phase==='review'?{kind:'noop'}:{kind:'dispatch',text:'打开报销任务',intent:{route:'spawn_new_task',requirements:'打开报销任务'}});}},
 gateway:{next:async()=>({content:'fixture'})},openTaskPage:r=>opened.push(r)});
 t.after(async()=>{ws?.terminate();for(const p of upstream.clients)p.terminate();await app.close();await new Promise(r=>upstream.close(r));await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const first=await app.engine.create({goal:'报销甲'}),second=await app.engine.create({goal:'报销乙'});await wait(()=>app.engine.list().every(e=>e.status==='review'));
 ws=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});ws.on('message',raw=>events.push(JSON.parse(raw)));await once(ws,'open');ws.send('{"type":"start","fresh":true}');await wait(()=>events.some(e=>e.type==='editor_ready'));
 const say=(id,text)=>peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:id,transcript:text}));
 say('nav','打开报销任务');await wait(()=>app.editors.get('main').state.candidates.length===1);say('end','好就这样');await wait(()=>events.some(e=>e.type==='editor_answer_ready'));
 assert.equal(settles,0);assert.equal(opened.length,0);assert.equal(app.dispatcher.state.items.length,0);assert.equal(app.editors.get('main').state.status,'awaiting_clarification');assert.equal(ws.readyState,WebSocket.OPEN);
 ws.send('{"type":"start","fresh":true}');await wait(()=>events.filter(e=>e.type==='editor_ready').length===2);say('answer','报销乙');await wait(()=>app.editors.get('main').state.answerPreview?.includes('报销乙'));say('answer-end','好就这样');await wait(()=>settles===1);
 assert.deepEqual(opened,[{id:'exec_'+second.id}]);assert.equal(app.dispatcher.state.items.length,0);assert.equal(app.engine.list().length,2);assert.equal(app.editors.get('main').state.candidates[0].receipt.kind,'special');
});
