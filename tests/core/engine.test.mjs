import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../src/store.mjs';
import { Engine } from '../../src/engine.mjs';
import { Tools, hash, resolveSafe, runCommand } from '../../src/tools.mjs';

const call = (name, args, id='c1') => ({ role:'assistant',content:null,tool_calls:[{id,type:'function',function:{name,arguments:JSON.stringify(args)}}] });
const done = {role:'assistant',content:'已执行，请核对结果。'};
async function until(fn, timeout=3000) { const end=Date.now()+timeout;while(!fn()){if(Date.now()>end)throw new Error('condition timed out');await new Promise(r=>setTimeout(r,5));} }
async function fixture(t, gateway, toolInstance=new Tools()) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vwa-test-'));
  const store=new Store(path.join(dir,'state.sqlite'));
  const settings=()=>({workspace:dir,maxSteps:6,apiKey:'test-secret'});
  const engine=new Engine({store,gateway,tools:toolInstance,settings});
  t.after(async()=>{await engine.shutdown();store.close();assert.ok(dir.startsWith(path.join(os.tmpdir(),'vwa-test-')));await fs.rm(dir,{recursive:true,force:true});});
  return {dir,store,engine,settings};
}

test('repeated route lookup failures end with one evidence-only reply and no extra command',async t=>{
  let requests=0,actual=0;
  const f=await fixture(t,{next:async(messages,tools)=>{
    requests++;
    if(requests===6){
      assert.deepEqual(tools,[]);
      assert.match(JSON.stringify(messages),/天津站已核实/);
      return {content:'天津站已核实；目的地和打车时间未核实。',tool_calls:call('run_command',{command:'fixture'}).tool_calls};
    }
    return requests<=2?call('web_fetch',{url:'https://example.invalid/'+requests},'f'+requests):call('run_command',{command:'fixture'},'r'+requests);
  }},{execute:async name=>{actual++;return name==='web_fetch'?{error:'fixture refused'}:{stdout:'天津站已核实'};}});
  const task=await f.engine.create({goal:'查天津站出发的路线和打车时间',shell:true});
  await until(()=>f.engine.get(task.id).status==='review');
  assert.equal(requests,6);assert.equal(actual,5);
  assert.match(f.engine.get(task.id).result,/打车时间未核实/);
  assert.equal(f.store.events(task.id).filter(e=>e.kind==='lookup_budget').length,1);
});

test('real file write and read evidence end in review, not automatic success',async t=>{
  let round=0;
  const f=await fixture(t,{next:async()=>[call('write_file',{path:'hello.txt',content:'你好'}),call('read_file',{path:'hello.txt'},'c2'),done][round++]});
  const task=await f.engine.create({goal:'创建 hello.txt'});await until(()=>f.engine.get(task.id).status==='review');
  assert.equal(await fs.readFile(path.join(f.dir,'hello.txt'),'utf8'),'你好');
  const results=f.store.events(task.id).filter(e=>e.kind==='tool_end');assert.equal(results[0].result.verified,true);
  f.engine.control(task.id,'accept');assert.equal(f.engine.get(task.id).status,'succeeded');
});
test('workspace boundary prevents path traversal and stale file overwrite',async t=>{
  const f=await fixture(t,{next:async()=>done});
  await assert.rejects(resolveSafe(f.dir,'../secret'),/超出/);
  await assert.rejects(resolveSafe(f.dir,'.env'),/凭据/);
  const ctx={task:{workspace:f.dir},guard(){}};
  await fs.writeFile(path.join(f.dir,'notes.txt'),'user changed it');
  await assert.rejects(f.engine.tools.execute('write_file',{path:'notes.txt',content:'overwrite',expected_hash:hash('old')},ctx),/变化/);
  assert.equal(await fs.readFile(path.join(f.dir,'notes.txt'),'utf8'),'user changed it');
});
test('duplicate create requests share one task, conflicting payload is rejected',async t=>{
  const f=await fixture(t,{next:async()=>done});
  const input={goal:'one task',requestId:'client-test-id'};
  const [a,b]=await Promise.all([f.engine.create(input),f.engine.create(input)]);
  assert.equal(a.id,b.id);assert.equal(f.engine.list().length,1);
  await assert.rejects(f.engine.create({...input,goal:'different task'}),/不同任务/);
});
test('symlink/junction cannot escape workspace',async t=>{
  const f=await fixture(t,{next:async()=>done});
  const outside=await fs.mkdtemp(path.join(os.tmpdir(),'vwa-outside-'));
  t.after(()=>fs.rm(outside,{recursive:true,force:true}));
  await fs.symlink(outside,path.join(f.dir,'link'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(resolveSafe(f.dir,'link/file.txt'),/符号链接/);
});
test('pause waits for in-flight tool; old run cannot dispatch next action',async t=>{
  let release, executed=0;
  const blocker=new Promise(r=>release=r);
  const toolInstance={execute:async()=>{executed++;await blocker;return {ok:true};}};
  const f=await fixture(t,{next:async()=>({content:null,tool_calls:[...call('list_files',{}).tool_calls,...call('list_files',{},'c2').tool_calls]})},toolInstance);
  const task=await f.engine.create({goal:'two tools'});await until(()=>executed===1);
  f.engine.control(task.id,'pause');assert.equal(f.engine.get(task.id).status,'pausing');
  release();await until(()=>f.engine.get(task.id).status==='paused');assert.equal(executed,1);
});
test('revise cancels old generation and next request carries new constraint',async t=>{
  let attempts=0, captured=[];
  const f=await fixture(t,{next:async(messages,tools,signal)=>{
    captured.push(messages);attempts++;
    if(attempts===1)return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('abort','AbortError')),{once:true}));
    return done;
  }});
  const task=await f.engine.create({goal:'do work'});await until(()=>attempts===1);
  f.engine.control(task.id,'revise','不要升级依赖');await until(()=>f.engine.get(task.id).status==='review');
  assert.ok(JSON.stringify(captured[1]).includes('不要升级依赖'));assert.equal(f.engine.get(task.id).version,2);
});
test('cancel waiting question invalidates later approval',async t=>{
  const f=await fixture(t,{next:async()=>call('ask_user',{question:'Which file?'})});
  const task=await f.engine.create({goal:'ask'});await until(()=>f.engine.get(task.id).pending);
  const q=f.engine.get(task.id).pending.id;f.engine.control(task.id,'cancel');
  await until(()=>f.engine.get(task.id).status==='cancelled');assert.throws(()=>f.engine.answer(task.id,q,'yes',true),/过期/);
});
test('approval can be answered as soon as the question event is emitted',async t=>{
  let turns=0;const f=await fixture(t,{next:async()=>turns++===0?call('ask_user',{question:'name?'}):done});
  f.engine.on('event',e=>{if(e.kind==='question')f.engine.answer(e.taskId,e.questionId,'Ada',false);});
  const task=await f.engine.create({goal:'ask'});await until(()=>f.engine.get(task.id).status==='review');
  assert.ok(f.engine.get(task.id).piMessages.some(m=>m.role==='toolResult'&&JSON.stringify(m.content).includes('Ada')));
});
test('gateway error is persisted and secret redacted without crashing task manager',async t=>{
  const f=await fixture(t,{next:async()=>{throw new Error('bad key test-secret');}});
  const task=await f.engine.create({goal:'fail'});await until(()=>f.engine.get(task.id).status==='failed');
  assert.ok(!JSON.stringify(f.store.events(task.id)).includes('test-secret'));
  assert.match(f.engine.get(task.id).note,/REDACTED/);
});
test('restart restores active tasks paused, never automatically runs them',async t=>{
  const f=await fixture(t,{next:async()=>done});
  const task={id:'interrupted',title:'work',goal:'work',workspace:f.dir,status:'running',desired:'run',version:1,messages:[],createdAt:new Date().toISOString()};
  f.store.save(task,'started');
  let calls=0;const restored=new Engine({store:f.store,gateway:{next:async()=>{calls++;return done;}},tools:new Tools(),settings:f.settings});
  assert.equal(restored.get(task.id).status,'paused');assert.equal(calls,0);await restored.shutdown();
});
test('multiple screenshot tools are all answered before image user messages',async t=>{
  let count=0,captured;
  const f=await fixture(t,{next:async m=>{if(count++===0)return {tool_calls:[...call('desktop_observe',{}).tool_calls,...call('desktop_observe',{},'c2').tool_calls]};captured=m;return done;}},
    {execute:async()=>({observation_id:'x',image:'data:image/png;base64,AA=='})});
  const task=await f.engine.create({goal:'observe',desktop:true});await until(()=>f.engine.get(task.id).status==='review');
  const idx=captured.findIndex(m=>m.tool_calls);assert.equal(captured[idx+1].role,'tool');assert.equal(captured[idx+2].role,'tool');assert.equal(captured[idx+3].role,'user');
});
test('run_command timeout terminates controlled process tree',async t=>{
  const f=await fixture(t,{next:async()=>done});
  const command=process.platform==='win32'?'Start-Sleep -Seconds 20; Write-Output should-not-run':'sleep 20; echo should-not-run';
  const result=await runCommand(command,f.dir,new AbortController().signal,1000);
  assert.equal(result.timedOut,true);assert.ok(!result.stdout.includes('should-not-run'));
});
test('Pi revision closes an interrupted question call before sending the revised user message',async t=>{
 let turns=0,after;
 const f=await fixture(t,{next:async messages=>{if(turns++===0)return call('ask_user',{question:'file name?'});after=messages;return done;}});
 const task=await f.engine.create({goal:'ask before writing'});await until(()=>f.engine.get(task.id).status==='waiting');
 f.engine.control(task.id,'revise','文件名已经确定，不需要再问，继续');await until(()=>f.engine.get(task.id).status==='review');
 const index=after.findIndex(m=>m.tool_calls?.length);assert.ok(index>=0);assert.equal(after[index+1].role,'tool');assert.equal(after[index+1].tool_call_id,after[index].tool_calls[0].id);
 assert.ok(after.slice(index+2).some(m=>m.role==='user'&&JSON.stringify(m.content).includes('不需要再问')));
});
test('a speech request superseded before persistence never enters the task queue',async t=>{
 const f=await fixture(t,{next:async()=>done});let revision=1;
 const pending=f.engine.create({goal:'old interpretation',requestGuard:()=>{if(revision!==1)throw new Error('superseded');}});revision=2;
 await assert.rejects(pending,/superseded/);assert.equal(f.engine.list().length,0);
});


test('Pi continues after a pre-dispatch UIA error by observing and choosing a visual alternative',async t=>{
 let turn=0;const issued=[];const f=await fixture(t,{next:async messages=>{
  const call=(name,args)=>({tool_calls:[{id:'recover-'+turn,function:{name,arguments:JSON.stringify(args)}}]});
  turn++;if(turn===1)return call('desktop_action',{action:'control_invoke',observation_id:'old',control_id:'alarm',purpose:'切换到闹钟',risk:'local'});
  if(turn===2){assert.match(JSON.stringify(messages),/not_dispatched/);return call('desktop_observe',{});}
  if(turn===3)return call('desktop_action',{action:'click',observation_id:'fresh',x:100,y:100,purpose:'视觉定位',risk:'local'});return {content:'已换用新观察定位并核验结果。'};
 }});
 f.engine.tools.execute=async(name,args)=>{issued.push([name,args.action]);if(issued.length===1)return {error:'InvokePattern unavailable',dispatchStatus:'not_dispatched'};return {observation_id:'fresh',dispatchStatus:'returned'};};
 const task=await f.engine.create({goal:'恢复普通控件失败并继续',desktop:true});await until(()=>["review","failed","paused"].includes(f.engine.get(task.id).status));assert.equal(f.engine.get(task.id).status,'review');assert.deepEqual(issued.map(x=>x[0]),['desktop_action','desktop_observe','desktop_action']);assert.equal(f.store.events(task.id).some(e=>e.kind==='desktop_uncertain'),false);
});
