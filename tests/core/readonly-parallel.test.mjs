import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Store} from '../../src/store.mjs';import {Engine} from '../../src/engine.mjs';import {Tools} from '../../src/tools.mjs';import {WorkDispatcher} from '../../src/work-dispatcher.mjs';
import {PiExecutor} from '../../src/pi-executor.mjs';
const wait=async p=>{const end=Date.now()+4000;while(!p()){if(Date.now()>end)throw Error('parallel deadline');await new Promise(r=>setTimeout(r,5));}};
test('bounded pool overlaps reasoning regardless of write permission',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-readonly-')),store=new Store(':memory:'),releases=[],seen=[];
 const settings=()=>({workspace:dir,model:'fixture',apiKey:'fixture',confirmTasks:false,pi:{tools:['list_files','read_file','write_file','ask_user']}});
 const gateway={next:async(_m,tools)=>{seen.push(tools.map(t=>t.function.name));return new Promise(r=>releases.push(()=>r({content:'结果已核查'})));}};
 const engine=new Engine({store,gateway,tools:new Tools(),settings,readOnlyConcurrency:2}),dispatcher=new WorkDispatcher({db:store.db,engine,settings});
 t.after(async()=>{releases.forEach(r=>r());dispatcher.close();await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 await dispatcher.dispatch({route:'spawn_new_task',requirements:'查看电脑硬盘存储空间整体状况（非内存/RAM），包括各分盘容量及使用情况',readOnly:true},{sourceId:'storage'});
 await dispatcher.dispatch({route:'spawn_new_task',requirements:'了解当前内存总量和可用情况',readOnly:true},{sourceId:'memory'});
 await wait(()=>releases.length===2);assert.equal(engine.runs.size,2);assert.ok(seen.every(tools=>tools.includes('system_info')&&!tools.includes('write_file')));
 await dispatcher.dispatch({route:'spawn_new_task',requirements:'创建报告'},{sourceId:'write'});await new Promise(r=>setTimeout(r,50));assert.equal(releases.length,2);
 releases[0]();await wait(()=>releases.length===3);assert.equal(engine.runs.size,2);releases[1]();releases[2]();await wait(()=>engine.list().every(t=>t.status==='review'));
});

test('actual Pi worker isolates parallel RPC and cancelling one run preserves the other',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-pi-parallel-')),store=new Store(':memory:'),seen=new Map();
 const settings=()=>({workspace:dir,model:'fixture',apiKey:'fixture',pi:{tools:['system_info']}});
 const gateway={next:async(messages,_tools,signal)=>{const key=JSON.stringify(messages).includes('task-A-read')?'A':'B';return new Promise((resolve,reject)=>{seen.set(key,()=>resolve({content:key+'查询结果'}));signal.addEventListener('abort',()=>reject(new DOMException('stop','AbortError')),{once:true});});}};
 const engine=new Engine({store,gateway,tools:new Tools(),settings,executor:new PiExecutor(),readOnlyConcurrency:2});
 t.after(async()=>{for(const release of seen.values())release();await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const a=await engine.create({goal:'task-A-read',readOnly:true}),b=await engine.create({goal:'task-B-read',readOnly:true});await wait(()=>seen.size===2);assert.equal(engine.runs.size,2);engine.control(a.id,'cancel');await wait(()=>engine.get(a.id).status==='cancelled');assert.equal(engine.get(b.id).status,'running');seen.get('B')();await wait(()=>engine.get(b.id).status==='review');assert.equal(engine.get(b.id).result,'B查询结果');
});

test('explicitly resuming a legacy readonly execution registers system_info without rewriting its model snapshot',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-legacy-readonly-')),store=new Store(':memory:');let release,tools;
 const settings=()=>({workspace:dir,model:'saved-model',apiKey:'fixture',pi:{tools:['read_file']}});
 const engine=new Engine({store,tools:new Tools(),settings,gateway:{next:async(_m,t,_signal)=>{tools=t.map(x=>x.function.name);return {content:'已核实'};}}});
 t.after(async()=>{release?.();await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 engine.suspendedSessions.add('main');engine.suspendedSessions.delete('main');
 const task=await engine.create({goal:'旧只读查询',readOnly:true});await wait(()=>engine.get(task.id).status==='review');
 const snapshot=JSON.stringify(engine.get(task.id).configSnapshot);delete engine.get(task.id).readOnly;engine.readOnlyCompat=t=>t.id===task.id;
 engine.get(task.id).status='paused';engine.control(task.id,'resume');await wait(()=>engine.get(task.id).status==='review');assert.ok(tools.includes('system_info'));assert.equal(JSON.stringify(engine.get(task.id).configSnapshot),snapshot);assert.equal(engine.get(task.id).configSnapshot.model,'saved-model');
});
