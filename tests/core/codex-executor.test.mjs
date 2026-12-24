import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CodexExecutor,codexTaskPolicy,resolveCodexExecutable} from '../../src/codex-executor.mjs';
import {windowsCodexCli} from '../../src/codex-install.cjs';
import {createHash} from 'node:crypto';
import {validatePi} from '../../src/pi-config.mjs';
import {Engine} from '../../src/engine.mjs';
import {Store} from '../../src/store.mjs';
import {Tools} from '../../src/tools.mjs';

const server=fileURLToPath(new URL('../fixtures/codex-app-server.mjs',import.meta.url));
const wait=async condition=>{const end=Date.now()+7000;while(!condition()){if(Date.now()>end)throw Error('Codex adapter test deadline');await new Promise(r=>setTimeout(r,10));}};
async function fixture(t,overrides={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-codex-')),store=new Store(path.join(directory,'tasks.sqlite'));
 await fs.writeFile(path.join(directory,'source.txt'),'独立工作区证据');
 const executor=new CodexExecutor({command:process.execPath,args:[server]});
 const values={workspace:directory,maxSteps:8,pi:{agentBackend:'codex',codexMode:'managed',tools:['read_file','ask_user'],timeoutMs:5000,...overrides}};
 const settings=()=>values;
 const engine=new Engine({store,tools:new Tools(),gateway:{next(){throw Error('Pi不应执行Codex任务');}},settings,codexExecutor:executor,concurrency:4});
 t.after(async()=>{await engine.shutdown();store.close();await fs.rm(directory,{recursive:true,force:true});});
 return {directory,store,executor,engine,settings};
}
test('Windows desktop launch finds the registered CLI without PATH, never the GUI', {skip:process.platform!=='win32'}, async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'Talk 安装路径 '));
 const originalPath=process.env.PATH;
 t.after(async()=>{
   process.env.PATH=originalPath;
   await fs.rm(directory,{recursive:true,force:true});
 });
 const resources=path.join(directory,'app','resources');
 await fs.mkdir(resources,{recursive:true});
 await fs.writeFile(path.join(directory,'app','Codex.exe'),'desktop');
 const findPackage=async()=>directory;
 process.env.PATH=directory;
 await assert.rejects(windowsCodexCli(findPackage),/找不到 Codex 命令行程序/);
 const cli=path.join(resources,'codex.exe');
 await fs.writeFile(cli,'command');
 assert.equal(await windowsCodexCli(findPackage),cli);
 assert.equal(await resolveCodexExecutable(process.execPath),process.execPath);
 const override=path.join(directory,'codex.exe');
 await fs.writeFile(override,'custom');
 assert.equal(await windowsCodexCli(findPackage),override);
});

test('Codex gives different guidance for a missing workspace and an invalid CLI path', async t=>{
 const f=await fixture(t,{codexMode:'native'});
 const missing=path.join(f.directory,'missing');
 f.executor.command=missing;
 const request={task:{workspace:missing},settings:f.settings,guard(){},signal:new AbortController().signal};
 await assert.rejects(f.executor.run(request),/工作目录/);
 request.task.workspace=f.directory;
 await assert.rejects(f.executor.run(request),/Codex 程序路径/);
 assert.equal(f.executor.active.size,0);
});

test('Codex uses host tools, checkpoints thread identity and resumes only the original context',async t=>{
 const f=await fixture(t),first=await f.engine.create({goal:'查询证据'});
 await wait(()=>f.engine.get(first.id).status==='review');
 const original=f.engine.get(first.id),threadId=original.adapterState.threadId;
 assert.match(original.result,/独立工作区证据/);assert.equal(original.plan[0].step,'读取并核对');
 const follow=await f.engine.create({goal:'只补充第二轮',continuationId:original.id});
 await wait(()=>f.engine.get(follow.id).status==='review');
 assert.equal(f.engine.get(follow.id).adapterState.threadId,threadId);
 assert.match(f.engine.get(follow.id).result,/只补充第二轮/);assert.doesNotMatch(f.engine.get(follow.id).result,/查询证据/);
 assert.equal(f.store.events(follow.id).filter(e=>e.kind==='tool_end').length,1);
 await wait(()=>!f.executor.active.size);
});
test('unrelated Codex executions run concurrently with distinct threads',async t=>{
 const f=await fixture(t),[a,b]=await Promise.all([f.engine.create({goal:'BLOCK A'}),f.engine.create({goal:'BLOCK B'})]);
 await wait(()=>[a,b].every(t=>f.engine.get(t.id).adapterState?.turnId));
 assert.equal(f.engine.runs.size,2);
 assert.notEqual(f.engine.get(a.id).adapterState.threadId,f.engine.get(b.id).adapterState.threadId);
 f.engine.control(a.id,'pause');await wait(()=>f.engine.get(a.id).status==='paused');
 assert.equal(f.engine.get(b.id).status,'running');
 f.engine.control(a.id,'revise','继续核查');await wait(()=>f.engine.get(a.id).status==='review');
 f.engine.control(b.id,'cancel');await wait(()=>f.engine.get(b.id).status==='cancelled');
});
test('Codex user questions map to the authoritative task pending state and are fenced on pause',async t=>{
 const f=await fixture(t),a=await f.engine.create({goal:'ASK 名称'});
 await wait(()=>f.engine.get(a.id).pending);
 const pending=f.engine.get(a.id).pending;
 assert.equal(pending.kind,'question');assert.match(pending.question,/名称/);
 f.engine.control(a.id,'pause');await wait(()=>f.engine.get(a.id).status==='paused');
 assert.throws(()=>f.engine.answer(a.id,pending.id,'迟到',true),/过期/);
 f.engine.control(a.id,'revise','直接核查');await wait(()=>f.engine.get(a.id).status==='review');
 assert.match(f.engine.get(a.id).result,/独立工作区证据/);
});
test('Codex rejects unknown tools and invalid schemas before host execution',async t=>{
 const f=await fixture(t);
 for(const goal of ['UNKNOWN','BADARGS']){
  const task=await f.engine.create({goal});await wait(()=>f.engine.get(task.id).status==='review');
  assert.match(f.engine.get(task.id).result,/工具被宿主拒绝/);
  assert.equal(f.store.events(task.id).filter(e=>e.kind==='tool_start').length,0);
 }
});
test('restart preserves Codex thread id and requires explicit continuation',async t=>{
 const f=await fixture(t),task=await f.engine.create({goal:'BLOCK 保存线程'});
 await wait(()=>f.engine.get(task.id).adapterState?.turnId);const threadId=f.engine.get(task.id).adapterState.threadId;
 await f.engine.shutdown();
 const restarted=new Engine({store:f.store,settings:f.settings,tools:new Tools(),gateway:{},codexExecutor:new CodexExecutor({command:process.execPath,args:[server]})});
 t.after(()=>restarted.shutdown());
 assert.equal(restarted.get(task.id).status,'paused');assert.equal(restarted.runs.size,0);
 restarted.control(task.id,'revise','重启后继续');await wait(()=>restarted.get(task.id).status==='review');
 assert.equal(restarted.get(task.id).adapterState.threadId,threadId);
 await restarted.shutdown();
});
test('host tool budget pauses a Codex task without running an extra operation',async t=>{
 const f=await fixture(t,{maxSteps:1}),a=await f.engine.create({goal:'LOOP 达到上限'});
 await wait(()=>f.engine.get(a.id).status==='paused');
 assert.equal(f.store.events(a.id).filter(e=>e.kind==='tool_start').length,1);
 assert.match(f.engine.get(a.id).note,/工具调用上限/);await wait(()=>!f.executor.active.size);
});
test('a follow-up cannot silently switch its saved execution backend',async t=>{
 const f=await fixture(t),first=await f.engine.create({goal:'读取原任务证据'});
 await wait(()=>f.engine.get(first.id).status==='review');
 await assert.rejects(f.engine.create({goal:'后续改为Pi',continuationId:first.id,agentBackend:'pi'}),/不能切换Agent适配器/);
 assert.equal(f.engine.list().length,1);assert.equal(f.engine.get(first.id).agentBackend,'codex');
});
test('native mode retains Codex tool ownership with explicit task permissions',async t=>{
 const f=await fixture(t,{codexMode:'native'}),a=await f.engine.create({goal:'NATIVE 原生工具模式'});
 await wait(()=>f.engine.get(a.id).status==='review');
 assert.match(f.engine.get(a.id).result,/native mode/);
 assert.equal(f.engine.get(a.id).adapterState.mode,'native');
});
test('missing saved Codex thread fails explicitly instead of spawning a replacement',async t=>{
 const f=await fixture(t),a=await f.engine.create({goal:'BLOCK 保留线程'});
 await wait(()=>f.engine.get(a.id).adapterState?.turnId);const threadId=f.engine.get(a.id).adapterState.threadId;
 f.engine.control(a.id,'pause');await wait(()=>!f.engine.runs.size);
 await fs.unlink(path.join(f.directory,threadId+'.json'));
 f.engine.control(a.id,'resume');await wait(()=>f.engine.get(a.id).status==='failed');
 assert.match(f.engine.get(a.id).note,/thread not found/);assert.equal(f.engine.get(a.id).adapterState.threadId,threadId);
 assert.equal(f.store.events(a.id).filter(e=>e.kind==='tool_start').length,0);
});
test('timeout clears a pending Codex question and malformed protocol fails the run',async t=>{
 const f=await fixture(t,{timeoutMs:1000}),a=await f.engine.create({goal:'ASK 超时'});
 await wait(()=>f.engine.get(a.id).pending);await wait(()=>f.engine.get(a.id).status==='failed');
 assert.equal(f.engine.get(a.id).pending,null);assert.equal(f.engine.approvals.size,0);assert.match(f.engine.get(a.id).note,/超时/);
 const broken=await f.engine.create({goal:'CRASH 无效协议'});await wait(()=>f.engine.get(broken.id).status==='failed');
 assert.match(f.engine.get(broken.id).note,/无效协议/);await wait(()=>!f.executor.active.size);
});

test('native task modes set both thread and turn policy and retain snapshots on continuation',async t=>{
 for(const [mode,sandbox] of [['auto-review','workspace-write'],['full-access','danger-full-access'],['workspace-write','workspace-write'],['read-only','read-only'],['inherit',undefined]]){
  const f=await fixture(t,{codexMode:'native',codexTaskMode:mode});
  const a=await f.engine.create({goal:'NATIVE access policy'});await wait(()=>['review','failed'].includes(f.engine.get(a.id).status));
  const first=f.engine.get(a.id);assert.equal(first.status,'review',first.note);
  const receipt=JSON.parse(first.result.split(' | ')[1]);assert.equal(receipt.thread.sandbox,sandbox);
  assert.equal(first.configSnapshot.codexTaskMode,mode);
  if(mode==='auto-review'){
    assert.equal(receipt.thread.approvalsReviewer,'auto_review');
    assert.equal(receipt.thread.approvalPolicy,'on-request');
  }
  f.settings().pi.codexTaskMode='full-access';
  const b=await f.engine.create({goal:'NATIVE follow-up',continuationId:a.id});await wait(()=>['review','failed'].includes(f.engine.get(b.id).status));
  assert.equal(f.engine.get(b.id).status,'review');assert.equal(f.engine.get(b.id).configSnapshot.codexTaskMode,mode);
 }
});
test('old snapshots retain inherited permissions and explicit readonly overrides full access',()=>{
 const config={codexTaskMode:'full-access'};
 assert.deepEqual(codexTaskPolicy({configSnapshot:{},workspace:'C:/test'},config),{mode:'inherit'});
 assert.equal(codexTaskPolicy({readOnly:true,configSnapshot:{codexTaskMode:'full-access'}},config).sandbox,'read-only');
});

test('a pre-selector native thread resumes with its original fingerprint and inherited policy',async t=>{
 const f=await fixture(t,{codexMode:'native',codexTaskMode:'inherit'});
 const a=await f.engine.create({goal:'NATIVE historical thread'});await wait(()=>f.engine.get(a.id).status==='review');
 const old=f.engine.get(a.id);delete old.configSnapshot.codexTaskMode;
 old.adapterState.fingerprint=createHash('sha256').update(JSON.stringify({workspace:old.workspace,tools:[],permission:{readOnly:false},model:'',executable:'',mode:'native'})).digest('hex');
 delete f.engine.taskSettings.get(old.id).pi.codexTaskMode;
 f.settings().pi.codexTaskMode='full-access';
 const b=await f.engine.create({goal:'NATIVE legacy continuation',continuationId:a.id});await wait(()=>['review','failed'].includes(f.engine.get(b.id).status));
 const next=f.engine.get(b.id);assert.equal(next.status,'review',next.note);
 assert.equal(Object.hasOwn(next.configSnapshot,'codexTaskMode'),false);
 assert.equal(next.adapterState.threadId,old.adapterState.threadId);
 assert.deepEqual(JSON.parse(next.result.split(' | ')[1]),{thread:{}});
});
test('Codex task mode has a full-access default and rejects unsupported values',()=>{
 assert.equal(validatePi({}).codexTaskMode,'full-access');
 for(const value of [null,'invalid',42])assert.throws(()=>validatePi({codexTaskMode:value}),/Codex任务模式无效/);
});


test('a desktop-held native thread continues through the durable queue, with the same thread and no replacement',async t=>{
 const f=await fixture(t,{codexMode:'native',codexTaskMode:'full-access'}),first=await f.engine.create({goal:'NATIVE FIRST'});await wait(()=>f.engine.get(first.id).status==='review');
 const original=f.engine.get(first.id),file=path.join(f.directory,original.adapterState.threadId+'.json');const saved=JSON.parse(await fs.readFile(file,'utf8'));saved.writer=true;await fs.writeFile(file,JSON.stringify(saved));
 const follow=await f.engine.create({goal:'FOLLOW WEBPAGE',continuationId:first.id});await wait(()=>['review','failed'].includes(f.engine.get(follow.id).status));const execution=f.engine.get(follow.id);
 assert.equal(execution.status,'review',execution.note);assert.equal(execution.adapterState.threadId,original.adapterState.threadId);assert.equal(execution.adapterState.desktopQueue.status,'completed');assert.match(execution.result,/FOLLOW WEBPAGE/);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).queued,1);
});


test('desktop-owned controls do not pretend to cancel another writer and shutdown stops only observation',async t=>{
 const f=await fixture(t,{codexMode:'native',codexTaskMode:'full-access'}),first=await f.engine.create({goal:'NATIVE FIRST'});await wait(()=>f.engine.get(first.id).status==='review');const original=f.engine.get(first.id),file=path.join(f.directory,original.adapterState.threadId+'.json');const saved=JSON.parse(await fs.readFile(file,'utf8'));saved.writer=true;await fs.writeFile(file,JSON.stringify(saved));
 const follow=await f.engine.create({goal:'DESKTOP_WAIT',continuationId:first.id});await wait(()=>f.engine.get(follow.id).adapterState?.desktopQueue?.status==='running');const task=f.engine.get(follow.id),version=task.version;
 for(const action of ['pause','cancel','revise'])assert.throws(()=>f.engine.control(task.id,action,'changed'),/Codex桌面/);assert.equal(task.version,version);
 await f.engine.shutdown();assert.equal(task.status,'paused');assert.equal(task.adapterState.desktopQueue.status,'running');assert.match(task.note,/可能仍在执行/);
});

test('desktop contention cannot bypass explicitly restricted native task permissions',async t=>{
 const f=await fixture(t,{codexMode:'native',codexTaskMode:'read-only'}),first=await f.engine.create({goal:'NATIVE FIRST'});await wait(()=>f.engine.get(first.id).status==='review');const original=f.engine.get(first.id),file=path.join(f.directory,original.adapterState.threadId+'.json');const saved=JSON.parse(await fs.readFile(file,'utf8'));saved.writer=true;await fs.writeFile(file,JSON.stringify(saved));
 const follow=await f.engine.create({goal:'FOLLOW',continuationId:first.id});await wait(()=>f.engine.get(follow.id).status==='failed');assert.match(f.engine.get(follow.id).note,/受限权限/);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).queued,undefined);
});
