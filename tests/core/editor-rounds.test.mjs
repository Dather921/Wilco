import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore} from '../../src/voice-editor.mjs';
import {decodeEditorTools} from '../../src/editor-tools.mjs';
import {editorToolReply} from '../fixtures/editor-tool-reply.mjs';
const settle=async editor=>{const end=Date.now()+2500;while(editor.running||editor.queue.length){if(Date.now()>end)throw Error('round deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t,generate){
  const db=new DatabaseSync(':memory:'),dispatches=[],editor=new VoiceEditor({chatId:'main',store:new EditorStore(db),generate,modelDriven:true,finishOnly:true,roundBased:true,dispatch:async intent=>{dispatches.push(intent);return {workItemId:'work-'+intent.requestId};}});
  t.after(()=>{editor.dispose();db.close();});editor.begin({fresh:true});
  return {editor,dispatches,say:(id,text)=>editor.receive({inputSessionId:editor.state.inputSessionId,id,revision:1,text})};
}
test('new speech does not restart in-flight dictation and unstarted tail is consumed once by final review',async t=>{
 let release,activeSignal;const calls=[];
 const {editor,say}=fixture(t,async(input,signal)=>{
  calls.push(input);
  if(input.phase==='review'){
   assert.deepEqual(input.unprocessedSpeech.map(s=>s.text),['保留原始数据','未经确认不要发送']);
   return {kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'明天九点开会，保留原始数据，未经确认不要发送。'}]};
  }
  activeSignal=signal;return new Promise(resolve=>release=()=>resolve({kind:'append',text:'明天九点开会。'}));
 });
 say('one','明天九点开会');
 editor.receive({inputSessionId:editor.state.inputSessionId,id:'two',revision:1,text:'保留原始数据',acousticContinuation:true});
 assert.equal(activeSignal.aborted,false);editor.prepareFinish();say('three','未经确认不要发送');
 const finishing=editor.finish();release();await finishing;
 assert.equal(calls.length,2);assert.equal(editor.state.pending.length,0);assert.equal(editor.state.status,'finalized');assert.match(editor.view().text,/未经确认不要发送/);
});

test('review with explicit dependency coverage avoids an additional planning model request',async t=>{
 const calls=[];const {editor,say}=fixture(t,async input=>{
  calls.push(input.phase);
  if(input.phase==='review')return {kind:'actions',actions:input.taskCandidates.map(c=>({kind:'dependencies',candidateId:c.id,afterCandidateIds:[]}))};
  return {kind:'actions',actions:['查内存','查天气'].map(text=>({kind:'dispatch',text,intent:{route:'spawn_new_task',requirements:text}}))};
 });say('a','查内存，另外查天气');await settle(editor);await editor.finish();assert.deepEqual(calls,['dictation','review']);assert.equal(editor.state.status,'finalized');assert.ok(editor.state.candidates.every(c=>c.afterCandidateIds.length===0));
});

test('retrying a failed final review retains raw tails and excludes internal review instructions',async t=>{
 let attempt=0;const {editor,say}=fixture(t,async input=>{
  if(input.phase==='review'){
   if(!attempt++)throw Error('temporary model failure');
   assert.ok(input.unprocessedSpeech.every(s=>!s.text.includes('复核完整')));
   return {kind:'append',text:'明天九点开会，保留原始数据。'};
  }
  return {kind:'noop'};
 });say('a','明天九点开会');await settle(editor);editor.prepareFinish();say('b','保留原始数据');await editor.finish();assert.equal(editor.state.status,'interrupted');assert.ok(editor.state.pending.some(p=>p.text==='保留原始数据'));
 editor.retry();await editor.finish();assert.equal(editor.state.status,'finalized');assert.equal(editor.state.pending.length,0);assert.match(editor.view().text,/原始数据/);
});
test('dictation defers all questions and reviews complete source after explicit finish',async t=>{
  const inputs=[],feedback=[];
  const {editor,say}=fixture(t,async input=>{inputs.push(input);return input.phase==='review'?{kind:'actions',actions:[{kind:'append',text:'明天上午九点开会。'},{kind:'clarification_resolved',questionId:input.reviewQuestion.id,reason:'后文明确九点'}]}:{kind:'question',question:'几点？'};});
  editor.on('feedback',f=>feedback.push(f));say('one','呃明天开会');await settle(editor);say('two','九点吧');await settle(editor);
  assert.equal(editor.state.question,null);assert.equal(feedback.length,0);
  await editor.finish();assert.equal(editor.state.status,'finalized');assert.equal(editor.view().text,'明天上午九点开会。');
  assert.match(inputs.at(-1).reviewSource,/明天开会\n九点吧/);assert.equal(feedback.length,0);
});

test('a deferred ambiguous assignment survives final rewriting until explicitly resolved',async t=>{
 const {editor,say,dispatches}=fixture(t,async input=>input.phase==='review'?{kind:'append',text:'下周在公园办活动，请帮我处理。'}:{kind:'question',question:'你要活动计划还是备忘录？'});
 say('a','下周在公园办活动，请帮我处理');await settle(editor);const questionId=editor.state.deferredQuestion.id;
 await editor.finish();assert.equal(editor.state.status,'awaiting_clarification');assert.equal(editor.state.question.id,questionId);assert.equal(dispatches.length,0);
});
test('clarification answer is accumulated across pauses and applied only after end',async t=>{
  const inputs=[];
  const {editor,say,dispatches}=fixture(t,async input=>{
    inputs.push(input);
    if(input.phase==='review')return {kind:'question',question:'你想修改哪一场会议？'};
    if(input.phase==='clarification_review'){
      assert.equal(input.question.text,'你想修改哪一场会议？');assert.match(input.utterance,/第一场\n第二场不变/);
      return {kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'第一场九点，第二场十点。'}]};
    }
    return {kind:'append',text:'第一场九点半，第二场十点。'};
  });
  say('one','第一场九点半，第二场十点，把会议时间改成九点');await settle(editor);await editor.finish();
  assert.equal(editor.state.status,'awaiting_clarification');assert.equal(dispatches.length,0);
  const docId=editor.state.id;editor.begin({fresh:true});assert.equal(editor.state.id,docId);assert.equal(editor.state.roundPhase,'clarification');
  say('answer1','第一场');say('answer2','第二场不变');assert.equal(inputs.length,2);assert.ok(!editor.view().text.includes('不变'));
  await editor.finish();assert.equal(editor.state.status,'finalized');assert.equal(editor.view().text,'第一场九点，第二场十点。');
  assert.equal(editor.state.transcripts.at(-1).round,'clarification');assert.equal(editor.state.answerPreview,'');
  await editor.finish();assert.equal(inputs.length,3);
});
test('clarification keeps the original instruction across follow-ups and resolves only the active answer with an edit',async t=>{
  const {editor,say}=fixture(t,async input=>{
    if(input.phase==='review')return {kind:'question',question:'哪一场？'};
    if(input.phase!=='clarification_review')return {kind:'append',text:'第一场九点半，第二场十点半。'};
    if(input.utterance==='上午的')return {kind:'question',question:'两场都在上午，具体哪一场？'};
    assert.match(input.question.instruction,/改成九点.*\n上午的/);
    const resolve={kind:'clarification_resolved',questionId:input.question.id,reason:'用户说第一场'};
    assert.throws(()=>decodeEditorTools(editorToolReply(resolve),input),/仅关闭/);
    assert.throws(()=>decodeEditorTools(editorToolReply({...resolve,questionId:'stale'}),input),/已变化/);
    const edit={kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'第一场九点，第二场十点半。'}]};
    return decodeEditorTools(editorToolReply({kind:'actions',actions:[edit,resolve]}),input);
  });
  say('start','把会议时间改成九点');await settle(editor);await editor.finish();
  for (const answer of ['上午的','第一场']) {
    assert.equal(editor.state.status,'awaiting_clarification');
    editor.begin({fresh:true});
    say(answer,answer);
    assert.equal(editor.state.question,null);
    await editor.finish();
  }
  assert.equal(editor.state.status,'finalized');
  assert.equal(editor.view().text,'第一场九点，第二场十点半。');
});

test('final dependency plan submits prerequisites first without merging agent identities',async t=>{
  const {editor,say,dispatches}=fixture(t,async input=>{
    if(input.phase==='review')return {kind:'noop'};
    if(input.phase==='dependencies')return {kind:'dependencies',candidateId:input.taskCandidates[1].id,afterCandidateIds:[input.taskCandidates[0].id]};
    return {kind:'actions',actions:['查内存','查硬盘'].map(text=>({kind:'dispatch',text,intent:{route:'spawn_new_task',requirements:text,readOnly:true}}))};
  });say('one','先帮我查内存，然后再查硬盘');await settle(editor);assert.equal(dispatches.length,0);await editor.finish();
  const [first,second]=editor.state.candidates;await editor.confirmDispatch(second.id);await editor.confirmDispatch(first.id);
  assert.equal(dispatches.length,2);assert.equal(dispatches[0].requirements,'查内存');assert.deepEqual(dispatches[1].dependencyIds,['work-'+first.id]);
});

test('withdrawing the mistaken interview assignment leaves background and one live route task',async t=>{
  const phases=[];
  const {editor,say,dispatches}=fixture(t,async input=>{
    phases.push(input.phase);
    if(input.phase==='review'){
      assert.equal(input.taskCandidates.length,1);
      return {kind:'noop'};
    }
    if(input.utterance==='删掉准备面试的任务，只要查路线'){
      const block=input.blocks.find(b=>b.text==='帮我准备面试');
      return {kind:'edit',patches:[{id:block.id,version:block.version,text:''}]};
    }
    if(input.utterance==='我要去天津面试')return {kind:'append',text:input.utterance};
    return {kind:'dispatch',text:input.utterance,intent:{route:'spawn_new_task',requirements:input.utterance}};
  });
  for(const [id,text] of ['帮我准备面试','我要去天津面试','查路线和打车时间','删掉准备面试的任务，只要查路线'].entries()){
    say(String(id),text);await settle(editor);
  }
  assert.equal(editor.state.blocks.find(b=>b.text==='我要去天津面试').taskCandidateId,undefined);
  assert.equal(editor.proposedTasks().length,1);
  await editor.finish();
  assert.ok(!phases.includes('dependencies'));
  assert.equal(editor.state.candidates[0].status,'cancelled');
  await editor.confirmDispatch(editor.state.candidates[1].id);
  assert.equal(dispatches.length,1);
  assert.match(dispatches[0].requirements,/^查路线和打车时间/);
  assert.match(dispatches[0].requirements,/我要去天津面试/);
  assert.doesNotMatch(editor.view().text,/准备面试的任务|帮我准备面试/);
});
test('dependency tools reject cycles transactionally and unknown or cross-phase IDs',t=>{
  const {editor}=fixture(t,async()=>({kind:'noop'}));editor.state.candidates=[{id:'a',status:'proposed'},{id:'b',status:'proposed'}];
  assert.throws(()=>editor.apply({kind:'actions',actions:[{kind:'dependencies',candidateId:'a',afterCandidateIds:['b']},{kind:'dependencies',candidateId:'b',afterCandidateIds:['a']}]},{id:'plan'},new Map(),[]),/成环/);
  assert.equal(editor.state.candidates[0].afterCandidateIds,undefined);
  assert.throws(()=>decodeEditorTools({tool_calls:[{id:'x',type:'function',function:{name:'set_task_dependencies',arguments:'{"candidateId":"a","afterCandidateIds":["b"]}'}}]},{phase:'dictation',taskCandidates:editor.state.candidates}),/依赖目标无效/);
});


test('finishing takes over a stuck incremental request and fences its late response',async t=>{
 let release;
 const {editor,say}=fixture(t,async input=>{
  if(input.phase==='review'){
   assert.deepEqual(input.unprocessedSpeech.map(item=>item.text),['先记下会议在二楼','签到九点']);
   return {kind:'append',text:'会议在二楼，九点签到。'};
  }
  return new Promise(resolve=>{release=resolve;});
 });
 say('first','先记下会议在二楼');
 say('second','签到九点');
 await editor.finish({timeoutMs:3000});
 assert.equal(editor.state.status,'finalized');
 assert.equal(editor.state.pending.length,0);
 release({kind:'append',text:'过期结果'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(editor.view().text,'会议在二楼，九点签到。');
});
