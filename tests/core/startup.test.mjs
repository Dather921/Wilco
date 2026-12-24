import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {loadPiRunner} from '../../src/lazy-pi.mjs';import {createServer} from '../../src/server.mjs';
test('cancelling first executor load releases the task without cancelling shared module loading',async()=>{
 let resolve;const pending=new Promise(r=>resolve=r),c=new AbortController();const waiting=loadPiRunner(c.signal,()=>pending);c.abort();await assert.rejects(waiting,/abort|取消/i);resolve({runPi:()=>{}});assert.equal(typeof (await loadPiRunner(new AbortController().signal,()=>pending)).runPi,'function');
});
test('native health and environment preparation do not block application server readiness',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-startup-'));let ready;const pending=new Promise(r=>ready=r),driver={health:async()=>{await pending;driver.healthState={available:true};},machineEnvironment:async()=>{await pending;return {status:'ready'};}};
 const app=await createServer({port:0,dataDir:dir,desktop:driver,settings:()=>({workspace:dir})});t.after(async()=>{ready();await app.close();await fs.rm(dir,{recursive:true,force:true});});
 assert.equal(driver.healthState,undefined);const r=await fetch(app.origin+'/api/sessions',{headers:{'x-vwa-token':app.token}});assert.equal(r.status,200);ready();await driver.healthReady;assert.equal(driver.healthState.available,true);
});

import {piRunnerUrl} from '../../src/lazy-pi.mjs';
test('PC09 packaged Pi runner uses physical unpacked module instead of dev fallback',()=>{
 const archived='file:///C:/Talk/resources/app.asar/src/lazy-pi.mjs';assert.equal(piRunnerUrl(archived,true).href,'file:///C:/Talk/resources/app.asar.unpacked/src/pi-runner.mjs');assert.equal(piRunnerUrl(archived,false).href,'file:///C:/Talk/resources/app.asar/src/pi-runner.mjs');assert.equal(piRunnerUrl('file:///C:/Talk/src/lazy-pi.mjs',true).href,'file:///C:/Talk/src/pi-runner.mjs');
});
