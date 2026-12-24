import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {WebSocket,WebSocketServer} from 'ws';
import {bridgeSpeech} from '../../src/speech.mjs';import {detectSpeechAmbiguity} from '../../src/speech-clarification.mjs';
const until=async fn=>{for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Timed out');};
test('speech ambiguity checks distinguish exact text from observable contradictions',()=>{
 for(const text of ['文件名叫结果内容写测试成功','请使用你雾风格','新建语音测试点text文件','内容严格为未修改成功四个字'])assert.ok(detectSpeechAmbiguity(text),text);
 for(const text of ['创建 hello.py 并运行测试','内容严格为测试成功四个字','列出工作目录'])assert.equal(detectSpeechAmbiguity(text),null,text);
});
test('ambiguous speech cannot execute before fresh confirmation; stale confirmations cannot execute twice',async t=>{
 const wss=new WebSocketServer({port:0,host:'127.0.0.1'});await once(wss,'listening');let peer;const outputs=[];
 wss.on('connection',ws=>{peer=ws;ws.on('message',raw=>outputs.push(JSON.parse(raw)));});
 const client=new EventEmitter();client.readyState=WebSocket.OPEN;const received=[];client.send=raw=>received.push(JSON.parse(raw));
 const engine=new EventEmitter();let creates=0,changes=0;const task={id:'t1',version:1,status:'review',title:'test',goal:'test'};
 engine.list=()=>[task];engine.get=()=>task;engine.control=()=>{changes++;return task;};engine.create=async input=>{input.requestGuard?.();creates++;task.goal=input.goal;return task;};
 bridgeSpeech(client,{engine,settings:()=>({speechUrl:`ws://127.0.0.1:${wss.address().port}`,apiKey:''})});
 t.after(async()=>{client.emit('close');for(const c of wss.clients)c.terminate();await new Promise(r=>wss.close(r));});
 client.emit('message',JSON.stringify({type:'start'}));await until(()=>outputs.length);peer.send(JSON.stringify({type:'session.updated'}));
 peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'u1',transcript:'文件名叫结果内容写测试成功'}));
 const call=(id,name,args)=>peer.send(JSON.stringify({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args)}));
 call('c1','task_create',{goal:'创建结果内容文件'});await until(()=>received.some(e=>e.type==='clarification'));const pending=received.find(e=>e.type==='clarification');assert.equal(creates,0);
 call('r0','resolve_clarification',{clarification_id:pending.id,interpretation:'创建结果.txt'});await until(()=>outputs.some(e=>e.item?.call_id==='r0'));assert.equal(creates,0);
 peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'u1',transcript:'文件名叫结果内容写测试成功不要运行命令'}));
 call('r1','resolve_clarification',{clarification_id:pending.id,interpretation:'创建结果.txt'});await until(()=>outputs.some(e=>e.item?.call_id==='r1'));assert.equal(creates,0,'same utterance revision is not a new answer');
 client.emit('message',JSON.stringify({type:'clarification_reply',id:pending.id,text:'创建结果.txt，内容测试成功'}));await until(()=>creates===1&&received.some(e=>e.type==='task_created'));assert.equal(task.goal,'创建结果.txt，内容测试成功');
 const created=received.find(e=>e.type==='task_created');assert.ok(received.some(e=>e.type==='transcript'&&e.id===created.source_id));
 client.emit('message',JSON.stringify({type:'clarification_reply',id:pending.id,text:'duplicate'}));await until(()=>received.some(e=>e.type==='clarification_error'));assert.equal(creates,1);
 client.emit('message',JSON.stringify({type:'request_correction',source_id:created.source_id}));await until(()=>received.filter(e=>e.type==='clarification').length===2);const second=received.filter(e=>e.type==='clarification').at(-1);task.version++;
 client.emit('message',JSON.stringify({type:'clarification_reply',id:second.id,text:'改成其他内容'}));await until(()=>received.filter(e=>e.type==='clarification_error').length===2);assert.equal(changes,0,'changed task version invalidates old confirmation');
 client.emit('message',JSON.stringify({type:'clarification_reply',id:second.id,cancel:true}));await until(()=>received.some(e=>e.type==='clarification_cleared'&&e.id===second.id));assert.equal(changes,0);
});
