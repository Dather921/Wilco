import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {PiExecutor} from '../../src/pi-executor.mjs';import {Engine} from '../../src/engine.mjs';import {Store} from '../../src/store.mjs';import {Tools} from '../../src/tools.mjs';
const wait=async(fn)=>{for(let i=0;i<400;i++){if(fn())return;await new Promise(r=>setTimeout(r,20));}throw Error('worker deadline');};
test('startup worker keeps owner responsive and Pi still executes guarded tools and checkpoints',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-worker-')),store=new Store(path.join(dir,'t.sqlite')),executor=new PiExecutor();let turns=0;const gaps=[];let last=performance.now();const timer=setInterval(()=>{const now=performance.now();gaps.push(now-last);last=now;},20);
 const engine=new Engine({store,executor,tools:new Tools(),settings:()=>({workspace:dir,maxSteps:5,apiKey:'test'}),gateway:{next:async()=>++turns===1?{tool_calls:[{id:'write',function:{name:'write_file',arguments:JSON.stringify({path:'worker.txt',content:'工作线程'})}}]}:++turns===3?{tool_calls:[{id:'read',function:{name:'read_file',arguments:JSON.stringify({path:'worker.txt'})}}]}:{content:'已读取核验。'}}});
 t.after(async()=>{clearInterval(timer);await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 await executor.warm();assert.ok(gaps.length>0,'owner heartbeat during SDK load');assert.ok(Math.max(...gaps)<500,'SDK import must not block owner thread');
 const task=await engine.create({goal:'创建worker.txt并读取核验'});await wait(()=>['review','failed'].includes(engine.get(task.id).status));assert.equal(engine.get(task.id).status,'review',engine.get(task.id).note);assert.equal(await fs.readFile(path.join(dir,'worker.txt'),'utf8'),'工作线程');assert.ok(engine.get(task.id).piMessages.length);assert.ok(engine.get(task.id).steps>=1);assert.ok(store.events(task.id).some(e=>e.kind==='tool_end'));
});
test('worker cancellation during model request cannot dispatch a late tool',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-worker-cancel-')),store=new Store(':memory:'),executor=new PiExecutor();let release,requested=false,issued=0;
 const engine=new Engine({store,executor,tools:{execute:async()=>{issued++;return {};}},settings:()=>({workspace:dir,maxSteps:5}),gateway:{next:()=>new Promise(r=>{requested=true;release=r;})}});
 t.after(async()=>{release?.({content:'late'});await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const task=await engine.create({goal:'cancel fixture'});await wait(()=>requested);engine.control(task.id,'pause');release({tool_calls:[{id:'late',function:{name:'write_file',arguments:'{"path":"late.txt","content":"bad"}'}}]});await wait(()=>engine.get(task.id).status==='paused');assert.equal(issued,0);
});


test('image usage uses SDK estimates instead of counting Base64 bytes as text',async()=>{
 const {modelUsage}=await import('../../src/pi-runner.mjs');const input=[{role:'user',content:[{type:'text',text:'检查截图'},{type:'image',mimeType:'image/png',data:'A'.repeat(1000000)}]}];const estimate=modelUsage(input,{content:'已观察'});assert.equal(estimate.source,'sdk_estimate');assert.ok(estimate.input<5000);const actual=modelUsage(input,{usage:{prompt_tokens:1800,completion_tokens:20,prompt_tokens_details:{cached_tokens:100}}});assert.equal(actual.source,'provider');assert.equal(actual.input,1700);assert.equal(actual.totalTokens,1820);
});


test('worker resumes the same task after cancellation without replaying a late mutation',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-worker-resume-')),store=new Store(':memory:'),executor=new PiExecutor();let release,requested=false,turn=0,issued=0;
 const engine=new Engine({store,executor,tools:{execute:async()=>{issued++;return {};}},settings:()=>({workspace:dir,maxSteps:5}),gateway:{next:()=>++turn===1?new Promise(r=>{requested=true;release=r;}):Promise.resolve({content:'恢复完成，旧操作未执行。'})}});
 t.after(async()=>{release?.({content:'late'});await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const task=await engine.create({goal:'worker resume fixture'});await wait(()=>requested);engine.control(task.id,'pause');release({tool_calls:[{id:'old',function:{name:'write_file',arguments:'{"path":"bad.txt","content":"bad"}'}}]});await wait(()=>engine.get(task.id).status==='paused');engine.control(task.id,'resume');await wait(()=>['review','failed'].includes(engine.get(task.id).status));assert.equal(engine.get(task.id).status,'review',engine.get(task.id).note);assert.equal(issued,0);assert.equal(engine.list().length,1);assert.equal(engine.get(task.id).version,3);
});
