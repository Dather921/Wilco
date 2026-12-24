import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {WebSocket,WebSocketServer} from 'ws';import {bridgeSpeech} from '../../src/speech.mjs';
const until=async fn=>{for(let i=0;i<150;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('timeout');};
test('draft speech cannot dispatch model tools or leak assistant audio, including late calls',async t=>{
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');let peer;const upstream=[];
 server.on('connection',ws=>{peer=ws;ws.on('message',raw=>{const e=JSON.parse(raw);upstream.push(e);if(e.type==='session.update')ws.send(JSON.stringify({type:'session.updated'}));});});
 const client=new EventEmitter();client.readyState=WebSocket.OPEN;const received=[];client.send=s=>received.push(JSON.parse(s));
 const engine=new EventEmitter();engine.list=()=>[];engine.create=()=>assert.fail('Draft must never create task');engine.control=()=>assert.fail('Draft must never control task');
 const conversation={state:{},save(){},view:()=>[],summary:()=>[],replay:()=>[]};
 bridgeSpeech(client,{engine,conversation,settings:()=>({speechUrl:`ws://127.0.0.1:${server.address().port}`,stopPhrase:'结束对话'})});
 t.after(async()=>{client.emit('close');for(const c of server.clients)c.terminate();await new Promise(r=>server.close(r));});
 client.emit('message',JSON.stringify({type:'start',inputMode:'draft'}));await until(()=>received.some(e=>e.type==='connected'));
 assert.deepEqual(upstream.find(e=>e.session?.tools).session.tools,[]);
 const send=e=>peer.send(JSON.stringify(e));
 send({type:'response.function_call_arguments.done',call_id:'early',name:'task_create',arguments:'{"goal":"bad"}'});
 send({type:'conversation.item.input_audio_transcription.completed',item_id:'a',transcript:'请做一个蓝色按钮。结束对话。'});
 await until(()=>received.some(e=>e.type==='draft_updated'));assert.equal(conversation.state.draft.text,'请做一个蓝色按钮');assert.ok(received.some(e=>e.type==='control_stop'));
 send({type:'conversation.item.input_audio_transcription.completed',item_id:'a',transcript:'重复'});
 send({type:'conversation.item.input_audio_transcription.completed',item_id:'b',transcript:'把蓝色改成红色'});
 send({type:'response.created',response:{id:'r'}});send({type:'response.output_audio.delta',response_id:'r',delta:'AAAA'});
 send({type:'response.function_call_arguments.done',response_id:'r',call_id:'late',name:'task_control',arguments:'{}'});
 await until(()=>conversation.state.draft.text.includes('红色'));await new Promise(r=>setTimeout(r,30));
 assert.equal(conversation.state.draft.text,'请做一个红色按钮');assert.ok(!received.some(e=>e.type==='audio'||e.type==='transcript'&&e.role==='assistant'));
});

test('task-mode stop command alone does not authorize a late task call',async t=>{
 const server=new WebSocketServer({host:'127.0.0.1',port:0});await once(server,'listening');let peer;const messages=[];
 server.on('connection',ws=>{peer=ws;ws.on('message',raw=>{const e=JSON.parse(raw);messages.push(e);if(e.type==='session.update')ws.send(JSON.stringify({type:'session.updated'}));});});
 const client=new EventEmitter();client.readyState=WebSocket.OPEN;const received=[];client.send=s=>received.push(JSON.parse(s));const engine=new EventEmitter();engine.list=()=>[];engine.create=()=>assert.fail('Stop must not create');
 bridgeSpeech(client,{engine,settings:()=>({speechUrl:`ws://127.0.0.1:${server.address().port}`,stopPhrase:'结束对话'})});
 t.after(async()=>{client.emit('close');for(const c of server.clients)c.terminate();await new Promise(r=>server.close(r));});
 client.emit('message',JSON.stringify({type:'start'}));await until(()=>received.some(e=>e.type==='connected'));
 peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'stop',transcript:'结束对话'}));
 peer.send(JSON.stringify({type:'response.created',response:{id:'late'}}));
 peer.send(JSON.stringify({type:'response.function_call_arguments.done',response_id:'late',call_id:'late-create',name:'task_create',arguments:'{"goal":"new task"}'}));
 await until(()=>messages.some(e=>e.item?.call_id==='late-create'));assert.ok(messages.find(e=>e.item?.call_id==='late-create').item.output.includes('不是任务变更授权'));assert.ok(received.some(e=>e.type==='control_stop'));
});
