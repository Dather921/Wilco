import test from 'node:test';import assert from 'node:assert/strict';
import {runDesktopQueue} from '../../src/codex-desktop-queue.mjs';
function fixture({loseAck=false,unrelated=false}={}){
 const task={id:'work',messages:[{role:'user',content:'new work'}],adapterState:{}},events=[],turns=[],queue=[];let adds=0;
 const rpc={async request(method,params){
  if(method==='thread/turns/list')return {data:unrelated?[{id:'other',status:'completed',items:[{type:'userMessage',clientId:'someone-else'},{type:'agentMessage',text:'wrong answer'}]},...turns]:turns,nextCursor:null};
  if(method==='thread/queue/list')return {data:queue,nextCursor:null};
  if(method==='thread/queue/add'){
   adds++;turns.push({id:'own-turn',status:'completed',items:[{type:'userMessage',clientId:params.clientUserMessageId},{type:'agentMessage',id:'answer',phase:'final_answer',text:'correct result'}]});if(loseAck){loseAck=false;throw Error('ACK lost');}return {queuedSubmission:{id:'q'}};
  }
  throw Error('Unexpected mutation: '+method);
 }};
 const emit=(kind,body)=>{events.push({kind,...body});if(kind==='adapter_state')Object.assign(task.adapterState,body);};
 const run=()=>runDesktopQueue({rpc,task,threadId:'original',text:'new work',emit,signal:new AbortController().signal,pollMs:1});return {task,events,rpc,run,adds:()=>adds,turns};
}
test('desktop queue follows exact client identity and never consumes another desktop turn result',async()=>{const f=fixture({unrelated:true});const r=await f.run();assert.equal(r.result,'correct result');assert.equal(f.adds(),1);assert.equal(f.task.adapterState.threadId,'original');assert.equal(f.task.adapterState.desktopQueue.status,'completed');});
test('lost queue ACK is recovered by durable clientId without another submission',async()=>{const f=fixture({loseAck:true});await assert.rejects(f.run(),/ACK lost/);assert.equal(f.task.adapterState.desktopQueue.status,'submitting');const id=f.task.adapterState.desktopQueue.clientId;const r=await f.run();assert.equal(r.result,'correct result');assert.equal(f.adds(),1);assert.equal(f.task.adapterState.desktopQueue.clientId,id);});
test('an uncertain queued input absent from both lists is observed, never automatically posted again',async()=>{const f=fixture();f.task.adapterState.desktopQueue={clientId:'uncertain',status:'submitting',userCount:1};const controller=new AbortController();const emit=(kind)=>{if(kind==='adapter_queue_status')controller.abort();};await assert.rejects(runDesktopQueue({rpc:f.rpc,task:f.task,threadId:'original',text:'new work',emit,signal:controller.signal,pollMs:1}));assert.equal(f.adds(),0);});


test('a non-owner read reconstructing an active desktop turn as interrupted is not a terminal failure',async()=>{
 const f=fixture();let reads=0;const original=f.rpc.request.bind(f.rpc);f.rpc.request=async(method,p)=>{const r=await original(method,p);if(method==='thread/turns/list'&&r.data.length&&reads++===0)return {data:r.data.map(t=>({...t,status:'interrupted',completedAt:null,items:t.items.filter(i=>i.type==='userMessage')})),nextCursor:null};return r;};
 const r=await f.run();assert.equal(r.result,'correct result');assert.equal(f.adds(),1);assert.equal(f.task.adapterState.desktopQueue.status,'completed');
});
