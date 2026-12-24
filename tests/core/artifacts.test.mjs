import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';
import {createServer} from '../../src/server.mjs';import {hash} from '../../src/tools.mjs';
test('artifact endpoints require successful file receipts, current scope, unchanged content and workspace confinement',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-artifacts-')),revealed=[];const app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir,apiKey:'fake-test-secret'}),gateway:{next:async()=>({content:'synthetic result fake-test-secret'})},revealFile:file=>revealed.push(file)});t.after(async()=>{await app.close();const target=path.resolve(dir);if(!target.startsWith(path.resolve(os.tmpdir())+path.sep)||!path.basename(target).startsWith('talk-artifacts-'))throw Error('Unsafe test cleanup path');await fs.rm(target,{recursive:true,force:true});});
 const created=await app.engine.create({goal:'test'}),task=app.engine.get(created.id);await app.engine.active?.done;
 assert.ok(!task.result.includes('fake-test-secret'));assert.match(task.result,/REDACTED/);
 const headers={'x-vwa-token':app.token,'Content-Type':'application/json'};
 const receipt=await app.engine.tools.execute('write_file',{path:'result.txt',content:'verified'},{task,signal:new AbortController().signal,guard:()=>{}});const event=app.store.save(task,'tool_end',{name:'write_file',result:receipt});
 const base=app.origin+`/api/tasks/${task.id}/artifacts`,get=url=>fetch(url,{headers});assert.equal((await fetch(base)).status,401);
 const list=await (await get(base)).json();assert.equal(list.artifacts.length,1);assert.equal(list.artifacts[0].path,'result.txt');
 const download=await get(base+'/'+event.seq);assert.equal(download.status,200);assert.equal(download.headers.get('content-type'),'application/octet-stream');assert.equal(await download.text(),'verified');
 assert.equal((await fetch(base+'/'+event.seq+'/reveal',{method:'POST',headers,body:'{}'})).status,200);assert.equal(revealed[0],path.join(dir,'result.txt'));
 await fs.writeFile(path.join(dir,'result.txt'),'changed');assert.equal((await get(base+'/'+event.seq)).status,400);
 const forged=app.store.save(task,'tool_end',{name:'write_file',result:{path:'../outside.txt',sha256:hash('secret'),verified:true}});assert.equal((await get(base+'/'+forged.seq)).status,400);
 const nonFile=app.store.save(task,'tool_end',{name:'run_command',result:{path:'result.txt',sha256:hash('changed'),verified:true}});assert.equal((await get(base+'/'+nonFile.seq)).status,400);
 const failed=app.store.save(task,'tool_end',{name:'read_file',result:{path:'result.txt',sha256:hash('changed'),error:'failed'}});assert.equal((await get(base+'/'+failed.seq)).status,400);
 const chat=app.sessions.create('other');await app.sessions.switchTo(chat.id,async old=>app.engine.pauseSession(old));app.engine.activateSession(chat.id);assert.equal((await get(base+'/'+event.seq)).status,400);
 assert.equal(revealed.length,1);
});
