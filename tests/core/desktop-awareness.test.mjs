import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {activityFor,safeTarget} from '../../src/activity.mjs';
import {executionHtml,executionView} from '../../web/execution-view.js';
import {Store} from '../../src/store.mjs';
import {Engine} from '../../src/engine.mjs';
const {DesktopDriver}=createRequire(import.meta.url)('../../desktop/driver.cjs');
test('activity distinguishes intended input, unknown outcome, verification and task versions',()=>{
 const t={id:'t',title:'整理预算',version:2};t.activity=activityFor(t,'tool_start',{name:'desktop_action',arguments:JSON.stringify({action:'type',text:'private input'})});
 assert.equal(t.activity.phase,'正在输入');assert.ok(!JSON.stringify(t.activity).includes('private input'));
 t.activity=activityFor(t,'tool_end',{name:'desktop_action',result:{dispatchStatus:'unknown',error:'timeout'}});assert.match(t.activity.phase,/未知/);
 t.version=3;assert.equal(activityFor(t,'model_request').target,'');assert.equal(safeTarget('C:\\private\\budget.xlsx'),'budget.xlsx');
});
test('external input refreshes without pausing; unavailable monitor still prevents input',async()=>{
 const d=new DesktopDriver({});d.monitor={available:true,epoch:2};d.frames.set('t',{id:'old',at:Date.now(),epoch:1});let paused=false;d.onInterference=()=>{paused=true;};d.call=async()=>assert.fail('must not dispatch');
 d.observe=async()=>({observation_id:'fresh'});const result=await d.action({action:'type',observation_id:'old'},'t',()=>{});assert.equal(result.dispatchStatus,'not_dispatched');assert.equal(result.observation_id,'fresh');assert.equal(paused,false);
 d.monitor.available=false;assert.throws(()=>d.checkInterference({epoch:2},'t'));assert.equal(paused,true);
});

test('background ValuePattern survives unrelated input epoch but cannot silently fall back to foreground',async()=>{
 const d=new DesktopDriver({});d.monitor={available:true,epoch:10};let calls=0;
 const frame={id:'current',kind:'controls',at:Date.now(),window:'w',pid:12,foreground:false,epoch:1,controls:[{id:'edit',value:'old',writable:true,backgroundActions:['control_set_value']}]};d.frames.set('t',frame);
 d.inspectCall=async args=>{calls++;assert.equal(args.background,true);return {valueVerified:true,delivery:'background'};};d.inspect=async()=>({observation_id:'next',controls:[]});
 const result=await d.action({action:'control_set_value',control_id:'edit',text:'new',observation_id:'current',resourceDelivery:'background'},'t',()=>{},'test-full');assert.equal(result.dispatchStatus,'returned');assert.equal(calls,1);
 d.frames.set('t',{...frame,foreground:true});const refused=await d.action({action:'control_set_value',control_id:'edit',text:'new',observation_id:'current',resourceDelivery:'background'},'t',()=>{},'test-full');assert.equal(refused.dispatchStatus,'not_dispatched');assert.equal(calls,1);
});
test('focus or selection changes reject queued input without typing',async()=>{
 const d=new DesktopDriver({});d.frames.set('t',{id:'old',at:Date.now(),focusInfo:{known:true,selectionKnown:true,id:'editor',selectionHash:'selection'}});d.inspectCall=async()=>({id:'search',selectionHash:null});d.call=async()=>assert.fail('input');d.observe=async()=>({observation_id:'new'});
 const r=await d.action({action:'type',observation_id:'old',text:'body'},'t',()=>{});assert.match(r.error,/焦点/);
});
test('condition waits observe delayed controls, time out honestly and honor cancellation',async()=>{
 const d=new DesktopDriver({});let n=0;d.inspect=async()=>({observation_id:'o'+(++n),controls:[{id:'x',enabled:true,offscreen:false,value:n>1?'saved':'loading'}]});
 const r=await d.wait({condition:'control_value',window:'w',control_id:'x',expected_value:'saved',timeout_ms:1000},'t',()=>{});assert.equal(r.verification.status,'passed');assert.equal(n,2);
 const timeout=await d.wait({condition:'control_value',window:'w',control_id:'x',expected_value:'wrong',timeout_ms:100},'t',()=>{});assert.equal(timeout.verification.status,'unknown');assert.ok(timeout.error);
 const abort=new AbortController();d.inspect=async()=>{abort.abort();return {controls:[]};};await assert.rejects(d.wait({condition:'control_available',window:'w',control_id:'x'},'t',()=>abort.signal.throwIfAborted(),'interactive',abort.signal));
});
test('post-action observation failure retains unknown side effect and never replays',async()=>{
 const d=new DesktopDriver({});d.frames.set('t',{id:'o',at:Date.now()});let issued=0;d.call=async()=>{issued++;};d.observe=async()=>{throw Error('capture unavailable');};const r=await d.action({action:'click',observation_id:'o'},'t',()=>{});assert.equal(issued,1);assert.equal(r.dispatchStatus,'unknown');
});
test('execution view exposes uncertain effects and verification without claiming completion',()=>{
 const html=executionHtml(executionView([{seq:1,kind:'tool_start',callId:'a',name:'desktop_action',arguments:'{"purpose":"保存文档"}'},{seq:2,kind:'tool_end',callId:'a',name:'desktop_action',result:{dispatchStatus:'unknown',error:'timeout',verification:{scope:'action',status:'unknown'}}}]));assert.match(html,/核验结果未知/);assert.match(html,/保存文档/);assert.ok(!html.includes('已验证完成'));
});
test('unknown side effects pause the engine before a second queued mutation and retain the receipt',async t=>{
 const store=new Store(':memory:');let issued=0;const tools={execute:async()=>{issued++;return {dispatchStatus:'unknown',error:'post-submit timeout'};}};
 const gateway={next:async()=>({tool_calls:['one','two'].map(id=>({id,type:'function',function:{name:'list_files',arguments:'{}'}}))})};
 const engine=new Engine({store,gateway,tools,settings:()=>({workspace:process.cwd(),maxSteps:3,apiKey:'fixture-secret'})});t.after(async()=>{await engine.shutdown();store.close();});
 const task=await engine.create({goal:'fixture unknown submission'});for(let i=0;i<100&&engine.get(task.id).status!=='paused';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(engine.get(task.id).status,'paused');assert.equal(issued,1);assert.ok(store.events(task.id).some(e=>e.kind==='tool_end'&&e.result.dispatchStatus==='unknown'));
 const current=engine.get(task.id),activity=structuredClone(current.activity);engine.event(current,'tool_end',{runVersion:1,name:'write_file',result:{title:'stale target'}});assert.deepEqual(current.activity,activity);current.title='key fixture-secret';engine.event(current,'model_request');assert.ok(!current.activity.title.includes('fixture-secret'));const stale=engine.event(current,'tool_end',{runVersion:1,result:{error:'fixture-secret'}});assert.ok(!JSON.stringify(stale).includes('fixture-secret'));
});


test('Codex revised work clears the prior stopped activity and native events never retain paused text',()=>{
 const task={id:'codex',title:'对账',version:2,status:'queued',desired:'run'};
 task.activity=activityFor(task,'stopped');assert.equal(task.activity.terminal,false);assert.doesNotMatch(task.activity.phase,/已暂停/);
 task.activity={...task.activity,phase:'已暂停',terminal:true};task.status='running';
 for(const [kind,body] of [['started',{}],['executor_loading',{}],['adapter_turn',{status:'running'}],['adapter_native_item',{stage:'started',item:{type:'commandExecution'}}],['adapter_native_item',{stage:'completed',item:{type:'commandExecution'}}]]){
  task.activity=activityFor(task,kind,body);assert.equal(task.activity.version,2);assert.equal(task.activity.terminal,false);assert.doesNotMatch(task.activity.phase,/已暂停/);
 }
 task.status='paused';task.desired='pause';assert.equal(activityFor(task,'stopped').phase,'已暂停');
});
