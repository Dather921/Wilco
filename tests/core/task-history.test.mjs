import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {taskHistory,historyPage} from '../../src/task-history.mjs';
import {createServer} from '../../src/server.mjs';

const wait=async predicate=>{const end=Date.now()+8000;while(!predicate()){if(Date.now()>end)throw Error('history deadline');await new Promise(resolve=>setTimeout(resolve,10));}};
test('history projects queued voice work and legacy tasks once with bounded search pages',()=>{
  const executions=[{id:'a',requestId:'dispatch:a',sessionId:'main',goal:'内部执行上下文',title:'执行标题',status:'review',result:'硬盘1TB',createdAt:'2026-11-12T01:00:00Z'},
    {id:'legacy',sessionId:'old',goal:'旧版任务',title:'旧任务',status:'failed',note:'连接失败',createdAt:'2026-11-11T01:00:00Z'}];
  const state={tasks:[{id:'logical',chatId:'main'}],items:[{id:'voice',taskId:'logical',requestId:'dispatch:a',requirements:'我的硬盘多大',status:'completed',createdAt:'2026-11-12T01:00:00Z'},
    {id:'queue',taskId:'logical',requestId:'dispatch:b',requirements:'排队工作',status:'queued',createdAt:'2026-11-12T02:00:00Z'}],decisions:[]};
  const records=taskHistory({list:()=>executions},{state},{list:()=>[{id:'main',title:'主聊天'},{id:'old',title:'已归档聊天'}]});
  assert.equal(records.length,3);assert.equal(records.find(record=>record.executionId==='a').request,'我的硬盘多大');
  assert.equal(historyPage(records,new URLSearchParams('q=1TB')).total,1);
  assert.equal(historyPage(records,new URLSearchParams('status=attention')).items[0].chatTitle,'已归档聊天');
  assert.equal(historyPage(records,new URLSearchParams('status=active')).items[0].id,'work_queue');
  const many=Array.from({length:61},(_,i)=>({...records[0],id:String(i)}));
  assert.equal(historyPage(many,new URLSearchParams()).next,50);assert.equal(historyPage(many,new URLSearchParams('offset=50')).items.length,11);
});

test('history API persists voice and legacy results across restart and reads other chats without switching',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-history-'));
  const settings=()=>({workspace:directory,confirmTasks:false,apiKey:'fixture-history-secret'});
  let backend=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:directory,settings,gateway:{next:async()=>({content:'历史结果 1 TB'})}});
  t.after(async()=>{await backend?.close();await fs.rm(directory,{recursive:true,force:true});});
  const receipt=await backend.dispatcher.dispatch({route:'spawn_new_task',requirements:'我的硬盘多大',readOnly:true},{chatId:'main',sourceId:'voice-fixture'});
  await wait(()=>backend.dispatcher.state.items[0].status==='completed');
  const other=backend.sessions.create('旧项目');const legacy=await backend.engine.create({sessionId:other.id,goal:'旧版工作空间任务'});await wait(()=>backend.engine.get(legacy.id).status==='review');
  const get=async route=>{const response=await fetch(backend.origin+route,{headers:{'x-vwa-token':backend.token}});assert.equal(response.status,200);return response.json();};
  let page=await get('/api/task-history');assert.equal(page.total,2);assert.ok(!JSON.stringify(page).includes('fixture-history-secret'));
  const detail=await get('/api/task-history/work_'+receipt.workItemId);assert.equal(detail.record.request,'我的硬盘多大');assert.equal(detail.record.result,'历史结果 1 TB');assert.ok(detail.timeline.some(event=>event.kind==='result'));
  await get('/api/task-history/exec_'+legacy.id);assert.equal(backend.sessions.activeId,'main');
  assert.equal((await fetch(backend.origin+'/api/task-history')).status,401);
  await backend.close();backend=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:directory,settings,gateway:{next:async()=>{throw Error('history viewing must not execute');}}});
  page=await get('/api/task-history');assert.equal(page.total,2);assert.equal(page.items.find(item=>item.id==='work_'+receipt.workItemId).status,'review');
});
