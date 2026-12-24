import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';import {Tools} from '../../src/tools.mjs';
const {DesktopDriver}=createRequire(import.meta.url)('../../desktop/driver.cjs');
test('structured window focus accepts observed controls but refuses unrelated handles',async()=>{
 const d=new DesktopDriver({});d.frames.set('t',{id:'c',at:Date.now(),kind:'controls',window:'42',pid:6,controls:[]});let calls=[];d.inspectCall=async a=>{calls.push(a);return {};};d.inspect=async()=>({observation_id:'fresh'});
 const result=await d.action({observation_id:'c',action:'focus_window',window:'42',permissionMode:'test-full'},'t',()=>{},'interactive');assert.equal(result.actionPerformed,'focus_window');assert.equal(calls[0].expectedPid,6);assert.equal(calls[0].permissionMode,'interactive');
 d.frames.set('t',{id:'c2',at:Date.now(),kind:'controls',window:'42',pid:6,controls:[]});d.observe=async()=>({observation_id:'safe'});
 const denied=await d.action({observation_id:'c2',action:'focus_window',window:'43'},'t',()=>{},'test-full');assert.ok(denied.error);assert.equal(calls.length,1);
});
test('structured input uses observed text and process identity, never model-supplied expected value',async()=>{
 const d=new DesktopDriver({});d.frames.set('t',{id:'c',at:Date.now(),kind:'controls',window:'42',pid:6,controls:[{id:'input',value:'prior',password:false}]});let called;d.inspectCall=async a=>{called=a;return {valueVerified:true};};d.inspect=async()=>({observation_id:'new'});
 await d.action({observation_id:'c',action:'control_set_value',control_id:'input',text:'next',expectedValue:'spoof'},'t',()=>{},'test-full');assert.equal(called.expectedValue,'prior');assert.equal(called.expectedPid,6);
});
test('environment queries use desktop authorization and pass only observed options',async()=>{
 let called;const tools=new Tools({observe:async(...args)=>{called=args;return {};}});const ctx={guard(){},task:{id:'t',permissions:{desktop:false,mode:'interactive'}}};await assert.rejects(tools.execute('desktop_observe',{view:'environment'},ctx),/权限/);ctx.task.permissions.desktop=true;await tools.execute('desktop_observe',{view:'environment',query:'clock'},ctx);assert.equal(called[2].query,'clock');
});
