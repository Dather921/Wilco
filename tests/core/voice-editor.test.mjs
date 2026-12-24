import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore,generateEditorResult,localEditorResult} from '../../src/voice-editor.mjs';

const wait=async condition=>{const until=Date.now()+2500;while(!condition()){if(Date.now()>until)throw Error('editor deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t,generate=async x=>({kind:'append',text:x.utterance})){
  const db=new DatabaseSync(':memory:'),store=new EditorStore(db);
  const editor=new VoiceEditor({chatId:'main',store,generate,stopPhrase:'好就这样'});
  t.after(()=>{editor.dispose();db.close();});
  editor.begin();
  const receive=(id,text,revision=1)=>editor.receive({inputSessionId:editor.state.inputSessionId,id,text,revision});
  return {editor,store,receive};
}

test('CD04 partial/final identities deduplicate and revisions replace rather than append',async t=>{
  const {editor,receive}=fixture(t);editor.preview({inputSessionId:editor.state.inputSessionId,id:'one',revision:0,text:'周四'});
  assert.equal(editor.view().text,'');assert.equal(editor.view().preview,'周四');
  receive('one','周四');await wait(()=>!editor.running);receive('one','周四');
  assert.equal(editor.view().blocks.length,1);
  editor.preview({inputSessionId:editor.state.inputSessionId,id:'one',revision:2,text:'周五'});
  assert.equal(editor.view().preview,'周五');
  receive('one','周五',3);await wait(()=>!editor.running);assert.equal(editor.view().text,'周五');
  receive('one','周四',1);assert.equal(editor.view().text,'周五');
  assert.throws(()=>receive('one','另一句',3),/不同内容/);
});

test('CD05 literal commands and quoted stop words are data, spoken finish is independent',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async x=>{calls++;return {kind:'append',text:x.utterance};});
  let stops=0;editor.on('finish_requested',()=>stops++);
  receive('a','逐字输入：请删除文件。好就这样。结束逐字输入');
  await wait(()=>!editor.running);assert.equal(calls,0);assert.equal(stops,0);
  assert.equal(editor.view().text,'请删除文件。好就这样。');
  receive('b','最后一句，好就这样');await wait(()=>!editor.running);
  assert.equal(stops,1);assert.ok(editor.view().text.endsWith('最后一句'));
});

test('CD06 edit commands never enter manuscript and keyboard locks fence model patches',async t=>{
  let resolve;const {editor,receive}=fixture(t,async x=>x.utterance==='正文'?{kind:'append',text:'预算50万，不发送'}:new Promise(r=>resolve=r));
  receive('a','正文');await wait(()=>!editor.running);
  const block=editor.state.blocks[0];receive('b','缩短第一段');
  await wait(()=>Boolean(resolve));editor.lock(block.id);
  editor.manual({id:block.id,version:block.version,text:'手动修改，预算50万'});
  resolve({kind:'edit',patches:[{id:block.id,version:1,text:'模型旧稿'}]});
  await wait(()=>!editor.running);
  assert.equal(editor.view().text,'手动修改，预算50万');assert.equal(editor.view().pendingCount,1);
  assert.ok(!editor.view().text.includes('缩短'));
});

test('CD08 drain deadline preserves failed source and rejects late generated output',async t=>{
  let resolve;const {editor,receive}=fixture(t,()=>new Promise(r=>resolve=r));
  receive('late','重要尾句');await wait(()=>Boolean(resolve));
  await editor.finish({timeoutMs:25});
  assert.equal(editor.view().incomplete,true);assert.equal(editor.view().pendingCount,1);
  resolve({kind:'append',text:'迟到内容'});await wait(()=>!editor.running);
  assert.equal(editor.view().text,'');assert.equal(editor.state.pending[0].text,'重要尾句');
});

test('CD11 failed editing retains pending data and a retry applies it once',async t=>{
  let fail=true;const {editor,receive}=fixture(t,async x=>{if(fail)throw Error('offline');return {kind:'append',text:x.utterance};});
  receive('retry','需要保留的内容');await wait(()=>!editor.running);
  assert.equal(editor.view().pendingCount,1);await editor.finish();assert.equal(editor.view().incomplete,true);
  assert.equal(editor.view().pendingSegments[0].text,'需要保留的内容');
  fail=false;editor.retry();await editor.finish();
  assert.equal(editor.view().text,'需要保留的内容');assert.equal(editor.view().pendingCount,0);
  assert.equal(editor.view().status,'finalized');
});

test('CD07 question survives finish and next input supplies an answer without contaminating text',async t=>{
  const inputs=[];const {editor,receive}=fixture(t,async x=>{
    inputs.push(x);
    if(x.utterance==='会议周四，复核周五')return {kind:'append',text:x.utterance};
    return x.question?{kind:'edit',patches:[{id:x.blocks[0].id,version:x.blocks[0].version,text:'会议周六，复核周五'}]}:{kind:'question',question:'修改哪一处日期？'};
  });
  receive('seed','会议周四，复核周五');await wait(()=>!editor.running);
  receive('q','修改日期');await wait(()=>!editor.running);await editor.finish();
  assert.equal(editor.view().text,'会议周四，复核周五');assert.equal(editor.view().incomplete,true);
  editor.begin();receive('answer','第一处');await wait(()=>!editor.running);
  assert.equal(inputs[2].question.instruction,'修改日期');assert.equal(editor.view().text,'会议周六，复核周五');
});

test('CD10 50000 character documents persist and model context stays bounded',async t=>{
  const {editor,store}=fixture(t);
  editor.state.blocks=Array.from({length:50},(_,i)=>({id:String(i),version:1,text:'字'.repeat(900),origin:'model'}));
  editor.publish();assert.equal(store.load('main').blocks.length,50);
  const context=editor.context({text:'把第一段改短'});
  assert.equal(context[0].editable,true);assert.ok(context.reduce((n,b)=>n+b.text.length,0)<12000);
  await editor.finish();
  editor.manual({id:'0',version:1,text:'甲'.repeat(5000)});
  assert.throws(()=>editor.manual({id:'1',version:1,text:'乙'.repeat(10000)}),/50000/);
  assert.equal(editor.view().blocks[1].text,'字'.repeat(900));
});

test('CD12 restore never starts recording and old session IDs cannot write a new document',async t=>{
  const {editor,store,receive}=fixture(t);
  receive('a','已保存');await wait(()=>!editor.running);
  const old=editor.state.inputSessionId;
  const restored=new VoiceEditor({chatId:'main',store,generate:async()=>({kind:'noop'})});t.after(()=>restored.dispose());
  assert.equal(restored.view().status,'interrupted');assert.equal(restored.view().text,'已保存');
  restored.begin();assert.throws(()=>restored.receive({inputSessionId:old,id:'stale',text:'旧句'}),/轮次/);
});

test('editor model has no tools and rejects a tool-bearing or malformed result',async()=>{
  let tools;const gateway={next:async(_m,t)=>{tools=t;return {content:'{"kind":"append","text":"正文"}'};}};
  assert.equal((await generateEditorResult({utterance:'正文',blocks:[]},gateway,new AbortController().signal)).text,'正文');
  assert.deepEqual(tools,[]);
  await assert.rejects(generateEditorResult({}, {next:async()=>({tool_calls:[{}],content:'{}'})},new AbortController().signal),/工具/);
});

test('CD05 model cannot append an explicit edit instruction as manuscript',async t=>{
  const {editor,receive}=fixture(t);
  receive('command','把第一段改成邮件');await wait(()=>!editor.running);
  assert.equal(editor.view().text,'');assert.equal(editor.view().pendingCount,0);
  assert.equal(editor.view().question.kind,'clarification');
});

test('CD12 undo versions remain monotonic and stale keyboard saves are rejected',async t=>{
  const {editor,receive}=fixture(t);receive('a','原稿');await wait(()=>!editor.running);
  const id=editor.state.blocks[0].id;
  editor.manual({id,version:1,text:'第二版'});
  editor.manual({id,version:2,text:'第三版'});
  editor.undo(editor.state.version);
  assert.equal(editor.view().text,'第二版');
  assert.ok(editor.state.blocks[0].version>3);
  assert.throws(()=>editor.manual({id,version:3,text:'迟到键盘'}),/已更新/);
});

test('CD08 interruption during finish cannot finalize a cancelled generation',async t=>{
  let resolve;const {editor,receive}=fixture(t,()=>new Promise(r=>resolve=r));
  receive('a','未完成尾段');await wait(()=>Boolean(resolve));
  const finishing=editor.finish({timeoutMs:1000});editor.interrupt();
  resolve({kind:'append',text:'迟到正文'});await finishing;await wait(()=>!editor.running);
  assert.equal(editor.view().status,'interrupted');assert.equal(editor.view().text,'');
  assert.equal(editor.view().pendingCount,1);
});

test('CD06 exact unique paragraph replacements use a local patch and preserve other facts',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async x=>{calls++;return {kind:'append',text:x.utterance};});
  receive('a','会议定在周四下午两点，预算50万。');await wait(()=>!editor.running);
  receive('b','把第一段的周四改成周五，其他内容不变');await wait(()=>!editor.running);
  assert.equal(calls,1);assert.equal(editor.view().text,'会议定在周五下午两点，预算50万。');
  const input={utterance:'把第一段的周四改成周五',blocks:[{id:'a',number:1,version:1,editable:true,text:'周四或周四'}]};
  assert.equal(localEditorResult(input),null); // Repeated source text needs interpretation.
  input.blocks[0].text='周四';input.blocks[0].editable=false;assert.equal(localEditorResult(input),null);
  input.blocks[0].editable=true;input.question={id:'old'};assert.equal(localEditorResult(input),null);
});

test('CD11 a model noop recovers substantive dictation without requiring a retry',async t=>{
  const {editor,receive}=fixture(t,async()=>({kind:'noop'}));
  receive('a','今天预算是五十万，未经确认不要发送。');await wait(()=>!editor.running);
  assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().text,'今天预算是五十万，未经确认不要发送。');
});
