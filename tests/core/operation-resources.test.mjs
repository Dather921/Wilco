import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {OperationResources,canonicalFileKey} from '../../src/operation-resources.mjs';
const w=key=>({key,mode:'write'}),r=key=>({key,mode:'read'}),tick=()=>new Promise(resolve=>setTimeout(resolve,10));

test('resource leases serialize conflicting writes, allow independent work and do not starve queued writers',async()=>{
 const s=new OperationResources(),order=[];const a=await s.acquire([r('file:'+path.resolve('a'))]);
 const b=s.acquire([w('file:'+path.resolve('a'))]).then(release=>{order.push('writer');return release;});
 const c=s.acquire([r('file:'+path.resolve('a'))]).then(release=>{order.push('reader');return release;});
 const independent=await s.acquire([w('file:'+path.resolve('b'))]);assert.deepEqual(order,[]);independent();a();const rb=await b;assert.deepEqual(order,['writer']);rb();(await c)();assert.deepEqual(order,['writer','reader']);assert.equal(s.active.size,0);
});
test('cancelled foreground wait does not block another task and voice protection holds only foreground tools',async()=>{
 const s=new OperationResources();s.protectInput('voice',true);const controller=new AbortController();
 const blocked=s.acquire([w('foreground')],{signal:controller.signal});const rejection=assert.rejects(blocked,{name:'AbortError'});
 const read=await s.acquire([]);read();controller.abort();await rejection;
 let acquired=false;const waiting=s.acquire([w('foreground')]).then(release=>{acquired=true;return release;});await tick();assert.equal(acquired,false);s.protectInput('voice',false);(await waiting)();assert.equal(s.queue.length,0);
});
test('human input restarts idle delay, then resource wait automatically continues',async()=>{
 let now=100;const s=new OperationResources({idleMs:100,now:()=>now});s.humanInput();let acquired=false;const p=s.acquire([w('foreground')]).then(release=>{acquired=true;return release;});
 now=180;s.humanInput();now=220;s.pump();await tick();assert.equal(acquired,false);now=281;s.pump();(await p)();assert.equal(s.active.size,0);
});
test('unknown effects exclude file/desktop tools, while safe system queries continue',async()=>{
 const s=new OperationResources(),task={workspace:os.tmpdir()};const shell=await s.acquire(await s.keysFor('run_command',{},task));let entered=false;
 const file=s.acquire(await s.keysFor('read_file',{path:'lease-fixture'},task)).then(release=>{entered=true;return release;});
 const query=await s.acquire(await s.keysFor('system_info',{},task));query();await tick();assert.equal(entered,false);shell();(await file)();
});
test('a shell waiting for human idle does not reserve files before it starts',async()=>{
 const s=new OperationResources(),task={workspace:os.tmpdir()},controller=new AbortController();s.protectInput('voice',true);
 const shell=s.acquire(await s.keysFor('run_command',{},task),{signal:controller.signal});const rejected=assert.rejects(shell,{name:'AbortError'});
 const file=await s.acquire(await s.keysFor('read_file',{path:'voice-file'},task));file();controller.abort();await rejected;s.protectInput('voice',false);
});
test('file aliases and parent directories resolve to conflicting canonical resource keys',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-leases-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const file=path.join(dir,'a.txt');await fs.writeFile(file,'old');
 assert.equal(await canonicalFileKey(file),await canonicalFileKey(path.join(dir,'sub','..','a.txt')));
 const s=new OperationResources(),release=await s.acquire([r(await canonicalFileKey(dir))]);let entered=false;const p=s.acquire([w(await canonicalFileKey(file))]).then(r=>{entered=true;return r;});await tick();assert.equal(entered,false);release();(await p)();
});
test('operation failure releases its lease, and background target conflicts with foreground on same window',async()=>{
 const s=new OperationResources(),task={workspace:os.tmpdir()},ctx={task,guard:()=>{},signal:new AbortController().signal,background:'window-A',targetWindow:'window-A'};
 let release;const pending=s.run('desktop_action',{},ctx,()=>new Promise(resolve=>release=resolve));await tick();let entered=false;
 const foreground=s.run('desktop_action',{}, {...ctx,background:false},async()=>{entered=true;throw Error('fixture failure');});const rejected=assert.rejects(foreground,/fixture failure/);await tick();assert.equal(entered,false);release();await pending;await rejected;assert.equal(s.active.size,0);
});
