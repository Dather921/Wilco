import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {createServer} from '../../src/server.mjs';import {summarize} from '../../scripts/summarize-evals.mjs';
test('draft API persists without task and checks permission and version on explicit submission',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-draft-api-'));const app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir,model:'fixture',speechUrl:'ws://localhost:1',pi:{permissionMode:'interactive'}}),gateway:{next:async()=>({content:'fixture'})}});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const api=async(body)=>{const r=await fetch(app.origin+'/api/draft',{method:body?'POST':'GET',headers:{'x-vwa-token':app.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
 const initial=(await api()).body;const saved=(await api({revision:initial.revision,action:'set',text:'fixture text',target:'fixture'})).body;assert.equal(app.engine.list().length,0);
 assert.equal((await api({revision:0,action:'set',text:'stale'})).status,400);
 assert.match((await api({revision:saved.revision,action:'submit'})).body.error,/桌面许可/);
 const accepted=(await api({revision:saved.revision,action:'submit',desktop:true})).body;assert.ok(accepted.taskId);assert.equal(app.engine.list().length,1);
 const again=(await api({revision:saved.revision,action:'submit',desktop:true})).body;assert.equal(again.taskId,accepted.taskId);assert.equal(app.engine.list().length,1);
});
test('evaluation groups separate model/condition and never count unscored as pass',()=>{
 const rows=[{format:1,taskId:'a',model:'m',condition:'screen',outcome:'pass',executionMeasuredMs:10},{format:1,taskId:'b',model:'m',condition:'screen',outcome:'blocked',executionMeasuredMs:null},{format:1,taskId:'c',model:'m',condition:'screen',outcome:'unscored'},{format:1,taskId:'d',model:'m',condition:'mixed',outcome:'unscored'}];
 const result=summarize(rows);assert.equal(result[0].successRate,.5);assert.equal(result[0].measuredRuns,1);assert.equal(result[1].successRate,null);
});
