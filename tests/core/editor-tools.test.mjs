import test from 'node:test';import assert from 'node:assert/strict';import http from 'node:http';import {DatabaseSync} from 'node:sqlite';
import {editorTools,decodeEditorTools,generateEditorToolResult} from '../../src/editor-tools.mjs';
import {VoiceEditor,EditorStore} from '../../src/voice-editor.mjs';import {Gateway} from '../../src/gateway.mjs';import {editorToolReply as reply} from '../fixtures/editor-tool-reply.mjs';
const block={id:'p1',version:1,editable:true,text:'会议9点半开始，预算50万元，未经确认不要发送。'};

test('acoustic continuation supersedes an unfinished model request once and preserves all source fragments',async t=>{
 const db=new DatabaseSync(':memory:'),inputs=[];let aborted=false;
 const editor=new VoiceEditor({chatId:'coalesce',store:new EditorStore(db),modelDriven:true,finishOnly:true,generate:async(input,signal)=>{inputs.push(input);if(inputs.length===1)return new Promise((_r,reject)=>signal.addEventListener('abort',()=>{aborted=true;reject(new DOMException('superseded','AbortError'));},{once:true}));return {kind:'append',text:'查询本机内存情况。'};}});t.after(()=>{editor.dispose();db.close();});editor.begin();
 const inputSessionId=editor.state.inputSessionId;editor.receive({inputSessionId,id:'first',revision:1,text:'帮我查一下我'});editor.receive({inputSessionId,id:'tail',revision:1,text:'的电脑内存情况',acousticContinuation:true});
 const deadline=Date.now()+2000;while(editor.running||editor.queue.length){if(Date.now()>deadline)throw Error('coalesce deadline');await new Promise(r=>setTimeout(r,5));}
 assert.equal(aborted,true);assert.equal(inputs.length,2);assert.match(inputs[1].utterance,/帮我查一下我/);assert.match(inputs[1].utterance,/电脑内存/);assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().text,'查询本机内存情况。');assert.equal(editor.state.transcripts.length,2);
});

test('only the current final-review question can be explicitly resolved',()=>{
 const input={phase:'review',reviewQuestion:{id:'q-current'},blocks:[]};
 assert.equal(decodeEditorTools(reply({kind:'clarification_resolved',questionId:'q-current',reason:'后文明确了九点'}),input).kind,'clarification_resolved');
 assert.throws(()=>decodeEditorTools(reply({kind:'clarification_resolved',questionId:'q-old',reason:'旧问题'}),input),/待复核问题/);
 assert.throws(()=>decodeEditorTools(reply({kind:'clarification_resolved',questionId:'q-current',reason:'尚未结束'}),{...input,phase:'dictation'}),/待复核问题/);
});

test('continuation prompt retains full task text cleanup and instance routing instructions',async()=>{
 let prompt;await generateEditorToolResult({utterance:'那个硬盘的容量',acousticContinuation:true,blocks:[]},{next:async messages=>{prompt=messages[0].content;return reply({kind:'append',text:'硬盘容量。'});}},new AbortController().signal);
 assert.match(prompt,/语气词/);assert.match(prompt,/spawn_new_task/);assert.match(prompt,/本次是ASR按时间切开/);
});
const wait=async predicate=>{const end=Date.now()+3000;while(!predicate()){if(Date.now()>end)throw Error('tools deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t,generate){const db=new DatabaseSync(':memory:'),sent=[];const editor=new VoiceEditor({chatId:'tools',store:new EditorStore(db),modelDriven:true,finishOnly:true,generate,dispatch:async intent=>{sent.push(intent);return {workItemId:'controlled'};}});editor.begin();t.after(()=>{editor.dispose();db.close();});return {editor,sent,async say(text){editor.receive({inputSessionId:editor.state.inputSessionId,id:crypto.randomUUID(),text,revision:1});await wait(()=>!editor.running&&!editor.queue.length);}};}

test('task metadata is not automatically copied into the dictated manuscript',async t=>{
 const {editor,say}=fixture(t,async()=>({kind:'dispatch',text:'帮我查一下《快乐天堂》的发行信息。',intent:{route:'spawn_new_task',requirements:'查询《快乐天堂》的发行信息。',readOnly:true,constraints:['只做只读查询，不修改文件']}}));
 await say('帮我查一下快乐天堂的发行信息');
 assert.equal(editor.view().text,'帮我查一下《快乐天堂》的发行信息。');
 assert.equal(editor.state.candidates[0].intent.readOnly,true);
});

test('native editor trusts valid natural edits without regex veto, preserving unrelated facts',async t=>{
 const {editor,say}=fixture(t,(input,signal)=>generateEditorToolResult(input,{next:async()=>reply({kind:'edit',patches:[{id:'p1',version:1,text:block.text.replace('9点半','9点')}]})},signal));
 editor.state.blocks=[structuredClone(block)];await say('你可以把前面说的那个时间稍微提前半小时吗');
 assert.equal(editor.view().text,block.text.replace('9点半','9点'));assert.equal(editor.view().pendingCount,0);assert.equal(editor.state.transcripts[0].outcome,'edit');
});

test('native editor records cleaned tasks without regex approval, dispatches final edited text once',async t=>{
 let calls=0;const {editor,say,sent}=fixture(t,(input,signal)=>generateEditorToolResult(input,{next:async()=>{calls++;return reply(input.blocks.length?{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'查询本机硬盘容量。'}]}:{kind:'dispatch',text:'查询本机内存容量。',intent:{route:'spawn_new_task',requirements:'查询本机内存容量。',readOnly:true}});}},signal));
 await say('呃我想知道的呢就是这个机器它到底有多少内存啊');assert.equal(editor.view().text,'查询本机内存容量。');assert.equal(sent.length,0);
 await say('你刚才那句其实应该说硬盘的容量');assert.equal(calls,2);assert.equal(editor.view().text,'查询本机硬盘容量。');
 const c=editor.state.candidates[0];await assert.rejects(editor.confirmDispatch(c.id),/结束本轮/);await editor.finish();await editor.confirmDispatch(c.id);await editor.confirmDispatch(c.id);
 assert.equal(sent.length,1);assert.match(sent[0].requirements,/硬盘/);assert.ok(!sent[0].requirements.includes('内存'));
});

test('tool schema rejects extra fields, unknown tools, stale targets, duplicate patches and configured-out permissions',()=>{
 const input={blocks:[block]};const edit={kind:'edit',patches:[{id:'p1',version:1,text:'新稿'}]};
 const unknown=reply(edit);unknown.tool_calls[0].function.name='run_command';assert.throws(()=>decodeEditorTools(unknown,input),/工具/);
 const extra=reply(edit);extra.tool_calls[0].function.arguments=JSON.stringify({patches:edit.patches,execute:true});assert.throws(()=>decodeEditorTools(extra,input),/不支持/);
 assert.throws(()=>decodeEditorTools(reply({...edit,patches:[{...edit.patches[0],version:2}]}),input),/版本/);
 assert.throws(()=>decodeEditorTools(reply({kind:'actions',actions:[edit,edit]}),input),/重复/);
 const request=reply({kind:'dispatch',text:'任务',intent:{route:'spawn_new_task',requirements:'任务',desktop:true,shell:true}});
 assert.deepEqual(decodeEditorTools(request,input).intent,{constraints:[],route:'spawn_new_task',requirements:'任务',desktop:false,shell:false});
 assert.equal(decodeEditorTools(request,input,{desktop:true}).intent.desktop,true);
 assert.throws(()=>decodeEditorTools({...reply(edit),finish_reason:'length'},input),/截断/);
 assert.throws(()=>decodeEditorTools(reply({kind:'wait'}),{forceComplete:true}),/不再等待/);
 assert.throws(()=>decodeEditorTools(reply({kind:'dispatch',text:'任务',intent:{route:'interrupt_existing',requirements:'任务',agentId:'made-up'}}),{agents:[]}),/有效/);
});

test('native editor repairs malformed tools once, ignores prose, never falls back to raw JSON',async()=>{
 let calls=0;const events=[];
 const result=await generateEditorToolResult({utterance:'正文',blocks:[]},{next:async(messages,tools,_signal,_delta,options)=>{
  assert.equal(tools.length,editorTools.length);assert.equal(options.toolChoice,'required');calls++;
  if(calls===1)return {content:'{"kind":"append","text":"错误接口"}'};
  assert.match(messages[1].content,/validationError/);return {...reply({kind:'append',text:'整理正文'}),content:'这段旁白不应入稿'};
 }},new AbortController().signal,{onEvent:(name)=>events.push(name)});
 assert.equal(result.text,'整理正文');assert.equal(calls,2);assert.ok(events.includes('tools.repair'));
 calls=0;await assert.rejects(generateEditorToolResult({}, {next:async()=>{calls++;return {content:'{}'};}},new AbortController().signal));assert.equal(calls,2);
 calls=0;await assert.rejects(generateEditorToolResult({}, {next:async()=>{calls++;throw Error('网关 HTTP 401');}},new AbortController().signal));assert.equal(calls,1);
});

test('updating a pending task annotates the edited manuscript without appending a duplicate task',async t=>{
 let revision=false;const {editor,say}=fixture(t,(input,signal)=>generateEditorToolResult(input,{next:async()=>reply(!revision?{kind:'dispatch',text:'会议9点半开始。',intent:{route:'spawn_new_task',requirements:'会议9点半开始。'}}:{kind:'actions',actions:[{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'会议9点开始。'}]},{kind:'dispatch',candidateId:input.taskCandidates[0].id,text:'会议9点开始。',intent:{route:'spawn_new_task',requirements:'会议9点开始。'}}]})},signal));
 await say('帮我准备会议');revision=true;await say('其实提前半小时');assert.equal(editor.view().text,'会议9点开始。');assert.equal(editor.state.blocks.length,1);assert.equal(editor.state.candidates.length,1);
 assert.throws(()=>decodeEditorTools(reply({kind:'dispatch',candidateId:'c1',text:'新增要求',intent:{route:'spawn_new_task',requirements:'新增要求'}}),{taskCandidates:[{id:'c1'}]}),/同时修改/);
});

test('in-flight edits cannot overwrite keyboard changes and failed mixed tools roll back annotations',async t=>{
 let release;const {editor,say}=fixture(t,()=>new Promise(r=>release=r));editor.state.blocks=[structuredClone(block)];const pending=say('前面那句换个表达');await wait(()=>release);
 editor.manual({id:'p1',version:1,text:'用户新稿'});release({kind:'edit',patches:[{id:'p1',version:1,text:'旧回复'}]});await pending;
 assert.equal(editor.view().text,'用户新稿');assert.equal(editor.view().pendingCount,1);
 const snapshot=structuredClone(editor.state);assert.throws(()=>editor.apply({kind:'actions',actions:[{kind:'dispatch',text:'任务',intent:{route:'spawn_new_task',requirements:'任务'}},{kind:'edit',patches:[{id:'absent',version:1,text:'错'}]}]},{id:'mixed',revision:1,text:'混合要求'},new Map(),[]));
 assert.deepEqual(editor.state,snapshot);
 assert.throws(()=>editor.apply({kind:'dispatch',candidateId:'cancelled',text:'迟到任务',intent:{route:'spawn_new_task',requirements:'迟到任务'}},{id:'late-task',revision:1,text:'更正'},new Map(),[]),/任务关联已变化/);assert.deepEqual(editor.state,snapshot);
});

test('production native tool request bypasses JSON response mode and parses fragmented SSE arguments',async t=>{
 const server=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;const b=JSON.parse(body);assert.equal(b.tool_choice,'required');assert.equal(b.parallel_tool_calls,true);assert.equal(b.response_format,undefined);assert.equal(b.tools.length,editorTools.length);
  res.writeHead(200,{'Content-Type':'text/event-stream'});const packets=[{choices:[{delta:{tool_calls:[{index:0,id:'native',type:'function',function:{name:'append_document',arguments:'{"text":'}}]}}]},{choices:[{delta:{tool_calls:[{index:0,function:{arguments:'"真实正文"}'}}]},finish_reason:'tool_calls'}]}];
  const wire=packets.map(p=>'data: '+JSON.stringify(p)+'\n\n').join('')+'data: [DONE]\n\n';const bytes=Buffer.from(wire);for(let i=0;i<bytes.length;i+=7)res.write(bytes.subarray(i,i+7));res.end();});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
 const g=new Gateway(()=>({baseUrl:'http://127.0.0.1:'+server.address().port,model:'fixture',apiKey:'fixture',jsonMode:true}));
 assert.equal((await generateEditorToolResult({blocks:[]},g,new AbortController().signal)).text,'真实正文');
});


test('a complete task is visible while the next unfinished phrase stays pending',async t=>{
 const utterance='帮我查一下这台电脑的整体情况，另外再帮我看一下';
 const calls=[
   ['remember_task',{route:'spawn_new_task',text:'帮我查看这台电脑的整体情况。',requirements:'查看电脑整体情况',constraints:[],readOnly:true}],
   ['wait_for_more',{text:'另外再帮我看一下'}]
 ].map(([name,args],index)=>({id:'partial-'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}));
 const {editor,say,sent}=fixture(t,input=>decodeEditorTools({tool_calls:calls},input));
 await say(utterance);
 assert.equal(editor.view().text,'帮我查看这台电脑的整体情况。');
 assert.equal(editor.state.thought.text,'另外再帮我看一下');
 assert.equal(editor.state.candidates.length,1);
 assert.equal(sent.length,0);
});
