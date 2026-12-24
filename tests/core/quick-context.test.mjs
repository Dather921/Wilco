import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {runtimeState,queryTasks,quickTask,buildTaskFacts} from '../../src/quick-context.mjs';
import {bridgeSpeech} from '../../src/speech.mjs';
const until=async fn=>{for(let i=0;i<250;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Timed out');};
test('runtime context uses effective permissions, fresh timezone, driver evidence and a credential whitelist',()=>{
 const config={permissionMode:'test-full',workspace:'C:/test',apiKey:'SECRET',mcpServers:{private:{env:{TOKEN:'SECRET'}}}};
 const driver={healthState:{available:true,checkedAt:'2026-10-15T16:00:00Z'}};
 const state=runtimeState({config,driver,permissions:{desktop:false},now:new Date('2026-10-15T16:01:00Z'),timeZone:'Asia/Shanghai',platform:'win32'});
 assert.equal(state.capabilities.desktop.allowed,true);assert.equal(state.capabilities.desktop.available,true);assert.match(state.localTime,/2026-10-16/);assert.equal(state.platform,'Windows');assert.ok(!JSON.stringify(state).includes('SECRET'));
 assert.ok(state.capabilities.frontendTools.includes('task_create'));assert.ok(!state.capabilities.frontendTools.includes('read_file'));assert.equal(state.capabilities.files.protectedFileAccess,false);assert.ok(!JSON.stringify(state).includes('"read_file"'));
 assert.equal(runtimeState({config:{permissionMode:'interactive'},driver,permissions:{desktop:false}}).capabilities.desktop.allowed,false);
 assert.equal(runtimeState({config:{tools:[]},driver,permissions:{desktop:true}}).capabilities.desktop.available,false);
 assert.equal(runtimeState({driver:{},platform:'unknown'}).capabilities.desktop.available,null);
 assert.equal(runtimeState({platform:'unknown'}).platform,'unknown');
});
test('task queries are bounded, paginate history and omit internal messages/configuration',()=>{
 const tasks=Array.from({length:100},(_,i)=>({id:String(i),status:i===99?'waiting':'review',pending:i===99?{id:'q',kind:'question',question:'Which file?'}:null,piMessages:['secret'],configSnapshot:{apiKey:'secret'},result:'a'.repeat(5000)}));
 const engine={list:()=>tasks};assert.deepEqual(queryTasks(engine).tasks.map(t=>t.id),['99']);
 assert.equal(queryTasks(engine,{status:'all',limit:20}).nextOffset,20);assert.equal(queryTasks(engine,{status:'all',offset:99}).nextOffset,null);
 assert.throws(()=>queryTasks(engine,{limit:999}));assert.throws(()=>queryTasks(engine,{offset:-1}));
 const detail=quickTask(tasks[0],true);assert.equal(detail.result.length,4000);assert.equal(detail.resultTruncated,true);assert.ok(!JSON.stringify(detail).includes('secret'));
});
test('kernel task facts are fresh, bounded, explicit about truncation and never expose configured secrets',()=>{
 const tasks=Array.from({length:20},(_,i)=>({id:'t'+i,title:'task '+i,version:1,status:'review',result:'x'.repeat(500)}));tasks[18].status='running';tasks[19].status='waiting';tasks[19].pending={id:'q',kind:'question',question:'q'.repeat(500)};
 let facts=buildTaskFacts(tasks,'t17');assert.equal(facts.items.length,4);assert.equal(facts.items[0].id,'t17');assert.equal(facts.items[1].id,'t19');assert.equal(facts.items[1].pending.truncated,true);assert.equal(facts.items[0].resultTruncated,true);assert.equal(facts.omitted,16);assert.ok(JSON.stringify(facts.items).length<=3000);assert.deepEqual(facts.items[0].allowedControls,['revise']);
 tasks[18].status='cancelled';facts=buildTaskFacts(tasks,'t18');assert.equal(facts.items[0].status,'cancelled');assert.ok(!facts.items[0].allowedControls.includes('cancel'));
 const state=runtimeState({config:{apiKey:'very-secret'},tasks:[{id:'secret',title:'safe',status:'review',result:'very-secret'}],contextDelivery:'latest-user-tasks'});assert.ok(!JSON.stringify(state).includes('very-secret'));assert.match(state.taskFacts.items[0].resultPreview,/REDACTED/);
});
async function fixture(t,options={}){
 const wss=new WebSocketServer({port:0,host:'127.0.0.1'});await once(wss,'listening');let peer,live=true;const outputs=[],received=[];
 wss.on('connection',ws=>{peer=ws;ws.on('message',raw=>outputs.push(JSON.parse(raw)));});
 const client=new EventEmitter();client.readyState=WebSocket.OPEN;client.send=raw=>received.push(JSON.parse(raw));
 const task={id:'current',sessionId:'main',status:'queued',version:1,goal:'test',title:'test',permissions:{desktop:true}};
 const engine=new EventEmitter();engine.list=()=>[task];engine.get=id=>{if(id!==task.id)throw Error('任务不属于当前聊天');return task;};engine.create=async input=>{input.requestGuard?.();return {...task,permissions:input};};
 engine.tools={desktop:{healthState:{available:true},health:async()=>{}}};const config={speechUrl:`ws://127.0.0.1:${wss.address().port}`,permissionMode:'interactive'};
 bridgeSpeech(client,{engine,settings:()=>config,isLive:()=>live,...options});
 t.after(async()=>{client.emit('close');for(const c of wss.clients)c.terminate();await new Promise(r=>wss.close(r));});
 const send=msg=>client.emit('message',JSON.stringify(msg));send({type:'start',desktop:true,microphone:false});await until(()=>outputs.length);peer.send(JSON.stringify({type:'session.updated'}));await until(()=>received.some(e=>e.type==='connected'));
 let n=0;const call=async(name,args={})=>{const id='call-'+(++n);peer.send(JSON.stringify({type:'response.function_call_arguments.done',call_id:id,name,arguments:JSON.stringify(args)}));await until(()=>outputs.some(e=>e.item?.call_id===id));return JSON.parse(outputs.find(e=>e.item?.call_id===id).item.output);};
 const user=text=>peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'u'+(++n),transcript:text}));
 return {engine,outputs,received,send,call,user,peer,config,setLive:value=>{live=value;}};
}
test('bridge reads during explicit clarification without consuming intent; permissions refresh uses current settings',async t=>{
 const f=await fixture(t);f.user('文件名叫结果内容写测试成功');await f.call('request_clarification',{question:'哪个文件？',interpretation:'读取文件',intent:'create'});
 assert.equal((await f.call('runtime_state')).capabilities.desktop.allowed,true);
 assert.equal((await f.call('task_get',{task_id:'current'})).task.status,'queued');
 assert.match((await f.call('task_get',{task_id:'other-chat'})).error,/当前聊天/);
 f.send({type:'permissions',desktop:false});assert.equal((await f.call('runtime_state')).capabilities.desktop.allowed,false);
 f.config.permissionMode='test-full';assert.equal((await f.call('runtime_state')).capabilities.desktop.allowed,true);
 assert.ok(f.received.some(e=>e.type==='clarification'));assert.ok(!f.received.some(e=>e.type==='clarification_cleared'||e.type==='task_created'));
});
test('revoking permission while a create is awaiting I/O rejects the stale submission',async t=>{
 const f=await fixture(t);let release,entered=false,created=0;
 f.engine.create=async input=>{entered=true;await new Promise(r=>release=r);input.requestGuard();created++;return {id:'new'};};
 f.user('打开记事本');const pending=f.call('task_create',{goal:'打开记事本'});await until(()=>entered);f.send({type:'permissions',desktop:false});release();
 assert.match((await pending).error,/权限.*已更新/);assert.equal(created,0);assert.ok(f.received.some(e=>e.type==='transcript'&&e.text.includes('这一步未能执行')));
});
test('ordinary missing information cannot leave a blocking saved clarification',async t=>{
 const f=await fixture(t);f.user('转换成PDF');const answer=await f.call('request_clarification',{question:'哪个文件？',interpretation:'转换成PDF',intent:'create'});
 assert.equal(answer.status,'needs_information');assert.equal(answer.clarification_id,undefined);assert.ok(!f.received.some(e=>e.type==='clarification'));
 f.user('方案.docx，保留原文件，不运行命令');assert.equal((await f.call('task_create',{goal:'将方案.docx转换成PDF，保留原文件，不运行命令'})).status,'queued');
});
test('an explicit no-create input is enforced even if the model proposes creation, without blocking later work',async t=>{
 const f=await fixture(t);let created=0;f.engine.create=async input=>{input.requestGuard?.();created++;return {id:'new',status:'queued'};};
 f.user('直接写x.txt，不要创建后台任务。');assert.match((await f.call('task_create',{goal:'写x.txt'})).error,/不创建/);assert.equal(created,0);
 f.user('现在允许创建新任务。');await f.call('task_create',{goal:'写x.txt'});assert.equal(created,1);
});
test('late read after switching chats is not returned to the model or client',async t=>{
 const f=await fixture(t);let release,entered=false;
 f.engine.tools.desktop.health=async()=>{entered=true;await new Promise(r=>release=r);};
 f.peer.send(JSON.stringify({type:'response.function_call_arguments.done',call_id:'late',name:'runtime_state',arguments:'{}'}));await until(()=>entered);const before=f.received.length;f.setLive(false);release();await new Promise(r=>setTimeout(r,40));
 assert.equal(f.received.length,before);assert.ok(!f.outputs.some(e=>e.item?.call_id==='late'));
});
test('opted-in context refreshes on semantic task changes without per-tool model updates',async t=>{
 const f=await fixture(t,{contextDelivery:'latest-user-tasks',prompt:'测试提示词',promptVersion:'test-profile'});assert.ok(f.outputs.find(e=>e.type==='session.update').session.instructions.includes('测试提示词'));
 f.engine.get('current').status='cancelled';f.engine.emit('event',{kind:'stopped',taskId:'current'});await until(()=>f.outputs.filter(e=>e.type==='session.update').at(-1)?.session.instructions.includes('"status":"cancelled"'));
 const count=f.outputs.filter(e=>e.type==='session.update').length;for(let i=0;i<200;i++)f.engine.emit('event',{kind:'tool_end',taskId:'current'});await new Promise(r=>setTimeout(r,30));assert.equal(f.outputs.filter(e=>e.type==='session.update').length,count);
 const state=f.received.filter(e=>e.type==='runtime_state').at(-1).state;assert.equal(state.promptVersion,'test-profile');assert.equal(state.taskFacts.items[0].status,'cancelled');
});
