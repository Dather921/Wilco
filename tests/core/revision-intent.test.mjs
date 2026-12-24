import test from 'node:test';import assert from 'node:assert/strict';
import {RevisionIntent,revisionPrefix} from '../../src/revision-intent.mjs';
import {expiredObservations,toGatewayMessages} from '../../src/pi-runner.mjs';
test('UC10 target binding pauses active task, rejects changed version, empty/cancelled targets',()=>{
 const task={id:'one',title:'原任务',status:'running',version:1},calls=[];
 const r=new RevisionIntent({list:()=>[task],get:()=>task,control:(id,action,text)=>{calls.push({id,action,text});task.version++;task.status=action==='pause'?'pausing':'queued';return {...task};}});
 assert.equal(r.begin().state,'armed');assert.equal(calls[0].action,'pause');r.collect('u','蓝色');r.collect('u','红色');assert.equal(r.commit().text,'红色');assert.equal(calls.length,2);assert.equal(calls[1].id,'one');
 r.begin();task.version++;assert.throws(()=>r.collect('new','不要执行'),/版本/);r.cancel();task.status='cancelled';assert.equal(r.begin().state,'empty');
 assert.equal(revisionPrefix('修改任务，改成九点'),'改成九点');assert.equal(revisionPrefix('讨论“修改任务”的意思'),null);assert.equal(revisionPrefix('更改原任务：九点','更改原任务'),'九点');
});
test('TA10 previous-run observation IDs masked only in outgoing copy, new IDs usable',()=>{
 const prior=[{role:'assistant',content:[{type:'toolCall',id:'c',name:'desktop_action',arguments:{observation_id:'old-id'}}]},{role:'toolResult',toolCallId:'c',content:[{type:'text',text:JSON.stringify({observation_id:'old-id',controls:[]})}]}];
 const original=JSON.stringify(prior),ids=expiredObservations(prior),current=[...prior,{role:'toolResult',toolCallId:'new',content:[{type:'text',text:'{"observation_id":"fresh-id"}'}]}];
 const out=JSON.stringify(toGatewayMessages(current,ids));assert.ok(!out.includes('old-id'));assert.ok(out.includes('fresh-id'));assert.equal(JSON.stringify(prior),original);
});
