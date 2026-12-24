import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {DesktopDriver}=createRequire(import.meta.url)('../../desktop/driver.cjs');
function fixture(){const d=new DesktopDriver({});d.frames.set('t',{id:'old',at:Date.now(),window:'123',bounds:{}});d.observe=async()=>{d.frames.set('t',{id:'new',at:Date.now()});return {observation_id:'new',image:'fixture'};};return d;}
test('rejected action returns fresh observation without replaying input',async()=>{const d=fixture();let calls=0;d.call=async()=>{calls++;throw Error('Foreground window changed; observe again');};const r=await d.action({observation_id:'old',action:'click'},'t',()=>{});assert.equal(calls,1);assert.equal(r.observation_id,'new');assert.match(r.error,/Foreground/);assert.equal(r.actionPerformed,undefined);});
test('stale observation refreshes without issuing input',async()=>{const d=fixture();d.call=async()=>assert.fail('must not input');const r=await d.action({observation_id:'invalid'},'t',()=>{});assert.equal(r.observation_id,'new');assert.ok(r.error);});
test('cancellation still fences failure recovery',async()=>{const d=fixture();d.call=async()=>{throw Error('guard failure');};let checks=0;await assert.rejects(d.action({observation_id:'old'},'t',()=>{if(++checks>1)throw Error('cancelled');}),/cancelled/);});
test('failed refresh retains original failure and requests observation',async()=>{const d=fixture();d.call=async()=>{throw Error('Protected application');};d.observe=async()=>{throw Error('capture changed');};const r=await d.action({observation_id:'old'},'t',()=>{});assert.equal(r.error,'Protected application');assert.equal(r.observationError,'capture changed');assert.equal(r.actionPerformed,undefined);});

import {Tools} from '../../src/tools.mjs';
test('full-test policy is sourced from task, not model arguments',async()=>{let seen;const tools=new Tools({action:async(...args)=>{seen=args;return {};}});await tools.execute('desktop_action',{permissionMode:'test-full',risk:'local'},{task:{id:'t',permissions:{desktop:true,mode:'interactive'}},guard(){}});assert.equal(seen[3],'interactive');});
test('full-test preauthorization suppresses per-action confirmation',async()=>{let mode;const tools=new Tools({action:async(a,t,g,m)=>{mode=m;return {};}});await tools.execute('desktop_action',{risk:'external_submission'},{task:{id:'t',permissions:{desktop:true,mode:'test-full'}},guard(){},ask(){assert.fail('preauthorized');}});assert.equal(mode,'test-full');});
test('driver overwrites model-injected policy with trusted policy',async()=>{const d=fixture();let seen;d.call=async a=>{seen=a;throw Error('rejected');};await d.action({observation_id:'old',permissionMode:'test-full'},'t',()=>{},'interactive');assert.equal(seen.permissionMode,'interactive');});

test('TA10 verified focus falls back to fresh windows when controls provider fails; writes stay unknown',async()=>{
 const d=new DesktopDriver({}),frame={id:'o',kind:'windows',at:Date.now(),windows:[{window:'123',pid:7}]};d.inspectCall=async()=>({focused:true});d.inspect=async(_t,_m,args)=>{if(args.view==='controls')throw Error('UIA null provider');return {observation_id:'fresh',windows:[{window:'123',pid:7,foreground:true}]};};
 const r=await d.structuredAction({action:'focus_window',window:'123'},'t',()=>{},'test-full',frame);assert.equal(r.verification.status,'passed');assert.equal(r.controlsStatus,'unavailable');assert.equal(r.dispatchStatus,'returned');
 const c={id:'v',value:'old',name:'editor'};const write=await d.structuredAction({action:'control_set_value',control_id:'v',text:'new'},'t',()=>{},'test-full',{...frame,kind:'controls',window:'123',pid:7,controls:[c]});assert.equal(write.dispatchStatus,'unknown');
 d.inspect=async(_t,_m,args)=>args.view==='controls'?{status:'unavailable',controls:[]}:{observation_id:'fresh2',windows:[{window:'123',pid:7,foreground:true}]};const degraded=await d.structuredAction({action:'focus_window',window:'123'},'t',()=>{},'test-full',frame);assert.equal(degraded.observation_id,'fresh2');
});

test('TA10 new execution round invalidates even a recent cached observation',async()=>{
 const d=fixture();d.observationViews.set('t',{view:'controls',window:'old'});d.invalidate('t');assert.equal(d.frames.has('t'),false);assert.equal(d.observationViews.has('t'),false);d.call=async()=>assert.fail('old round must not send input');const r=await d.action({observation_id:'old',action:'click'},'t',()=>{});assert.ok(r.error);assert.equal(r.observation_id,'new');
});


test('unsupported structured invoke is not dispatched and can fall back without pausing',async()=>{
 const d=new DesktopDriver({}),frame={id:'old',kind:'controls',at:Date.now(),window:'123',pid:7,controls:[{id:'button',name:'Alarm'}]};
 d.inspectCall=async()=>{const e=Error('InvokePattern unavailable; use visual fallback');e.dispatchStatus='not_dispatched';throw e;};
 const r=await d.structuredAction({action:'control_invoke',control_id:'button'},'t',()=>{},'test-full',frame);assert.equal(r.dispatchStatus,'not_dispatched');assert.equal(r.verification.status,'not_performed');assert.match(r.recovery,/其他可用控件|视觉/);
});
test('focus-only post-observation failure reobserves and returns control to Pi',async()=>{
 const d=new DesktopDriver({}),frame={id:'old',kind:'windows',at:Date.now(),windows:[{window:'123',pid:7}]};let observed=0;
 d.inspectCall=async()=>({focused:true});d.inspect=async()=>{throw Error('UIA null reference');};d.observe=async()=>{observed++;return {observation_id:'fresh-screen'};};
 const r=await d.structuredAction({action:'focus_window',window:'123'},'t',()=>{},'test-full',frame);assert.equal(r.dispatchStatus,'returned');assert.equal(r.observation_id,'fresh-screen');assert.equal(r.verification.status,'unknown');assert.equal(observed,1);
});


test('known unsupported invoke is blocked before native dispatch and selection alternative is exposed',async()=>{
 const d=new DesktopDriver({}),frame={id:'current',kind:'controls',at:Date.now(),window:'123',pid:7,controls:[{id:'alarm',name:'闹钟',invoke:false,capabilities:{invoke:false,select:true},allowedActions:['control_select']}]};let calls=0;d.inspectCall=async a=>{calls++;assert.equal(a.action,'select');return {selectionVerified:true};};d.inspect=async()=>({observation_id:'next'});
 const rejected=await d.structuredAction({action:'control_invoke',control_id:'alarm'},'t',()=>{},'test-full',frame);assert.equal(calls,0);assert.equal(rejected.dispatchStatus,'not_dispatched');assert.deepEqual(rejected.allowedActions,['control_select']);
 const selected=await d.structuredAction({action:'control_select',control_id:'alarm'},'t',()=>{},'test-full',frame);assert.equal(calls,1);assert.equal(selected.actionResult.selectionVerified,true);
});


for(const changed of [false,true])test('expired structured target is revalidated before selection; changed='+changed,async()=>{
 const d=new DesktopDriver({}),control={id:'alarm',name:'闹钟',value:null,capabilities:{select:true}};d.frames.set('t',{id:'old',kind:'controls',window:'123',pid:7,at:Date.now()-70000,controls:[control]});let calls=0;
 d.inspect=async()=>{const fresh={observation_id:'fresh',pid:7,foreground:true,controls:[{...control,value:changed?'changed':null}]};d.frames.set('t',{...fresh,id:'fresh',kind:'controls',window:'123',at:Date.now()});return fresh;};d.inspectCall=async()=>{calls++;return {selectionVerified:true};};
 const r=await d.action({action:'control_select',observation_id:'old',control_id:'alarm'},'t',()=>{},'test-full');assert.equal(calls,changed?0:1);assert.equal(r.dispatchStatus,changed?'not_dispatched':'returned');
});

test('bounded fill verifies fields and reports partial failure without replay',async()=>{
 const d=new DesktopDriver({}),frame={id:'a',kind:'controls',at:Date.now(),controls:[{id:'h',writable:true},{id:'m',writable:true}]};d.frames.set('t',frame);let calls=0;d.structuredAction=async a=>{calls++;return a.control_id==='h'?{actionResult:{valueVerified:true}}:{error:'provider failed',dispatchStatus:'unknown'};};const r=await d.action({action:'control_fill',observation_id:'a',fields:[{control_id:'h',text:'15'},{control_id:'m',text:'55'}]},'t',()=>{});assert.equal(calls,2);assert.equal(r.completed.length,1);assert.equal(r.partial,true);assert.equal(r.dispatchStatus,'unknown');
});

test('target toggle state is passed to native instead of blind flip',async()=>{const d=new DesktopDriver({}),frame={id:'o',kind:'controls',window:'123',pid:7,controls:[{id:'switch',capabilities:{toggle:true}}]};let request;d.inspectCall=async a=>{request=a;return {toggleState:'On'};};d.inspect=async()=>({observation_id:'new',controls:[]});await d.structuredAction({action:'control_toggle',control_id:'switch',desired_state:'On'},'t',()=>{},'test-full',frame);assert.equal(request.desiredState,'On');});
