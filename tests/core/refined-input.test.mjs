import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore} from '../../src/voice-editor.mjs';import {TurnCoordinator} from '../../src/turn-coordinator.mjs';import {decodeEditorTools} from '../../src/editor-tools.mjs';
const wait=async p=>{const end=Date.now()+2500;while(!p()){if(Date.now()>end)throw Error('refined input deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t,generate){const db=new DatabaseSync(':memory:'),editor=new VoiceEditor({chatId:'main',store:new EditorStore(db),modelDriven:true,finishOnly:true,generate});editor.begin();t.after(()=>{editor.dispose();db.close();});return {editor,async say(text){editor.receive({inputSessionId:editor.state.inputSessionId,id:crypto.randomUUID(),text});await wait(()=>!editor.running&&!editor.queue.length);}};}

test('successive standalone waits retain the request scope even when model text is a suffix or cleaned text',async t=>{
 const inputs=[];const {editor,say}=fixture(t,async input=>{inputs.push(input);return {kind:'wait',text:input.utterance.slice(-4)};});
 await say('呃帮我看一下我最近使用过的文件里有没有');await say('你有没有这个');await say('呃');
 assert.match(editor.state.thought.text,/帮我看一下我最近使用过的文件/);assert.match(editor.state.thought.text,/你有没有这个/);
 const call={id:'w',type:'function',function:{name:'wait_for_more',arguments:JSON.stringify({text:'帮我看一下最近的文件'})}};
 assert.equal(decodeEditorTools({tool_calls:[call]},{utterance:'呃帮我看一下呃最近的文件'}).kind,'wait');
 assert.match(inputs[2].unfinishedThought.text,/最近使用过的文件/);
});

test('inference backlog is coalesced and all source fragments are consumed exactly once',async t=>{
 let release;const inputs=[];const {editor}=fixture(t,async input=>{inputs.push(input);if(inputs.length===1)await new Promise(r=>release=r);return {kind:'append',text:input.utterance};});
 const send=(id,text)=>editor.receive({inputSessionId:editor.state.inputSessionId,id,text});send('one','会议安排');await wait(()=>release);
 send('two','明天上午');send('three','九点开始');send('four','预算十五万元');release();await wait(()=>!editor.running&&!editor.queue.length);
 assert.equal(inputs.length,2);assert.equal(inputs[1].fragments.length,3);assert.match(inputs[1].utterance,/明天上午\n九点开始/);
 assert.equal(editor.view().pendingCount,0);assert.ok(editor.state.transcripts.every(s=>s.outcome==='append'));
});

test('whole ordinary document stays editable beyond last four blocks while selection locks remain protected',async t=>{
 const {editor}=fixture(t,async()=>({kind:'noop'}));editor.state.blocks=Array.from({length:12},(_,i)=>({id:'b'+i,version:1,text:'第'+i+'块原有事实'}));editor.lock('b4');
 const context=editor.context({text:'整体整理并合并同一段里的碎句'});assert.equal(context.length,12);assert.ok(context[0].editable);assert.equal(context[4].editable,false);assert.equal(context[4].text,'第4块原有事实');
});

test('revision of a coalesced fragment retries siblings rather than leaving a permanent pending tail',async t=>{
 const releases=[],inputs=[];const {editor}=fixture(t,async input=>{inputs.push(input);if(inputs.length<3)await new Promise(r=>releases.push(r));return {kind:'append',text:input.utterance};});
 const send=(id,text,revision=1)=>editor.receive({inputSessionId:editor.state.inputSessionId,id,text,revision});send('head','开头');await wait(()=>releases.length===1);send('a','预算十五万');send('b','负责人张伟');releases[0]();await wait(()=>releases.length===2);send('b','负责人张玮',2);releases[1]();await wait(()=>!editor.running&&!editor.queue.length);
 assert.equal(inputs.length,3);assert.equal(editor.view().pendingCount,0);assert.ok(!editor.view().text.includes("未经确认不要发送"));assert.match(editor.view().text,/张玮/);assert.ok(!editor.view().text.includes('张伟'));
});

for(const kind of ['append','dispatch','question','edit'])test('a consumed wait never leaks into the next input after '+kind,async t=>{
 const inputs=[];const {editor,say}=fixture(t,async input=>{inputs.push(input);if(inputs.length===1)return {kind:'wait'};if(inputs.length===2){if(kind==='dispatch')return {kind,text:'查询硬盘容量',intent:{route:'spawn_new_task',requirements:'查询硬盘容量',readOnly:true}};if(kind==='question')return {kind,question:'要修改哪段？'};if(kind==='edit')return {kind,patches:[{id:'seed',version:1,text:'新内容'}]};return {kind,text:'完整正文'};}return {kind:'append',text:'下一段'};});
 if(kind==='edit')editor.state.blocks=[{id:'seed',version:1,text:'原内容'}];
 await say('未处理的前半句');assert.ok(editor.state.thought);await say('后半句');assert.equal(editor.state.thought,null);assert.equal(editor.view().pendingCount,0);
 editor.state.question=null;await say('下一段');assert.equal(inputs[2].utterance,'下一段');assert.equal(inputs[2].unfinishedThought,null);
});

test('stable prefix appears before final and final from an old item cannot clear the new preview',async t=>{
 const {editor,say}=fixture(t,async input=>({kind:'append',text:input.utterance}));const session=editor.state.inputSessionId;
 editor.preview({inputSessionId:session,id:'old',revision:1,text:'今天会议讨论预算以及下一周的具体计划'});editor.preview({inputSessionId:session,id:'old',revision:2,text:'今天会议讨论预算以及下一周的具体计划和安排'});
 assert.ok(editor.state.previewStable>8);editor.preview({inputSessionId:session,id:'new',revision:1,text:'正在说新的一段'});
 editor.receive({inputSessionId:session,id:'old',revision:3,text:'今天会议讨论预算'});await wait(()=>!editor.running);assert.equal(editor.state.preview,'正在说新的一段');await say('最后一句');
});

test('spoken completion bypasses a slow model and contextual finish tool is a distinct operation',async t=>{
 let calls=0,finishes=0;const {editor,say}=fixture(t,async()=>{calls++;return {kind:'append',text:'正文'};});editor.on('finish_requested',()=>finishes++);
 await say('说完了');assert.equal(calls,0);assert.equal(finishes,1);assert.equal(editor.view().text,'');
 const result=decodeEditorTools({tool_calls:[{id:'finish',type:'function',function:{name:'finish_input',arguments:'{}'}}]},{turnPrompt:{text:'你说完了吗？'}});assert.equal(result.kind,'finish');
 assert.throws(()=>decodeEditorTools({tool_calls:[{id:'finish',type:'function',function:{name:'finish_input',arguments:'{}'}}]},{forceComplete:true}),/不重复结束/);
});

test('completed prefixes become manuscript while only an explicit raw tail remains waiting',async t=>{
 let n=0;const {editor,say}=fixture(t,async input=>++n===1?{kind:'actions',actions:[{kind:'append',text:'每周五汇总工作进度。'},{kind:'wait',text:'保留'}]}:{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'每周五汇总工作进度，保留所有原始数据。'}]});
 await say('每周五汇总工作进度保留');assert.equal(editor.view().text,'每周五汇总工作进度。');assert.equal(editor.state.thought.text,'保留');await say('所有原始数据');assert.equal(editor.state.thought,null);assert.equal(editor.state.blocks.length,1);assert.match(editor.view().text,/保留所有原始数据/);
});

test('completion prompts back off across speech onsets and stop after two for the same thought',async t=>{
 const {editor,say}=fixture(t,async()=>({kind:'wait'}));const turns=new TurnCoordinator({editor,waitMs:25});t.after(()=>turns.dispose());let prompts=0;editor.on('feedback',f=>{if(f.text==='你说完了吗？')prompts++;});turns.start();await say('如果明天');await wait(()=>prompts===1);
 turns.speech(true);assert.equal(editor.state.question,null);assert.ok(editor.state.lastContinuation);turns.speech(false);await new Promise(r=>setTimeout(r,30));assert.equal(prompts,1);await wait(()=>prompts===2);
 turns.speech(true);turns.speech(false);await new Promise(r=>setTimeout(r,130));assert.equal(prompts,2);
});

for(const remove of [false,true])test('task constraints survive manuscript rewrites unless explicitly replaced: '+remove,async t=>{
 let step=0,sent;const {editor,say}=fixture(t,async input=>++step===1?{kind:'dispatch',text:'写预算15万元的会议通知',intent:{route:'spawn_new_task',requirements:'写预算15万元的会议通知，未经确认不要发送',constraints:['未经确认不要发送']}}:{kind:'actions',actions:[{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'写预算12万元的会议通知'}]},{kind:'dispatch',candidateId:input.taskCandidates[0].id,text:'会议通知',replaceConstraints:remove,intent:{route:'spawn_new_task',requirements:'写预算12万元的会议通知',constraints:[]}}]});
 editor.dispatch=async intent=>{sent=intent;return {workItemId:'stub'};};await say('写会议通知');assert.ok(!editor.view().text.includes("\u672a\u7ecf\u786e\u4e0d\u8981\u53d1\u9001"));await say(remove?'改为12万元，并取消原来的发送限制':'改为12万元，其他不变');await editor.finish();await editor.confirmDispatch(editor.state.candidates[0].id);assert.match(sent.requirements,/12万元/);assert.ok(!sent.requirements.includes('15万元'));assert.equal(sent.requirements.includes('未经确认不要发送'),!remove);
});
