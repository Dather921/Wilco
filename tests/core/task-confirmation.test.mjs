import test from 'node:test';import assert from 'node:assert/strict';
import {TaskConfirmation} from '../../src/task-confirmation.mjs';
test('candidate cannot execute before a new explicit confirmation; changes invalidate it',async()=>{
 let context='a',version=1,proposals=0,applied=0;
 const gate=new TaskConfirmation({enabled:()=>true,context:()=>context,get:()=>({version}),onProposal:()=>proposals++});
 const offer=()=>assert.throws(()=>gate.require({operation:'revise',taskId:'t',goal:'红色',sourceId:'s1'}),/任务候选/);
 offer();assert.equal(await gate.input('好的改成绿色','s2',()=>applied++),null);assert.equal(gate.pending,null);
 offer();assert.equal((await gate.input('取消','s2',()=>applied++)).state,'cancelled');
 offer();version++;await assert.rejects(gate.input('确认执行','s2',()=>applied++),/过期/);
 offer();context='b';await assert.rejects(gate.input('确认执行','s2',()=>applied++),/过期/);
 offer();await assert.rejects(gate.input('确认执行','s1',()=>applied++),/过期/);
 offer();assert.equal((await gate.input('确认执行','s2',()=>++applied)).task,1);
 assert.equal(await gate.input('确认执行','s3',()=>++applied),null);assert.equal(applied,1);assert.equal(proposals,6);
});

for(const change of ['close','new-input','context','version'])test(`confirmation rechecks ${change} before an asynchronous commit`,async()=>{
 let context='a',version=1,commits=0,release;
 const gate=new TaskConfirmation({enabled:()=>true,context:()=>context,get:()=>({version}),onProposal:()=>{}});
 assert.throws(()=>gate.require({operation:'revise',taskId:'t',goal:'red',sourceId:'one'}));
 const pending=gate.input('确认执行','two',async(_p,guard)=>{await new Promise(r=>release=r);guard();commits++;});
 if(change==='close')gate.clear();else if(change==='new-input')await gate.input('先别执行','three',()=>{});else if(change==='context')context='b';else version++;
 release();await assert.rejects(pending,/过期|更新|取消/);assert.equal(commits,0);
});

test('a different operation cannot borrow an in-flight confirmation',async()=>{
 let release;const gate=new TaskConfirmation({enabled:()=>true,context:()=>'',get:()=>({version:1}),onProposal:()=>{}});
 assert.throws(()=>gate.require({operation:'create',goal:'red',sourceId:'one'}));
 const pending=gate.input('确认执行','two',async()=>{await new Promise(r=>release=r);});
 assert.throws(()=>gate.require({operation:'create',goal:'blue',sourceId:'two'}),/提交|确认/);
 assert.equal(gate.pending,null);release();await pending;
});

for(const [text,index] of [['蓝色',1],['选蓝色',1],['第二个',1],['确认选择',0],['红色',0],['绿色',2]])test(`candidate choice ${text} binds the selected goal`,async()=>{
 let result;const gate=new TaskConfirmation({enabled:()=>true,context:()=>'',get:()=>({version:1}),onProposal:()=>{}});
 const options=text==='确认选择'?[{label:'保留标题',goal:'红色要求'}]:[{label:'保留标题',goal:'红色要求'},{label:'另一个方案',goal:'蓝色要求'},{label:'最后方案',goal:'绿色要求'}];
 assert.throws(()=>gate.require({operation:'create',goal:'默认',options,sourceId:'first'}));await gate.input(text,'second',p=>{result=p.goal;});assert.equal(result,options[index].goal);
});
test('generic confirmation with multiple candidates keeps the proposal and never guesses',async()=>{
 let commits=0;const gate=new TaskConfirmation({enabled:()=>true,context:()=>'',get:()=>({version:1}),onProposal:()=>{}});
 assert.throws(()=>gate.require({operation:'create',goal:'默认',options:[{label:'第一种',goal:'one'},{label:'第二种',goal:'two'}],sourceId:'first'}));const id=gate.pending.id;
 assert.equal((await gate.input('确认选择','second',()=>commits++)).state,'choose');assert.equal(gate.pending.id,id);assert.equal(commits,0);
 assert.equal(await gate.input('把红色改成绿色','third',()=>commits++),null);assert.equal(gate.pending,null);assert.equal(commits,0);
});
