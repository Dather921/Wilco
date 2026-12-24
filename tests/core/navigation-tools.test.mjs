import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {createServer} from '../../src/server.mjs';
import {editorTools,editorToolPrompt} from '../../src/editor-tools.mjs';
const wait=async p=>{const end=Date.now()+7000;while(!p()){if(Date.now()>end)throw Error('navigation deadline');await new Promise(r=>setTimeout(r,10));}};
test('shared navigation service validates exact identity and opens without executing work',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-navigation-')),talk=[],codex=[];
 const app=await createServer({port:0,dataDir:path.join(directory,'data'),specialTasks:false,settings:()=>({workspace:directory,keywordEnabled:false}),gateway:{next:async()=>({content:'isolated result'})},openTaskPage:value=>talk.push(value),openAgentThread:value=>codex.push(value)});
 t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const task=await app.engine.create({goal:'navigation fixture'});await wait(()=>app.engine.get(task.id).status==='review');
 const saved=app.engine.get(task.id);saved.agentBackend='codex';saved.adapterState={threadId:'12345678-1234-1234-1234-123456789abc'};
 const call=async(id,target,auth=true)=>{const r=await fetch(app.origin+'/api/library/tasks/'+id+'/open',{method:'POST',headers:{'content-type':'application/json',...(auth?{'x-vwa-token':app.token}:{})},body:JSON.stringify({target})});return {status:r.status,body:await r.json()};};
 assert.equal((await call(task.id,'talk')).status,200);assert.equal(talk[0].id,'exec_'+task.id);
 assert.equal((await call(task.id,'codex')).status,200);assert.equal(codex[0].threadId,saved.adapterState.threadId);
 for(const [id,target] of [[task.id,'https://example.com'],['missing','talk']])assert.notEqual((await call(id,target)).status,200);
 assert.equal((await call(task.id,'talk',false)).status,401);
 saved.agentBackend='pi';assert.notEqual((await call(task.id,'codex')).status,200);
 assert.equal(app.engine.list().length,1);assert.equal(saved.status,'review');assert.equal(talk.length,1);assert.equal(codex.length,1);
});
test('fast editor exposes no navigation tools or routing flags',()=>{
 const remember=editorTools.find(t=>t.function.name==='remember_task');
 assert.equal(Object.hasOwn(remember.function.parameters.properties,'openAgent'),false);
 assert.doesNotMatch(editorToolPrompt,/openAgent/);
 assert.equal(editorTools.some(t=>/open.*page/.test(t.function.name)),false);
});
