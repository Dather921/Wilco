import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter,once} from 'node:events';import {randomUUID} from 'node:crypto';import {WebSocket,WebSocketServer} from 'ws';import {bridgeSpeech} from '../../src/speech.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function fixture(t){
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');
 let peer,release,attempts=0,commits=0;const upstream=[],received=[],trace=[],tasks=new Map(),config={confirmTasks:true,speechUrl:`ws://127.0.0.1:${server.address().port}`,pi:{model:'first'}};
 const client=new EventEmitter();client.readyState=WebSocket.OPEN;client.send=raw=>received.push(JSON.parse(raw));
 const engine=new EventEmitter();engine.list=()=>[...tasks.values()];engine.get=id=>{if(!tasks.has(id))throw Error('missing task');return tasks.get(id);};engine.control=()=>{};
 engine.create=async p=>{attempts++;await new Promise(r=>release=r);p.requestGuard();commits++;const task={id:'created',version:1,status:'queued',goal:p.goal,title:p.goal,sessionId:'main',steps:0};tasks.set(task.id,task);return task;};
 server.on('connection',ws=>{peer=ws;ws.on('message',raw=>upstream.push(JSON.parse(raw)));});
 const wait=async fn=>{for(let i=0;i<800;i++){if(fn())return;await pause(5);}throw Error('handoff deadline');};
 t.after(async()=>{release?.();client.emit('close');for(const ws of server.clients)ws.terminate();await new Promise(r=>server.close(r));});
 bridgeSpeech(client,{engine,settings:()=>config,trace:{write:(kind,data)=>trace.push({kind,data})}});
 const send=msg=>client.emit('message',JSON.stringify(msg)),text=(value,id='text-'+randomUUID())=>{send({type:'text',id,text:value,output:'text'});return id;},emit=e=>peer.send(JSON.stringify(e));
 send({type:'start',microphone:false,output:'text'});await wait(()=>upstream.length);emit({type:'session.updated'});await wait(()=>received.some(e=>e.type==='connected'));
 text('创建一个测试文件');await wait(()=>upstream.some(e=>e.type==='response.create'));emit({type:'response.created',response:{id:'r'}});emit({type:'response.function_call_arguments.done',response_id:'r',call_id:'proposal',name:'task_propose',arguments:'{"goal":"创建一个测试文件"}'});await wait(()=>received.some(e=>e.type==='task_proposal'));emit({type:'response.done',response:{id:'r',status:'completed'}});await wait(()=>received.some(e=>e.type==='turn_state'&&!e.busy));
 const confirmId=text('确认执行');await wait(()=>attempts===1);
 return {client,config,received,trace,send,text,emit,confirmId,wait,release:()=>release(),attempts:()=>attempts,commits:()=>commits};
}
for(const change of ['close','permissions','configuration','scoped-workspace','scoped-model','new-input'])test(`bridge refuses a delayed confirmed handoff after ${change}`,async t=>{
 const f=await fixture(t);
 if(change==='close')f.client.emit('close');else if(change==='permissions')f.send({type:'permissions',desktop:true});else if(change==='configuration')f.config.pi={model:'changed'};else if(change==='scoped-workspace')f.config.workspace='changed-workspace';else if(change==='scoped-model')f.config.model='changed-model';else f.text('先别执行，继续讨论');
 await pause(10);f.release();await f.wait(()=>f.trace.some(e=>['pi.handoff.rejected','pi.handoff.accepted'].includes(e.kind)));
 assert.equal(f.commits(),0);assert.equal(f.received.some(e=>e.type==='task_created'),false);
});
test('duplicate confirmation ID while preparing commits exactly once',async t=>{
 const f=await fixture(t);f.text('确认执行',f.confirmId);await f.wait(()=>f.received.some(e=>e.type==='text_accepted'&&e.duplicate));f.release();await f.wait(()=>f.received.some(e=>e.type==='task_created'));
 assert.equal(f.attempts(),1);assert.equal(f.commits(),1);assert.equal(f.received.filter(e=>e.type==='task_created').length,1);
});
