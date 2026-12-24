import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Store} from '../../src/store.mjs';import {Engine} from '../../src/engine.mjs';import {Tools} from '../../src/tools.mjs';
import {WorkDispatcher,explicitDispatch} from '../../src/work-dispatcher.mjs';
const wait=async fn=>{const end=Date.now()+8000;while(!fn()){if(Date.now()>end)throw Error('dispatch deadline');await new Promise(r=>setTimeout(r,5));}};
async function fixture(t,next,overrides={}){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-dispatch-')),store=new Store(':memory:');
  const settings=()=>({workspace:dir,model:'fixture',apiKey:'fixture',confirmTasks:false,maxSteps:5,permissionMode:'interactive',...overrides});
  const engine=new Engine({store,gateway:{next},tools:new Tools(),settings,concurrency:4});
  const dispatcher=new WorkDispatcher({db:store.db,engine,settings});
  t.after(async()=>{dispatcher.close();await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
  const send=(intent,id)=>dispatcher.dispatch(intent,{chatId:'main',sourceId:id});
  return {dir,store,engine,dispatcher,send,settings};
}

test('browser lab offers Shell and waits for explicit approval even if the editor requests Shell',async t=>{
  if(process.platform!=='win32')return t.skip('Windows PowerShell fixture');
  let offered=[];
  const f=await fixture(t,async(messages,tools)=>{
    if(messages.some(m=>m.role==='tool'))return {content:JSON.stringify(messages.findLast(m=>m.role==='tool'))};
    offered=tools.map(t=>t.function.name);
    return {tool_calls:[{id:'shell-fixture',type:'function',function:{name:'run_command',arguments:JSON.stringify({command:"Write-Output 'talk-shell-approved'"})}}]};
  },{webLabObservation:true});
  await f.send({route:'spawn_new_task',requirements:'运行本机测试命令',shell:true},'shell');
  await wait(()=>f.engine.list().some(task=>task.pending?.kind==='approval'));
  const task=f.engine.list().find(task=>task.pending?.kind==='approval');
  assert.ok(offered.includes('run_command'));assert.ok(offered.includes('web_fetch'));assert.equal(task.permissions.shell,false);
  f.engine.answer(task.id,task.pending.id,'',true);
  await wait(()=>f.dispatcher.state.items[0].status==='completed');
  assert.match(f.dispatcher.state.items[0].result,/talk-shell-approved/);
});

test('cross-agent prerequisite gates execution while unrelated work runs independently',async t=>{
  let release;const calls=[];const f=await fixture(t,async messages=>{const body=JSON.stringify(messages);calls.push(body);if(body.includes('前置内存查询'))return new Promise(r=>release=()=>r({content:'前置已完成'}));return {content:'查询完成'};});
  const a=await f.send({route:'spawn_new_task',requirements:'前置内存查询'},'a');await wait(()=>release);
  const b=await f.send({route:'spawn_new_task',requirements:'之后硬盘查询',dependencyIds:[a.workItemId]},'b');
  const c=await f.send({route:'spawn_new_task',requirements:'独立天气查询'},'c');
  await wait(()=>f.dispatcher.state.items.find(i=>i.id===c.workItemId).status==='completed');
  assert.equal(f.dispatcher.state.items.find(i=>i.id===b.workItemId).executionId,null);assert.notEqual(a.agentId,b.agentId);
  assert.match(f.dispatcher.queueInfo(f.dispatcher.state.items.find(i=>i.id===b.workItemId)).waitingReason,/前置/);
  release();await wait(()=>f.dispatcher.state.items.find(i=>i.id===b.workItemId).status==='completed');assert.equal(calls.length,3);
});

test('model call limit is projected as paused immediately even when one response emits multiple tools',async t=>{
  let calls=0,projection;
  const f=await fixture(t,async()=>({tool_calls:[1,2].map(i=>({id:'list-'+(++calls)+'-'+i,type:'function',function:{name:'list_files',arguments:'{}'}}))}),{maxSteps:1});
  f.dispatcher.on('event',event=>{if(event.kind==='step_limit')projection=f.dispatcher.state.items.find(i=>i.id===event.workItemId).status;});
  await f.send({route:'spawn_new_task',requirements:'列出工作区文件'},'model-limit');
  await wait(()=>projection!==undefined);
  assert.equal(f.engine.list()[0].steps,2);
  assert.equal(projection,'paused');
  assert.match(f.engine.list()[0].note,/模型调用上限（1次）/);
});

test('cross-agent failed dependency blocks execution and invalid identities cannot dispatch',async t=>{
  let reject;const f=await fixture(t,async()=>new Promise((_r,j)=>reject=j));
  const a=await f.send({route:'spawn_new_task',requirements:'将失败的查询'},'failed');await wait(()=>reject);
  const b=await f.send({route:'spawn_new_task',requirements:'等待的查询',dependencyIds:[a.workItemId]},'blocked');reject(Error('fixture failure'));
  await wait(()=>f.dispatcher.state.items.find(i=>i.id===a.workItemId).status==='failed');f.dispatcher.reconcile();
  assert.equal(f.dispatcher.state.items.find(i=>i.id===b.workItemId).status,'blocked');assert.equal(f.engine.list().length,1);
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'无效依赖',dependencyIds:['unknown']},'invalid'),/前置依赖/);
});
test('AD03 queue preserves agent identity, FIFO context and durable idempotent decisions',async t=>{
  let release,calls=0;const messages=[];
  const f=await fixture(t,async m=>{messages.push(JSON.stringify(m));if(++calls===1)return new Promise(r=>release=()=>r({content:'第一项已执行，请核对'}));return {content:'第二项已执行，请核对'};});
  const first=await f.send({route:'spawn_new_task',requirements:'整理报告'},'first');await wait(()=>release);
  const next=await f.send({route:'enqueue_existing',taskId:first.taskId,requirements:'完成后添加摘要'},'second');
  assert.equal(next.agentId,first.agentId);assert.equal(calls,1);
  assert.equal(f.dispatcher.task(first.taskId).status,'running');assert.equal(f.dispatcher.agent(first.agentId).status,'running');
  assert.equal((await f.send({route:'spawn_new_task',requirements:'整理报告'},'first')).id,first.id);
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'不同要求'},'first'),/不同要求/);
  release();await wait(()=>f.dispatcher.state.items.every(i=>i.status==='completed'));
  assert.equal(f.engine.list().length,2);assert.ok(messages[1].includes('第一项已执行'));
  assert.equal(f.dispatcher.task(first.taskId).status,'review');
});
test('AD04 interrupt fences the running execution and keeps logical task/agent/work identity',async t=>{
  let calls=0;const seen=[];
  const f=await fixture(t,async(m,_tools,signal)=>{seen.push(JSON.stringify(m));if(++calls===1)return new Promise((_r,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('abort','AbortError')),{once:true}));return {content:'已按新要求执行'};});
  const first=await f.send({route:'spawn_new_task',requirements:'整理旧数据'},'one');await wait(()=>calls===1);
  const interrupt=await f.send({route:'interrupt_existing',taskId:first.taskId,requirements:'立即改用今年的数据'},'two');
  assert.equal(interrupt.agentId,first.agentId);assert.equal(interrupt.workItemId,first.workItemId);
  await wait(()=>f.dispatcher.state.items[0].status==='completed');assert.equal(f.engine.list().length,1);
  assert.equal(f.engine.list()[0].version,2);assert.ok(seen[1].includes('今年的数据'));
});
test('AD05 reviewer is a new least-privilege agent in the same task; new task has isolated context',async t=>{
  const captured=[];const f=await fixture(t,async(m,tools)=>{captured.push({m:JSON.stringify(m),tools:tools.map(t=>t.function.name)});return {content:'核查结果'};});
  const first=await f.send({route:'spawn_new_task',requirements:'主报告'},'primary');await wait(()=>f.dispatcher.state.items[0].status==='completed');
  const review=await f.send({route:'spawn_same_task',taskId:first.taskId,requirements:'核查引用'},'review');
  assert.equal(review.taskId,first.taskId);assert.notEqual(review.agentId,first.agentId);
  await wait(()=>f.dispatcher.state.items[1].status==='completed');
  assert.ok(!captured[1].tools.includes('write_file'));assert.ok(!captured[1].tools.includes('run_command'));assert.ok(captured[1].m.includes('核查结果'));
  const fresh=await f.send({route:'spawn_new_task',requirements:'独立照片任务'},'fresh');await wait(()=>f.dispatcher.state.items[2].status==='completed');
  assert.notEqual(fresh.taskId,first.taskId);assert.equal(f.dispatcher.agent(fresh.agentId).context.length,1);assert.ok(!captured[2].m.includes('主报告'));
});
test('AD09 recording protects foreground operations, not desktop-authorized reasoning',async t=>{
  let calls=0,actions=0;const f=await fixture(t,async messages=>{calls++;return JSON.stringify(messages).includes('调整测试窗口')&&!messages.some(m=>m.role==='tool')?{tool_calls:[{id:'desktop-call',type:'function',function:{name:'desktop_action',arguments:JSON.stringify({action:'key',text:'ENTER',observation_id:'fixture',purpose:'测试',risk:'local'})}}]}:{content:'结果'};});
  f.engine.tools.desktop={action:async()=>{actions++;return {dispatchStatus:'returned'};}};
  f.dispatcher.protectInput('main',true);
  const desktop=await f.send({route:'spawn_new_task',requirements:'调整测试窗口',desktop:true},'desktop');
  await wait(()=>f.engine.list().some(t=>t.resourceWait));assert.equal(actions,0);
  await f.send({route:'spawn_new_task',requirements:'整理文件'},'files');await wait(()=>f.dispatcher.state.items[1].status==='completed');assert.equal(actions,0);
  f.dispatcher.protectInput('main',false);await wait(()=>f.dispatcher.state.items.find(i=>i.taskId===desktop.taskId).status==='completed');
  assert.equal(actions,1);assert.equal(calls,3);
});
test('AD10 restart preserves queued work and requires explicit resume, not outbox replay',async t=>{
  let calls=0;const f=await fixture(t,async()=>{calls++;return {content:'完成'};});
  f.dispatcher.protectInput('main',true);
  const d=await f.send({route:'spawn_new_task',requirements:'测试桌面',desktop:true},'recover');
  f.dispatcher.close();const restored=new WorkDispatcher({db:f.store.db,engine:f.engine,settings:f.settings});t.after(()=>restored.close());
  await new Promise(r=>setTimeout(r,30));assert.equal(calls,0);assert.equal(restored.task(d.taskId).status,'paused');
  restored.control({chatId:'main',taskId:d.taskId,action:'resume'});await wait(()=>calls===1);
  await wait(()=>restored.state.items[0].status==='completed');
});
test('AD03 failed predecessor blocks its dependent queue, and cross-chat targets are rejected',async t=>{
  assert.equal(explicitDispatch('另建一个新任务，先询问标题'),true);
  assert.equal(explicitDispatch('我会另建一个新任务'),false);
  const f=await fixture(t,async()=>{throw Error('model offline');});
  f.dispatcher.protectInput('main',true);
  const first=await f.send({route:'spawn_new_task',requirements:'第一项',desktop:true},'fail');
  await f.send({route:'enqueue_existing',taskId:first.taskId,requirements:'依赖第一项'},'dep');
  await assert.rejects(f.dispatcher.dispatch({route:'enqueue_existing',taskId:first.taskId,requirements:'跨聊天'},{chatId:'other',sourceId:'other'}),/聊天/);
  f.dispatcher.protectInput('main',false);await wait(()=>f.dispatcher.state.items[0].status==='failed');f.dispatcher.reconcile();
  assert.equal(f.dispatcher.state.items[1].status,'blocked');
});


test('SE01 early preparation is readonly, requires explicit source and adopts evidence once',async t=>{
  let calls=0;const f=await fixture(t,async(_m,tools)=>{calls++;assert.ok(!tools.some(t=>['write_file','run_command','desktop_action'].includes(t.function.name)));return {content:'已读取准备材料，待最终要求'};});
  const intent={route:'spawn_new_task',requirements:'读取资料',readOnly:true,preparation:true};
  await assert.rejects(f.dispatcher.dispatch(intent,{chatId:'main',sourceId:'quote',sourceText:'文稿里写先读资料，我继续说'}),/明确/);
  const first=await f.dispatcher.dispatch(intent,{chatId:'main',sourceId:'prep',sourceText:'先读资料，我继续说比较标准',inputSessionId:'input'});
  await wait(()=>f.dispatcher.state.preparations[0].status==='ready');
  assert.equal(calls,1);assert.equal(f.dispatcher.targets('main')[0].preparationId,first.id);
  const adopted=await f.send({route:'spawn_new_task',requirements:'正式整理',readOnly:true,preparationIds:[first.id]},'adopt');
  assert.equal(f.dispatcher.state.preparations[0].adoptedBy,adopted.workItemId);
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'重复消费',preparationIds:[first.id]},'again'),/失效/);
});

test('SE03 cancellation fences late prepared results and permission changes reject adoption',async t=>{
  let release;const f=await fixture(t,async()=>new Promise(r=>release=()=>r({content:'迟到旧结果'})));
  const first=await f.dispatcher.dispatch({route:'spawn_new_task',requirements:'先读取',readOnly:true,preparation:true},{chatId:'main',sourceId:'prep',sourceText:'先读资料，我继续说',inputSessionId:'input'});
  await wait(()=>release);f.dispatcher.invalidatePreparations('main','用户修改了目标');release();
  await wait(()=>!f.engine.active);assert.equal(f.dispatcher.state.preparations[0].status,'invalid');
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'整理',preparationIds:[first.id]},'adopt'),/失效/);
});

test('SE04 changed file fingerprints prevent reuse of prepared evidence',async t=>{
  let turn=0;const f=await fixture(t,async()=>++turn===1?{tool_calls:[{id:'read',type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'source.txt'})}}]}:{content:'读过文件'});
  await fs.writeFile(path.join(f.dir,'source.txt'),'original');
  const first=await f.dispatcher.dispatch({route:'spawn_new_task',requirements:'读取source.txt',readOnly:true,preparation:true},{chatId:'main',sourceId:'prep',sourceText:'先读source.txt，我继续说',inputSessionId:'input'});
  await wait(()=>f.dispatcher.state.preparations[0].status==='ready');assert.equal(f.dispatcher.state.preparations[0].files.length,1);
  await fs.writeFile(path.join(f.dir,'source.txt'),'changed');
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'正式整理',preparationIds:[first.id]},'adopt'),/文件已改变/);
  assert.equal(f.dispatcher.state.preparations[0].status,'invalid');
});


test('AD10 a chat switch during asynchronous preparation validation cannot persist a late task',async t=>{
  const f=await fixture(t,async()=>({content:'must not execute'}));let live=true;
  f.dispatcher.isLive=()=>live;
  f.dispatcher.validatePreparation=async()=>{await Promise.resolve();live=false;return {id:'p',workItemId:'none',status:'ready'};};
  await assert.rejects(f.send({route:'spawn_new_task',requirements:'消费准备',preparationIds:['p']},'late'),/聊天已切换/);
  assert.equal(f.dispatcher.state.tasks.length,0);assert.equal(f.engine.list().length,0);
});

test('same-task review accepts an existing agent identity without creating a new logical task',async t=>{
  const f=await fixture(t,async()=>({content:'核查完成'}));
  const first=await f.send({route:'spawn_new_task',requirements:'会议纪要'},'original');await wait(()=>f.dispatcher.state.items[0].status==='completed');
  const review=await f.send({route:'spawn_same_task',agentId:first.agentId,requirements:'只读核查会议纪要',readOnly:true},'review-by-agent');
  await wait(()=>f.dispatcher.state.items[1].status==='completed');
  assert.equal(review.taskId,first.taskId);assert.notEqual(review.agentId,first.agentId);assert.equal(f.dispatcher.state.tasks.length,1);
  assert.equal(f.dispatcher.agent(review.agentId).role,'reviewer');
});
