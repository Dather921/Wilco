import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {createServer} from '../../src/server.mjs';
import {validateSpecialPlan,bareCodexOpen} from '../../src/special-tasks.mjs';
import {explicitWorkContinuation} from '../../src/work-dispatcher.mjs';
const wait=async p=>{const end=Date.now()+8000;while(!p()){if(Date.now()>end)throw Error('special deadline');await new Promise(r=>setTimeout(r,10));}};
async function fixture(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-special-')),opened=[];let plan={kind:'ordinary'},calls=0,delay=null;const inputs=[];
 const app=await createServer({port:0,dataDir:path.join(directory,'data'),settings:()=>({workspace:directory,keywordEnabled:false,confirmTasks:true}),gateway:{next:async()=>({content:'done'})},
 specialTaskGateway:{next:async messages=>{inputs.push(JSON.parse(messages[1].content));calls++;if(delay)await delay;return {content:JSON.stringify(plan)};}},openCodexApp:()=>opened.push({application:'codex'}),openTaskPage:r=>opened.push({target:'talk',...r}),openAgentThread:r=>opened.push({target:'codex',...r})});
 t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const seed=await app.engine.create({goal:'报销对账工具'});await wait(()=>app.engine.get(seed.id).status==='review');
 const saved=app.engine.get(seed.id);saved.agentBackend='codex';saved.adapterState={threadId:'12345678-1234-1234-1234-123456789abc'};
 const chatId=app.sessions.activeId;
 const intent={route:'spawn_new_task',requirements:'打开报销对账工具任务',requestId:'nav-1'};
 const context={chatId,confirmed:true};
 return {app,opened,intent,context,seed,inputs,setPlan:p=>plan=p,calls:()=>calls,setDelay:p=>delay=p};
}
const nav=(query='报销对账工具',target='talk',work=null)=>({kind:'special',actions:[{tool:'open_task',query,target}],work});

test('opening a page and continuing work cannot be swallowed by a pure-navigation classification',async t=>{
 const f=await fixture(t);f.setPlan({kind:'ordinary'});
 const first=await f.app.dispatcher.dispatch({...f.intent,requirements:'活动排期任务',requestId:'continue-seed'},f.context);
 await wait(()=>f.app.dispatcher.state.items.at(-1).status==='completed');
 f.setPlan({kind:'special',actions:[{tool:'open_task',taskId:first.taskId,target:'talk'}],work:null});
 const intent={route:'enqueue_existing',taskId:first.taskId,agentId:first.agentId,requirements:'活动排期任务，用浏览器打开那个页面，继续做。',requestId:'continue-real-wording'};
 const receipt=await f.app.dispatcher.dispatch(intent,f.context);
 assert.equal(receipt.taskId,first.taskId);assert.equal(receipt.agentId,first.agentId);assert.ok(receipt.workItemId);
 assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.tasks.length,1);assert.equal(f.app.dispatcher.state.items.length,2);
 assert.equal(f.app.dispatcher.state.items.at(-1).requirements,intent.requirements);
 await f.app.dispatcher.dispatch(intent,f.context);assert.equal(f.app.dispatcher.state.items.length,2);
});

test('continuation guard ignores negation and quoted labels, but unresolved execution needs clarification',async t=>{
 for(const text of ['打开任务详情，不要继续做。','打开标着“继续做”的按钮。','只打开任务页面。'])assert.equal(explicitWorkContinuation(text),false);
 for(const text of ['继续做。','打开页面，然后继续执行。','活动排期任务，用浏览器打开那个页面，继续做。'])assert.equal(explicitWorkContinuation(text),true);
 const f=await fixture(t);f.setPlan(nav());
 await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requirements:'打开任务页面，然后继续做。'},f.context),e=>e.specialClarification===true);
 assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.items.length,0);
});

test('cleanup follow-up repairs an erroneous new-task route without creating another logical task or agent',async t=>{
 const f=await fixture(t);f.setPlan({kind:'ordinary'});
 const first=await f.app.dispatcher.dispatch({...f.intent,requirements:'制作报销CLI，生成Markdown',requestId:'cleanup-seed'},f.context);
 await wait(()=>f.app.dispatcher.state.items.at(-1).status==='completed');
 f.setPlan({kind:'ordinary',taskId:first.taskId});
 const requirements='刚才那个写CLI做报销，把写的代码和生成的Markdown文件删除，恢复原状';
 const next=await f.app.dispatcher.dispatch({...f.intent,requirements,requestId:'cleanup-followup'},f.context);
 assert.equal(next.taskId,first.taskId);assert.equal(next.agentId,first.agentId);
 assert.equal(f.app.dispatcher.state.tasks.length,1);assert.equal(f.app.dispatcher.state.agents.length,1);
 assert.equal(f.app.dispatcher.state.items.at(-1).requirements,requirements);
 assert.ok(f.inputs.at(-1).workTargets.some(t=>t.taskId===first.taskId&&t.recentWork.length));
 const count=f.app.dispatcher.state.items.length;
 await f.app.dispatcher.dispatch({...f.intent,requirements,requestId:'cleanup-followup'},f.context);
 assert.equal(f.app.dispatcher.state.items.length,count);
});

test('unresolved cleanup fails before new work; explicit independent cleanup remains independent',async t=>{
 const f=await fixture(t);const requirements='把之前任务写的CLI代码删除，恢复原状';
 for(const plan of [{kind:'ordinary'},{kind:'clarification',question:'要清理哪项原任务？'}]){
  f.setPlan(plan);await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requirements,requestId:'unresolved-'+f.calls()},f.context),e=>e.specialClarification===true);
 }
 assert.equal(f.app.dispatcher.state.items.length,0);
 f.setPlan({kind:'ordinary'});
 await f.app.dispatcher.dispatch({...f.intent,requirements:'新开独立任务，清理之前任务写的CLI代码，恢复原状',requestId:'explicit-independent'},f.context);
 assert.equal(f.app.dispatcher.state.tasks.length,1);
});

test('ordinary follow-up identity must be a current-chat logical target and cannot replace an explicit target',()=>{
 const workTargets=[{taskId:'original'}];
 assert.deepEqual(validateSpecialPlan({kind:'ordinary',taskId:'original'},{workTargets}),{kind:'ordinary',taskId:'original'});
 for(const taskId of ['invented',null,42])assert.throws(()=>validateSpecialPlan({kind:'ordinary',taskId},{workTargets}));
 assert.throws(()=>validateSpecialPlan({kind:'ordinary',taskId:'original'},{workTargets,providedTaskId:'different'}));
});

test('classifier cannot attach independent or unrelated work to an existing task',async t=>{
 const f=await fixture(t);f.setPlan({kind:'ordinary'});
 const original=await f.app.dispatcher.dispatch({...f.intent,requirements:'报销CLI',requestId:'association-seed'},f.context);
 await wait(()=>f.app.dispatcher.state.items.at(-1).status==='completed');
 f.setPlan({kind:'ordinary',taskId:original.taskId});
 for(const [index,requirements] of ['新开一个独立任务，清理之前CLI生成的代码','制作天气查询CLI'].entries()){
  const receipt=await f.app.dispatcher.dispatch({...f.intent,requirements,requestId:'independent-'+index},f.context);
  assert.notEqual(receipt.taskId,original.taskId);await wait(()=>f.app.dispatcher.state.items.at(-1).status==='completed');
 }
 assert.equal(f.app.dispatcher.state.tasks.length,3);
});
test('pure navigation consumes no business instances; confirmation, idempotence and thread target enforced',async t=>{
 const f=await fixture(t);f.setPlan(nav());
 await assert.rejects(f.app.dispatcher.dispatch(f.intent,{...f.context,confirmed:false}),/确认/);assert.equal(f.calls(),0);
 const receipt=await f.app.dispatcher.dispatch(f.intent,f.context);assert.equal(receipt.kind,'special');assert.equal(receipt.workItemId,undefined);
 assert.equal(f.opened[0].id,'exec_'+f.seed.id);assert.equal(f.app.engine.list().length,1);assert.equal(f.app.dispatcher.state.tasks.length,0);assert.equal(f.app.dispatcher.state.agents.length,0);
 assert.deepEqual(await f.app.dispatcher.dispatch(f.intent,f.context),receipt);assert.equal(f.calls(),1);assert.equal(f.opened.length,1);
 await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requirements:'different'},f.context),/同一派发/);
 f.setPlan(nav('报销对账工具','codex'));await f.app.dispatcher.dispatch({...f.intent,requestId:'nav-2',requirements:'在Codex里打开报销对账工具任务'},f.context);assert.equal(f.opened[1].threadId,'12345678-1234-1234-1234-123456789abc');
});
test('mixed navigation dispatches only residual work and normal requests are untouched',async t=>{
 const f=await fixture(t);const work='新增compare命令，保留原文件，预算850。';f.setPlan(nav('报销对账工具','talk',{requirements:work,taskId:null}));
 const receipt=await f.app.dispatcher.dispatch({...f.intent,requirements:'打开报销对账工具，再新增compare命令，保留原文件，预算850。'},f.context);
 assert.equal(f.opened.length,1);assert.equal(f.app.dispatcher.state.items.length,1);assert.equal(f.app.dispatcher.state.items[0].requirements,work);assert.equal(receipt.special.length,1);
 f.setPlan({kind:'ordinary'});await f.app.dispatcher.dispatch({...f.intent,requestId:'ordinary',requirements:'编写一个CSV解析器，禁止修改输入文件',shell:false,readOnly:true},f.context);
 assert.equal(f.app.dispatcher.state.items[1].requirements,'编写一个CSV解析器，禁止修改输入文件');assert.equal(f.app.dispatcher.state.agents[1].role,'researcher');assert.equal(f.opened.length,1);
});
test('ambiguous or missing targets and missing threads create no work or navigation',async t=>{
 const f=await fixture(t);const second=await f.app.engine.create({goal:'报销对账工具第二版'});await wait(()=>f.app.engine.get(second.id).status==='review');
 for(const [query,target] of [['报销','talk'],['不存在','talk'],['报销对账工具第二版','codex'],['','talk']]){
 f.setPlan(nav(query,target));await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requestId:query+target,requirements:target==='codex'?'在Codex里打开'+query+'任务':f.intent.requirements},f.context));}
 assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.items.length,0);
});
test('late classification after chat switch cannot open or start; malformed output fails closed',async t=>{
 const f=await fixture(t);let release;f.setDelay(new Promise(r=>release=r));f.setPlan(nav());const pending=f.app.dispatcher.dispatch(f.intent,f.context);
 await wait(()=>f.calls()===1);f.app.dispatcher.isLive=()=>false;release();await assert.rejects(pending,/聊天/);assert.equal(f.opened.length,0);
 f.app.dispatcher.isLive=()=>true;f.setDelay(null);f.setPlan({kind:'special',actions:[{tool:'run_command',command:'oops'}],work:null});await assert.rejects(f.app.dispatcher.dispatch(f.intent,f.context),/分类/);
 assert.equal(f.app.dispatcher.state.items.length,0);
});
test('opening failures are not acknowledged as success; explicit retry can recover',async t=>{
 const f=await fixture(t);f.setPlan(nav());let attempts=0;f.app.dispatcher.specialTasks.tools.set('open_task',()=>({taskId:'fixture',target:'talk',run:()=>{attempts++;if(attempts===1)throw Error('desktop unavailable');}}));
 await assert.rejects(f.app.dispatcher.dispatch(f.intent,f.context),/desktop unavailable/);assert.equal(f.app.dispatcher.state.specialOperations[0].receipt,undefined);
 assert.equal((await f.app.dispatcher.dispatch(f.intent,f.context)).kind,'special');assert.equal(attempts,2);assert.equal(f.calls(),1);
});
test('classifier schema rejects invented identities, URLs, extra properties and missing residual fields',()=>{
 for(const plan of [{kind:'ordinary',actions:[]},nav('x','https://bad'),{...nav(),work:undefined},{...nav(),actions:[{tool:'open_task',target:'talk',taskId:'invented'}]}, {...nav(),work:{requirements:'',taskId:null}}])assert.throws(()=>validateSpecialPlan(plan));
});
test('completed navigation is durable across restart, without automatic replay or reclassification',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-special-restart-'));let opens=0,calls=0,app;
 const options={port:0,dataDir:directory,settings:()=>({workspace:directory,confirmTasks:true}),gateway:{next:async()=>({content:'done'})},specialTaskGateway:{next:async()=>{calls++;return {content:JSON.stringify(nav())};}},openTaskPage:()=>opens++};
 t.after(async()=>{await app?.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 app=await createServer(options);const task=await app.engine.create({goal:'报销对账工具'});await wait(()=>app.engine.get(task.id).status==='review');
 const intent={route:'spawn_new_task',requirements:'打开报销对账工具任务',requestId:'persistent-navigation'},context={chatId:'main',confirmed:true};
 const receipt=await app.dispatcher.dispatch(intent,context);await app.close();app=null;
 app=await createServer(options);assert.equal(opens,1);assert.equal(calls,1);assert.equal(app.dispatcher.state.items.length,0);
 assert.deepEqual(await app.dispatcher.dispatch(intent,context),receipt);assert.equal(opens,1);assert.equal(calls,1);
});
test('mixed follow-up keeps the original logical task and pure navigation bypasses a busy engine',async t=>{
 const f=await fixture(t);f.setPlan({kind:'ordinary'});
 const first=await f.app.dispatcher.dispatch({...f.intent,requestId:'seed-logical',requirements:'独立编码任务'},f.context);await wait(()=>f.app.dispatcher.state.items[0].status==='completed');
 const create=f.app.engine.create;f.app.engine.create=()=>{throw Error('engine slot must not be used');};f.setPlan(nav());
 await f.app.dispatcher.dispatch({...f.intent,requestId:'while-busy'},f.context);assert.equal(f.opened.length,1);f.app.engine.create=create;
 f.setPlan(nav('报销对账工具','talk',{requirements:'新增compare，保留CSV，预算850',taskId:first.taskId}));
 const next=await f.app.dispatcher.dispatch({route:'enqueue_existing',taskId:first.taskId,requirements:'打开报销对账工具任务，然后继续新增compare，保留CSV，预算850',requestId:'follow-up'},f.context);
 assert.equal(next.taskId,first.taskId);assert.equal(f.app.dispatcher.state.tasks.length,1);assert.doesNotMatch(f.app.dispatcher.state.items.at(-1).requirements,/打开/);
});
test('new Codex work opens its own thread after creation; the material folder is never looked up as a task',async t=>{
 const f=await fixture(t);let release,started=false;
 f.app.engine.adapters.backends.set('codex',{async run(a){started=true;await new Promise(r=>release=r);a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});return {result:'new work result'};}});
 f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex'}],work:{requirements:'读取桌面季度报销材料，做报销CLI并实际运行。',taskId:null}});
 const intent={route:'spawn_new_task',agentBackend:'codex',requirements:'读取桌面季度报销材料，做报销CLI并实际运行，同时打开对应Codex任务页面。',constraints:['CLI，不是CRI'],requestId:'current-work'};
 const receipt=await f.app.dispatcher.dispatch(intent,f.context);await wait(()=>started);
 assert.equal(f.opened.length,0);assert.equal(receipt.special[0].pending,true);assert.equal(f.app.dispatcher.state.items.length,1);assert.match(f.app.dispatcher.state.items[0].requirements,/CLI，不是CRI/);
 release();await wait(()=>f.app.dispatcher.state.items[0].status==='completed'&&f.opened.length===1);assert.equal(f.opened[0].threadId,'87654321-4321-4321-4321-cba987654321');assert.equal(f.app.dispatcher.state.tasks.length,1);
 await f.app.dispatcher.dispatch(intent,f.context);assert.equal(f.opened.length,1);assert.equal(f.app.dispatcher.state.items.length,1);
});
test('mixed navigation lookup or opening failures do not veto normal work',async t=>{
 const f=await fixture(t);f.setPlan(nav('不存在的资料目录','talk',{requirements:'编写报销CLI，保留原CSV',taskId:null}));
 const receipt=await f.app.dispatcher.dispatch({...f.intent,requestId:'missing-nav-work'},f.context);assert.ok(receipt.workItemId);assert.equal(f.app.dispatcher.state.items.length,1);assert.equal(receipt.special[0].requested,false);assert.match(receipt.special[0].error,/没有找到/);assert.equal(f.opened.length,0);
 f.app.dispatcher.specialTasks.tools.set('open_task',()=>({target:'talk',run:()=>{throw Error('desktop callback failed');}}));
 f.setPlan(nav('报销对账工具','talk',{requirements:'继续生成CLI报告',taskId:null}));const second=await f.app.dispatcher.dispatch({...f.intent,requestId:'failed-nav-work'},f.context);assert.ok(second.workItemId);assert.match(second.special[0].error,/desktop callback failed/);assert.equal(f.app.dispatcher.state.items.length,2);
});
test('new Talk work opens the exact resulting detail and Pi cannot acquire a nonexistent Codex thread',async t=>{
 const f=await fixture(t);const work={requirements:'创建报销报告',taskId:null};f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'talk'}],work});
 const receipt=await f.app.dispatcher.dispatch({...f.intent,requestId:'talk-work'},f.context);assert.equal(f.opened[0].id,'logical_'+receipt.taskId);assert.equal(f.app.dispatcher.state.items.length,1);
 f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex'}],work});const second=await f.app.dispatcher.dispatch({...f.intent,requestId:'pi-work',agentBackend:'pi',requirements:'创建报销报告并打开对应Codex任务'},f.context);assert.ok(second.workItemId);assert.equal(second.special[0].pending,undefined);assert.match(second.special[0].error,/Pi/);assert.equal(f.opened.length,1);
 assert.throws(()=>validateSpecialPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex',query:'folder'}],work}));
 assert.throws(()=>validateSpecialPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex'}],work:null}));
});


test('split completion navigation binds the trusted predecessor, waits completion and creates no second business',async t=>{
 const f=await fixture(t);let release,started=false;
 f.app.engine.adapters.backends.set('codex',{async run(a){a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});started=true;await new Promise(r=>release=r);return {result:'reimbursement done'};}});
 f.setPlan({kind:'ordinary'});const first=await f.app.dispatcher.dispatch({route:'spawn_new_task',agentBackend:'codex',requirements:'读取甲报销CSV，编写对账CLI和测试',requestId:'reconcile'},f.context);await wait(()=>started);
 const action={tool:'open_task',subject:'dependency',workItemId:first.workItemId,target:'codex',when:'completed'};
 f.setPlan({kind:'special',actions:[action],work:null});const intent={route:'spawn_new_task',requirements:'完成之后再在Codex里打开这个任务让我查看。',dependencyIds:[first.workItemId],requestId:'after-reconcile'};
 const receipt=await f.app.dispatcher.dispatch(intent,f.context);assert.equal(receipt.kind,'special');assert.equal(receipt.workItemId,undefined);
 assert.equal(f.inputs.at(-1).navigationDependencies[0].taskId,first.taskId);assert.match(f.inputs.at(-1).navigationDependencies[0].requirements,/报销CSV/);
 await f.app.dispatcher.flushNavigation();assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.items.length,1);assert.equal(f.app.dispatcher.state.agents.length,1);
 release();await wait(()=>f.opened.length===1);assert.equal(f.opened[0].threadId,'87654321-4321-4321-4321-cba987654321');
 await f.app.dispatcher.dispatch(intent,f.context);await f.app.dispatcher.flushNavigation();assert.equal(f.opened.length,1);assert.equal(f.app.dispatcher.state.tasks.length,1);
});

test('mixed completion navigation respects recording protection and never opens on thread readiness alone',async t=>{
 const f=await fixture(t);let release,started=false;
 f.app.engine.adapters.backends.set('codex',{async run(a){a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});started=true;await new Promise(r=>release=r);return {result:'done'};}});
 f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex',when:'completed'}],work:{requirements:'编写报销CLI并测试',taskId:null}});
 const receipt=await f.app.dispatcher.dispatch({...f.intent,requestId:'mixed-after',agentBackend:'codex',requirements:'编写报销CLI并测试，完成后打开对应Codex任务'},f.context);await wait(()=>started);
 assert.notEqual(f.app.dispatcher.state.items[0].openAgent,true);
 await f.app.dispatcher.flushNavigation();assert.equal(f.opened.length,0);f.app.dispatcher.protectInput(f.context.chatId,true);release();await wait(()=>f.app.dispatcher.state.items[0].status==='completed');
 await f.app.dispatcher.flushNavigation();assert.equal(f.opened.length,0);f.app.dispatcher.protectInput(f.context.chatId,false);await wait(()=>f.opened.length===1);assert.equal(receipt.taskId,f.app.dispatcher.state.tasks[0].id);
});

test('failed predecessor and switched chat cancel deferred navigation without new execution',async t=>{
 for(const scenario of ['failure','switch','stop']){
 const f=await fixture(t);let release,started=false;
 f.app.engine.adapters.backends.set('codex',{async run(a){started=true;await new Promise(r=>release=r);if(scenario==='failure')throw Error('fixture failed');a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});return {result:'done'};}});
 f.setPlan({kind:'ordinary'});const first=await f.app.dispatcher.dispatch({...f.intent,requestId:'base-'+scenario,agentBackend:'codex'},f.context);await wait(()=>started);
 f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'dependency',workItemId:first.workItemId,target:'codex',when:'completed'}],work:null});
 await f.app.dispatcher.dispatch({...f.intent,requestId:'nav-'+scenario,requirements:'完成后在Codex里打开这个任务',dependencyIds:[first.workItemId]},f.context);
 if(scenario==='switch')f.app.dispatcher.isLive=()=>false;if(scenario==='stop')f.app.dispatcher.stopNavigation();release();await wait(()=>['completed','failed'].includes(f.app.dispatcher.state.items[0].status));
 await f.app.dispatcher.flushNavigation();assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.items.length,1);assert.ok(['failed','cancelled'].includes(f.app.dispatcher.state.specialOperations.at(-1).navigation[0].status));
 }
});

test('dependency identity is constrained and cross-chat dependencies never reach classifier',async t=>{
 const plan={kind:'special',actions:[{tool:'open_task',subject:'dependency',workItemId:'trusted',target:'codex',when:'completed'}],work:null};
 assert.throws(()=>validateSpecialPlan(plan));assert.doesNotThrow(()=>validateSpecialPlan(plan,{navigationDependencies:[{workItemId:'trusted'}]}));
 const f=await fixture(t);f.setPlan({kind:'ordinary'});const first=await f.app.dispatcher.dispatch({...f.intent,requestId:'original'},f.context);const count=f.calls();f.app.dispatcher.isLive=()=>true;
 await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requestId:'cross',dependencyIds:[first.workItemId]},{...f.context,chatId:'other'}),/依赖/);assert.equal(f.calls(),count);
});


test('restart fences waiting completion navigation and an explicit fresh request may open the completed original',async t=>{
 const f=await fixture(t);let release,started=false;
 f.app.engine.adapters.backends.set('codex',{async run(a){a.event('adapter_state',{threadId:'87654321-4321-4321-4321-cba987654321'});started=true;await new Promise(r=>release=r);return {result:'done'};}});
 f.setPlan({kind:'ordinary'});const first=await f.app.dispatcher.dispatch({...f.intent,requestId:'restart-base',agentBackend:'codex'},f.context);await wait(()=>started);
 const plan={kind:'special',actions:[{tool:'open_task',subject:'dependency',workItemId:first.workItemId,target:'codex',when:'completed'}],work:null};f.setPlan(plan);
 await f.app.dispatcher.dispatch({...f.intent,requestId:'restart-nav',requirements:'完成后在Codex里打开这个任务',dependencyIds:[first.workItemId]},f.context);
 const {WorkDispatcher}=await import('../../src/work-dispatcher.mjs');const old=f.app.dispatcher;old.stopNavigation();
 // Simulate a crash snapshot, before graceful shutdown could persist cancellation.
 const saved=JSON.parse(f.app.store.db.prepare('SELECT body FROM workbench_dispatch WHERE id=1').get().body);saved.specialOperations.at(-1).navigation[0].status='waiting';f.app.store.db.prepare('UPDATE workbench_dispatch SET body=? WHERE id=1').run(JSON.stringify(saved));
 const restored=new WorkDispatcher({db:f.app.store.db,engine:f.app.engine,settings:old.settings,specialTasks:old.specialTasks});t.after(()=>restored.close());
 assert.equal(restored.state.specialOperations.at(-1).navigation[0].status,'interrupted');release();await wait(()=>old.state.items[0].status==='completed');await restored.flushNavigation();assert.equal(f.opened.length,0);
 // Resume navigation only through a fresh explicit request, after actual completion.
 old.navigationSuspended=false;await old.dispatch({...f.intent,requestId:'fresh-nav',requirements:'完成后在Codex里打开这个任务',dependencyIds:[first.workItemId]},f.context);await old.flushNavigation();assert.equal(f.opened.length,1);
});


test('local removal routes no business work, preserves files and history, and ordinary misclassification fails closed',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.app.dataDir,'retained.txt'),'retain me');
 f.setPlan({kind:'ordinary'});const before=f.app.engine.list().length;
 await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requestId:'bad-delete',requirements:'删除当前任务列表里的报销对账任务'},f.context),/不会交给Codex/);assert.equal(f.app.engine.list().length,before);
 f.setPlan({kind:'special',actions:[{tool:'remove_task',query:'报销对账工具',target:'talk'}],work:null});
 const intent={...f.intent,requestId:'remove-record',requirements:'删除当前任务列表里的报销对账工具任务'};const receipt=await f.app.dispatcher.dispatch(intent,f.context);assert.equal(receipt.kind,'special');assert.equal(receipt.special[0].removed,true);assert.equal(f.app.engine.list().length,before);assert.ok(f.app.engine.get(f.seed.id).deletedAt);
 const response=await fetch(f.app.origin+'/api/library/tasks',{headers:{'x-vwa-token':f.app.token}});assert.equal((await response.json()).total,0);assert.equal(await fs.readFile(path.join(f.app.dataDir,'retained.txt'),'utf8'),'retain me');assert.equal(f.opened.length,0);
 assert.throws(()=>f.app.engine.control(f.seed.id,'resume'),/已移除/);assert.deepEqual(await f.app.dispatcher.dispatch(intent,f.context),receipt);assert.ok(JSON.parse(f.app.store.db.prepare('SELECT body FROM tasks WHERE id=?').get(f.seed.id).body).deletedAt);
});

test('record removal preflights every target and never removes running or cross-context work',async t=>{
 const f=await fixture(t);f.setPlan({kind:'ordinary'});const first=await f.app.dispatcher.dispatch({...f.intent,requestId:'logical-removal',requirements:'可移除的历史记录'},f.context);await wait(()=>f.app.dispatcher.state.items[0].status==='completed');
 const call=async(body,id='logical_'+first.taskId)=>{const response=await fetch(f.app.origin+'/api/library/tasks/'+id+'/remove',{method:'POST',headers:{'x-vwa-token':f.app.token,'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
 assert.notEqual((await call({})).status,200);assert.equal(f.app.dispatcher.task(first.taskId).deletedAt,undefined);
 f.setPlan({kind:'special',actions:[{tool:'remove_task',query:'可移除的历史记录',target:'talk'},{tool:'remove_task',query:'不存在',target:'talk'}],work:null});await assert.rejects(f.app.dispatcher.dispatch({...f.intent,requestId:'two-removals',requirements:'删除当前任务列表里的这两个任务'},f.context),/没有找到/);assert.equal(f.app.dispatcher.task(first.taskId).deletedAt,undefined);
 const execution=f.app.engine.get(f.app.dispatcher.state.items[0].executionId);execution.status='running';assert.notEqual((await call({confirmed:true})).status,200);execution.status='review';
 assert.equal((await call({confirmed:true})).status,200);assert.ok(f.app.dispatcher.task(first.taskId).deletedAt);assert.equal(f.app.dispatcher.targets(f.context.chatId).length,0);
 const r=await fetch(f.app.origin+'/api/library/tasks',{headers:{'x-vwa-token':f.app.token}});assert.equal((await r.json()).total,1);assert.equal(f.app.engine.list().length,2);
});


test('opening the generated webpage cannot acquire a Codex navigation action from the classifier',async t=>{
 const f=await fixture(t);f.setPlan({kind:'special',actions:[{tool:'open_task',subject:'work',target:'codex'}],work:{requirements:'在现有对账任务基础上制作网页；完成后打开该网页。',taskId:null}});
 const request='在现有对账任务的基础上，再做一个网页展示对账效果，做好后打开网页。';await f.app.dispatcher.dispatch({...f.intent,requirements:request,requestId:'webpage'},f.context);
 assert.equal(f.opened.length,0);assert.equal(f.app.dispatcher.state.items.length,1);assert.equal(f.app.dispatcher.state.items[0].requirements,request);assert.notEqual(f.app.dispatcher.state.items[0].openAgent,true);
});


test('opening Codex itself is a local special task with zero model calls or business instances',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-open-app-'));let opens=0,modelCalls=0;
 const app=await createServer({port:0,dataDir:directory,settings:()=>({workspace:directory,confirmTasks:true}),gateway:{next:async()=>{throw Error('business must not run');}},specialTaskGateway:{next:async()=>{modelCalls++;throw Error('classifier must not run');}},openCodexApp:async()=>{opens++;}});
 t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const intent={route:'spawn_new_task',requirements:'打开Codex。',desktop:true,requestId:'open-app'},context={chatId:'main',confirmed:true};
 await assert.rejects(app.dispatcher.dispatch(intent,{...context,confirmed:false}),/确认/);assert.equal(opens,0);
 const receipt=await app.dispatcher.dispatch(intent,context);assert.equal(receipt.kind,'special');assert.equal(receipt.workItemId,undefined);assert.equal(receipt.message,'已请求打开Codex应用。');assert.equal(opens,1);assert.equal(modelCalls,0);assert.equal(app.engine.list().length,0);assert.equal(app.dispatcher.state.tasks.length,0);assert.equal(app.dispatcher.state.agents.length,0);
 assert.deepEqual(await app.dispatcher.dispatch(intent,context),receipt);assert.equal(opens,1);
});

test('application-only recognition excludes quoted, negated, conditional and development requests',()=>{
 for(const text of ['打开Codex。','请帮我打开 Code X 桌面版。','启动codex','现在唤起Codex窗口让我看一下'])assert.equal(bareCodexOpen(text),true,text);
 for(const text of ['不要打开Codex','如果完成就打开Codex','他说打开Codex','写一个打开Codex的按钮','打开Codex对应的报销任务','打开网页','打开Codex然后编写代码'])assert.equal(bareCodexOpen(text),false,text);
 for(const action of [{tool:'open_codex',target:'codex',taskId:'invented'},{tool:'open_codex',target:'codex',query:'task'},{tool:'open_codex',target:'codex',when:'completed'},{tool:'open_codex',target:'talk'}])assert.throws(()=>validateSpecialPlan({kind:'special',actions:[action],work:null}));
});

test('local application launch failure never falls through into a business task',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-open-app-fail-'));const app=await createServer({port:0,dataDir:directory,settings:()=>({workspace:directory,confirmTasks:true}),openCodexApp:async()=>{throw Error('desktop unavailable');}});
 t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 await assert.rejects(app.dispatcher.dispatch({route:'spawn_new_task',requirements:'打开Codex',requestId:'unavailable'},{chatId:'main',confirmed:true}),/desktop unavailable/);assert.equal(app.engine.list().length,0);assert.equal(app.dispatcher.state.items.length,0);
});


test('a mixed explicit app-first request splits locally, while a button-development request cannot launch the app',async t=>{
 const f=await fixture(t);f.setPlan({kind:'special',actions:[{tool:'open_codex',target:'codex'}],work:{requirements:'编写CSV工具',taskId:null}});
 await f.app.dispatcher.dispatch({...f.intent,requirements:'打开Codex，然后编写CSV工具',requestId:'app-and-work'},f.context);assert.equal(f.opened.length,1);assert.equal(f.app.dispatcher.state.items.length,1);assert.equal(f.app.dispatcher.state.items[0].requirements,'编写CSV工具');
 const request='实现一个按钮，文字为打开Codex。';await f.app.dispatcher.dispatch({...f.intent,requirements:request,requestId:'button-work'},f.context);assert.equal(f.opened.length,1);assert.equal(f.app.dispatcher.state.items[1].requirements,request);
});
