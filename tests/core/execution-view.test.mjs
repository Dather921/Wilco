import test from 'node:test';
import assert from 'node:assert/strict';
import {executionView,mergeEvents} from '../../web/execution-view.js';
import {Store} from '../../src/store.mjs';

test('latest explanation is available even when tools fill the newest page',()=>{
 const store=new Store(':memory:');try{const task={id:'task',sessionId:'main'};store.save(task,'assistant',{message:'仍在核对'});for(let i=0;i<80;i++)store.save(task,'tool_end',{callId:String(i),name:'read_file',result:{ok:true}});const page=store.page(task.id,{});assert.equal(page.events.length,50);assert.equal(page.latestAssistant,'仍在核对');assert.ok(page.events.every(e=>e.kind==='tool_end'));assert.equal(store.page('other',{}).latestAssistant,null);}finally{store.close();}
});

test('execution view retains earlier text and groups adjacent calls across policy events',()=>{
 const events=[{seq:1,kind:'assistant',message:'先读取文件'},{seq:2,kind:'tool_start',callId:'a',name:'read_file',arguments:'{"path":"a.txt"}'},{seq:3,kind:'tool_end',callId:'a',name:'read_file',result:{text:'one'}},{seq:4,kind:'policy_decision'},{seq:5,kind:'tool_start',callId:'b',name:'write_file'},{seq:6,kind:'tool_end',callId:'b',name:'write_file',result:{ok:true}},{seq:7,kind:'assistant',message:'两个操作已完成'}];
 const view=executionView(events);
 assert.equal(view.latest.message,'两个操作已完成');assert.equal(view.items[0].kind,'text');assert.equal(view.items[1].calls.length,2);assert.equal(view.items[1].calls[0].events.length,2);
 assert.equal(executionView(events,'最终结果').latest.message,'最终结果');assert.equal(executionView(events,'最终结果').items.at(-1).message,'两个操作已完成');
});

test('execution pages deduplicate sequence IDs and preserve errors and orphan tool results',()=>{
 const old=[{seq:1,kind:'tool_start',callId:'a',name:'read_file'}];const page=[{seq:1,kind:'tool_start',callId:'a',name:'read_file'},{seq:2,kind:'tool_end',callId:'a',result:{error:'missing'}},{seq:3,kind:'failed',message:'不能继续'}];
 const merged=mergeEvents(old,page);assert.equal(merged.length,3);assert.equal(executionView(merged).items[0].calls.length,1);assert.equal(executionView(merged).items[1].kind,'error');assert.equal(executionView(page.slice(1)).items[0].calls[0].events.length,1);
});
