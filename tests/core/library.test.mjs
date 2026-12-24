import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from '../../src/server.mjs';
import {EditorStore,VoiceEditor} from '../../src/voice-editor.mjs';
import {recordingPage} from '../../src/library.mjs';
import {taskGroups} from '../../src/task-history.mjs';
import {createRequire} from 'node:module';
const {TaskFeedbackWindow}=createRequire(import.meta.url)('../../desktop/task-feedback.cjs');

const wait=async predicate=>{const until=Date.now()+8000;while(!predicate()){if(Date.now()>until)throw Error('Library test deadline');await new Promise(r=>setTimeout(r,10));}};
test('feedback deep links tasks or dictation without changing execution and rejects foreign IPC senders',()=>{
 const handlers=new Map(),opened=[];
 const electron={ipcMain:{handle:(name,fn)=>handlers.set(name,fn),removeHandler:name=>handlers.delete(name)}};
 const feedback=new TaskFeedbackWindow({electron,backend:{dispatcher:{state:{items:[{id:'work'}]}}},mainWindow:{show(){},focus(){},webContents:{send:(_name,target)=>opened.push(target)}}});
 feedback.window={webContents:{},hide(){},destroy(){}};feedback.latest={sourceId:'work',documentId:'doc'};
 assert.throws(()=>handlers.get('task-feedback-open')({sender:{}}),/Unknown/);
 handlers.get('task-feedback-open')({sender:feedback.window.webContents});assert.deepEqual(opened[0],{page:'tasks',id:'work_work'});
 feedback.latest={kind:'answer',documentId:'doc'};feedback.openTarget();assert.deepEqual(opened[1],{page:'recordings',id:'doc'});feedback.dispose();assert.equal(handlers.size,0);
});
test('logical tasks group revisions with stable identity and preserve all explicit recording sources',()=>{
 const records=[{id:'work_b',logicalTaskId:'same',title:'修改要求',createdAt:'2026-11-15T02:00Z',status:'queued',sources:[{documentId:'new'}]},
   {id:'work_a',logicalTaskId:'same',title:'原任务',createdAt:'2026-11-15T01:00Z',status:'review',result:'旧结果',sources:[{documentId:'old'}]},
   {id:'exec_legacy',title:'旧任务',createdAt:'2026-11-14',status:'failed'}];
 const groups=taskGroups(records);assert.equal(groups.length,2);const task=groups.find(x=>x.id==='logical_same');
 assert.equal(task.title,'原任务');assert.equal(task.status,'queued');assert.equal(task.executions.length,2);assert.deepEqual(task.sources.map(x=>x.documentId),['old','new']);
});
test('recording pagination reaches past 100, deduplicates current versions and searches dates',()=>{
 const db=new DatabaseSync(':memory:');try{const store=new EditorStore(db);
   for(let i=0;i<125;i++)store.archive('main',{id:String(i),status:'finalized',blocks:[{text:'文稿 '+i}],transcripts:[{text:'原话 '+i,at:Date.UTC(2026,10,15,8,i)}]});
   store.save('main',{id:'124',status:'finalized',blocks:[{text:'最新版本'}],transcripts:[{text:'原话 124',at:Date.UTC(2026,10,15,10)}]});
   assert.equal(recordingPage(db,new URLSearchParams()).total,125);assert.equal(recordingPage(db,new URLSearchParams('offset=100')).items.length,25);
   assert.equal(recordingPage(db,new URLSearchParams('q=最新版本')).items[0].id,'124');assert.equal(recordingPage(db,new URLSearchParams('from=2026-11-16')).total,0);
 }finally{db.close();}
});
test('continue historical manuscript creates a clean round without replaying commands or modifying the original',async()=>{
 const db=new DatabaseSync(':memory:');try{const store=new EditorStore(db);let dispatches=0;
 const editor=new VoiceEditor({chatId:'main',store,generate:async()=>{throw Error('history must not generate');},dispatch:()=>{dispatches++;}});
 const original={id:'old',blocks:[{id:'a',version:3,text:'九点开会'}],candidates:[{intent:{requirements:'删除文件'}}],transcripts:[{text:'原话'}]};
 store.archive('main',original);editor.prepareContinuation(original);const staged=editor.state.id;
 assert.equal(editor.state.status,'idle');assert.equal(editor.state.candidates.length,0);editor.begin({fresh:true});
 assert.equal(editor.state.id,staged);assert.equal(editor.view().text,'九点开会');assert.equal(editor.state.continuedFrom,'old');assert.equal(dispatches,0);
 assert.throws(()=>editor.prepareContinuation(original),/结束当前录入/);editor.interrupt();editor.dispose();
 assert.equal(JSON.parse(db.prepare('SELECT body FROM voice_document_sessions WHERE id=?').get('old').body).blocks[0].text,'九点开会');
 }finally{db.close();}
});
test('global library reads other archived contexts and verified artifacts without switching; controls remain scoped',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-library-'));let calls=0;
 const desktop=path.join(directory,'fixture-desktop');
 await fs.mkdir(desktop);
 const saveArtifactToDesktop=async ({name,bytes})=>{
  const target=path.join(desktop,name);
  await fs.writeFile(target,bytes,{flag:'wx'});
  return target;
 };
 const backend=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:directory,saveArtifactToDesktop,settings:()=>({workspace:directory,confirmTasks:false}),gateway:{next:async()=>{calls++;return {content:'真实内核夹具结果'};}}});
 t.after(async()=>{await backend.close();await fs.rm(directory,{recursive:true,force:true});});
 const other=backend.sessions.create('旧项目'),task=await backend.engine.create({sessionId:other.id,goal:'旧任务'});await wait(()=>backend.engine.get(task.id).status==='review');
 backend.sessions.update(other.id,{archived:true});const version=backend.sessions.generation;
 const filepath=path.join(directory,'result.txt');await fs.writeFile(filepath,'verified');const hash=createHash('sha256').update('verified').digest('hex');
 backend.store.save(backend.engine.get(task.id),'tool_end',{name:'write_file',result:{path:'result.txt',sha256:hash,verified:true}});
 const headers={'x-vwa-token':backend.token};const get=async route=>{const response=await fetch(backend.origin+route,{headers});assert.equal(response.status,200);return response.json();};
 const details=await get('/api/library/tasks/exec_'+task.id);assert.equal(details.record.result,'真实内核夹具结果');
 const events=await get('/api/library/tasks/exec_'+task.id+'/events');assert.ok(events.events.length);
 const artifacts=await get('/api/library/tasks/exec_'+task.id+'/artifacts');assert.equal(artifacts.artifacts.length,1);
 const file=await fetch(backend.origin+'/api/library/tasks/exec_'+task.id+'/artifacts/'+artifacts.artifacts[0].id,{headers});assert.equal(await file.text(),'verified');
 const desktopRoute=backend.origin+'/api/library/tasks/exec_'+task.id+'/artifacts/'+artifacts.artifacts[0].id+'/desktop';
 const save=()=>fetch(desktopRoute,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'{}'});
 assert.equal((await save()).status,200);
 assert.equal(await fs.readFile(path.join(desktop,'result.txt'),'utf8'),'verified');
 assert.equal((await save()).status,400);
 assert.equal(await fs.readFile(path.join(desktop,'result.txt'),'utf8'),'verified');
 assert.equal(backend.sessions.activeId,'main');assert.equal(backend.sessions.generation,version);assert.equal(backend.sessions.get(other.id).archived,true);assert.equal(calls,1);
 const rejected=await fetch(backend.origin+'/api/tasks/'+task.id+'/control',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({action:'resume'})});assert.equal(rejected.status,400);
 assert.equal((await fetch(backend.origin+'/api/library/tasks')).status,401);
 const documentId=randomUUID(),editorStore=new EditorStore(backend.store.db);editorStore.archive('main',{id:documentId,status:'finalized',blocks:[{text:'已有文稿'}],transcripts:[]});
 const receipt=await backend.dispatcher.dispatch({route:'spawn_new_task',requirements:'独立任务',readOnly:true},{chatId:'main',documentId,inputSessionId:randomUUID(),sourceId:'source'});
 await wait(()=>backend.dispatcher.state.items[0].status==='completed');
 const recording=await get('/api/library/recordings/'+documentId);assert.equal(recording.tasks.length,1);
 const group=await get('/api/library/tasks/work_'+receipt.workItemId);assert.equal(group.record.sources[0].documentId,documentId);
});
