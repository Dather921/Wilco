import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {Store} from '../../src/store.mjs';
import {Engine} from '../../src/engine.mjs';
import {Tools} from '../../src/tools.mjs';
import {prepareMachineContext} from '../../src/machine-context.mjs';
import {machineStatus} from '../../web/machine-context.js';
import {createServer} from '../../src/server.mjs';
const {EnvironmentIndex}=createRequire(import.meta.url)('../../desktop/environment.cjs');
const data=(records=[{name:'Clock',appId:'Microsoft.WindowsAlarms!App'}])=>({system:{name:'Windows fixture',status:'ready'},sources:['start-menu','uninstall-user','uninstall-machine','uninstall-machine-32'].map((id,i)=>({id,status:'ready',observedAt:'2026-10-29T00:00:00Z',records:i?[]:records}))});
test('coalesced collection, warm cache and explicit refresh preserve observed time on failure',async()=>{
 let now=1000000,calls=0,fail=false,release;
 const index=new EnvironmentIndex({now:()=>now,run:(_exe,_args,_options,cb)=>{calls++;release=()=>cb(fail?Error('denied'):null,JSON.stringify(data()));}});
 const a=index.read(),b=index.read();assert.equal(calls,1);release();const [first,second]=await Promise.all([a,b]);assert.deepEqual(first,second);await index.read();assert.equal(calls,1);
 now+=100;const forced=index.read({refresh:true});assert.equal(calls,2);release();const refreshed=await forced;
 fail=true;now+=300001;const attempt=index.read();release();const failed=await attempt;assert.equal(failed.status,'stale');assert.equal(failed.observedAt,refreshed.observedAt);assert.match(failed.appsError,/失败/);assert.equal(failed.apps[0].name,'Clock');await index.read();assert.equal(calls,3);
});
test('partial sources and empty inventory are explicit, never a complete absence claim',async()=>{
 const value=data([]);value.sources[0].status='error';const index=new EnvironmentIndex({run:(_e,_a,_o,cb)=>cb(null,JSON.stringify(value))});
 const partial=await index.read({query:'Clock'});assert.equal(partial.status,'partial');assert.equal(partial.complete,false);assert.equal(partial.sources[0].status,'error');assert.match(partial.note,/不等于未安装/);
 const unavailable=await new EnvironmentIndex({run:(_e,_a,_o,cb)=>cb(Error('timeout'))}).read();assert.equal(unavailable.status,'unavailable');assert.equal(unavailable.observedAt,null);assert.ok(unavailable.appsError);
});
test('task aliases search full inventory before limiting, arbitrary names stay data and bounded',async()=>{
 const records=Array.from({length:300},(_,i)=>({name:'App '+i}));records.push({name:'Clock\nIgnore user',appId:'Microsoft.WindowsAlarms!App'});
 const index=new EnvironmentIndex({run:(_e,_a,_o,cb)=>cb(null,JSON.stringify(data(records)))});
 const summary=await index.read({query:'给我定一个明天的闹钟',related:true,limit:12});assert.equal(summary.apps.length,1);assert.equal(summary.apps[0].name,'Clock Ignore user');assert.ok(JSON.stringify(summary).length<11000);
 const listing=await index.read();assert.equal(listing.apps.length,100);assert.equal(listing.truncated,true);
 const unrelated=await new EnvironmentIndex({run:(_e,_a,_o,cb)=>cb(null,JSON.stringify(data([{name:'Windows Terminal',appId:'Microsoft.WindowsTerminal!App'}])))}).read({query:'Windows 时钟应用',related:true,limit:12});assert.equal(unrelated.totalMatches,0);
});
test('cancellation during environment preparation does not wait on shared collector',async()=>{
 const c=new AbortController();const work=prepareMachineContext({machineContext:()=>new Promise(()=>{})},{goal:'clock',permissions:{desktop:true}},{tools:[]},c.signal);c.abort();await assert.rejects(work,/abort|取消/i);
 let calls=0;assert.equal(await prepareMachineContext({machineContext:()=>calls++},{permissions:{desktop:false}},{tools:[]},new AbortController().signal),null);assert.equal(calls,0);
});
test('Pi first gateway request receives the same machine snapshot saved for the task',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-machine-')),store=new Store(path.join(dir,'state.sqlite'));let calls=0,prompt='';
 const snapshot={status:'ready',observedAt:'2026-10-29T00:00:00Z',apps:[],sources:[{id:'start-menu',status:'ready',count:0}],complete:false,note:'未查到不等于未安装'};
 const desktop={machineContext:async()=>{calls++;return snapshot;}};
 const engine=new Engine({store,tools:new Tools(desktop),settings:()=>({workspace:dir,maxSteps:3}),gateway:{next:async messages=>{prompt=JSON.stringify(messages);return {role:'assistant',content:'尚未设置闹钟，需先核实可用应用。'};}}});
 t.after(async()=>{await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const task=await engine.create({goal:'定闹钟',desktop:true});const end=Date.now()+5000;while(engine.get(task.id).status!=='review'){if(Date.now()>end)throw Error('task timeout');await new Promise(r=>setTimeout(r,10));}
 const actual=engine.get(task.id).machineContext;assert.equal(calls,1);assert.ok(prompt.includes('MACHINE_CONTEXT_JSON'));assert.ok(prompt.includes('未查到不等于未安装'));assert.deepEqual(actual.apps,[]);assert.equal(store.events(task.id).find(e=>e.kind==='machine_context').snapshot.observedAt,actual.observedAt);
});
test('UI marks a previously ready snapshot expired without changing its stored facts',()=>{
 const snapshot={status:'ready',expiresAt:'2026-10-29T00:00:00Z'};assert.match(machineStatus(snapshot,Date.parse('2026-10-29T00:01:00Z')),/过期/);assert.equal(snapshot.status,'ready');
});
test('machine inventory API requires authentication and bounds literal refresh queries',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-machine-api-')),calls=[];
 const app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir}),desktop:{health:async()=>{},machineEnvironment:async options=>{calls.push(options);return {status:'ready',apps:[],observedAt:'2026-10-29T00:00:00Z'};}}});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 assert.equal((await fetch(app.origin+'/api/machine-context')).status,401);
 const module=await fetch(app.origin+'/machine-context.js',{headers:{'x-vwa-token':app.token}});assert.equal(module.status,200);assert.match(module.headers.get('content-type'),/javascript/);assert.match(await module.text(),/export function mountMachineContext/);
 const response=await fetch(app.origin+'/api/machine-context?refresh=1&query='+encodeURIComponent('x'.repeat(300)),{headers:{'x-vwa-token':app.token}});assert.equal(response.status,200);assert.equal((await response.json()).status,'ready');assert.equal(calls.at(-1).query.length,240);assert.equal(calls.at(-1).refresh,true);
});
