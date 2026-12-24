import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore,separateEditorControl} from '../../src/voice-editor.mjs';import {TurnCoordinator} from '../../src/turn-coordinator.mjs';
import {naturalCorrection,naturalDeletion,editInstruction,timeValue} from '../../src/manuscript-actions.mjs';
const wait=async fn=>{const end=Date.now()+2500;while(!fn()){if(Date.now()>end)throw Error('workbench deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t,generate=async x=>({kind:'append',text:x.utterance}),options={}){
  const db=new DatabaseSync(':memory:'),editor=new VoiceEditor({chatId:'main',store:new EditorStore(db),generate,...options});editor.begin();
  t.after(()=>{editor.dispose();db.close();});
  return {editor,receive:(text,id=crypto.randomUUID())=>editor.receive({inputSessionId:editor.state.inputSessionId,id,revision:1,text})};
}
test('CD15 natural time replacement finds normalized time, preserves facts, and asks on ambiguity',()=>{
  const blocks=[{id:'a',version:3,number:1,editable:true,text:'张伟将在9:30开会，预算50万，未经确认不发送。'}];
  const result=naturalCorrection({utterance:'把9点半改成9点',blocks});
  assert.equal(result.patches[0].text,'张伟将在9点开会，预算50万，未经确认不发送。');
  assert.equal(timeValue('九点半'),570);assert.equal(timeValue('09:30'),570);
  blocks[0].text+='第二场9:30。';assert.equal(naturalCorrection({utterance:'把9点半改成9点',blocks}).kind,'question');
});
test('CD15 glyph evidence corrects names, but identical references ask rather than guess',()=>{
  const blocks=[{id:'a',version:1,editable:true,text:'张伟负责说明。'}];
  assert.equal(naturalCorrection({utterance:'张伟的伟，改成王字旁的玮',blocks}).patches[0].text,'张玮负责说明。');
  assert.equal(naturalCorrection({utterance:'不是伟大的伟，是杨伟的伟',blocks}).kind,'question');
  assert.equal(naturalCorrection({utterance:'张伟的伟，不是伟大的伟，是杨伟的伟',blocks}).kind,'question');
});
test('CD07 incomplete thought waits, asks once, extends, and combines continuation without question leakage',async t=>{
  const {editor,receive}=fixture(t),turns=new TurnCoordinator({editor,waitMs:35});t.after(()=>turns.dispose());
  turns.start();turns.speech(true);turns.speech(false);receive('如果明天下雨的话');
  await wait(()=>editor.state.question?.kind==='continuation');assert.equal(editor.view().text,'');
  receive('没说完');assert.equal(editor.state.question,null);assert.ok(editor.state.thought);
  await new Promise(r=>setTimeout(r,40));assert.equal(editor.state.question,null);
  turns.speech(true);assert.equal(editor.state.question,null);turns.speech(false);receive('我们就在线上开会');
  await wait(()=>!editor.running);assert.equal(editor.view().text,'如果明天下雨的话，我们就在线上开会');assert.equal(editor.state.thought,null);
  assert.ok(!editor.view().text.includes('没说完'));
});
test('CD07 finishing while a continuation model runs does not duplicate or discard held text',async t=>{
  let resolve;const {editor,receive}=fixture(t,async input=>new Promise(r=>resolve=()=>r({kind:'append',text:input.utterance})));
  receive('如果明天下雨的话');await wait(()=>!editor.running);
  receive('我们线上开会');await wait(()=>resolve);
  const finishing=editor.finish({timeoutMs:500});resolve();await finishing;
  assert.equal(editor.view().status,'finalized');assert.equal(editor.view().blocks.length,1);assert.equal(editor.view().text,'如果明天下雨的话，我们线上开会');
});
test('CD16 answers and dispatch candidates stay outside manuscript and dispatch is once-only',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async input=>input.utterance.startsWith('助手')?{kind:'answer',text:'这只是一个简短说明。'}:{kind:'dispatch',intent:{route:'spawn_new_task',requirements:'写一份报告'}},{dispatch:async()=>{calls++;return {id:'receipt'};}});
  receive('助手，这个词是什么意思？');await wait(()=>!editor.running);assert.equal(editor.view().text,'');assert.equal(editor.state.feedback[0].kind,'answer');
  receive('帮我写一份报告');await wait(()=>!editor.running);assert.equal(editor.state.candidates.length,1);assert.equal(calls,0);
  const c=editor.state.candidates[0];await editor.confirmDispatch(c.id);await editor.confirmDispatch(c.id);assert.equal(calls,1);assert.equal(editor.view().text,'');
});
test('CD05 mixed edits and additions commit as one undoable transaction; invalid actions roll back',async t=>{
  let bad=false;const {editor,receive}=fixture(t,async input=>input.blocks.length?{kind:'actions',actions:[{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'预算50万。'}]},{kind:'append',text:bad?'把第一段改成其他内容':'下周继续。'}]}:{kind:'append',text:'预算15万。'});
  receive('预算15万。');await wait(()=>!editor.running);receive('把预算改为50万，接着记录下周继续。');await wait(()=>!editor.running);
  assert.equal(editor.view().text,'预算50万。\n\n下周继续。');editor.undo(editor.state.version);assert.equal(editor.view().text,'预算15万。');
  bad=true;receive('修改第一段然后追加');await wait(()=>!editor.running);assert.equal(editor.view().text,'预算15万。');assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().question.instruction,'修改第一段然后追加');
});
test('CD10 late paragraphs remain editable beyond 256-block context summary limit',async t=>{
  const {editor,receive}=fixture(t);
  editor.state.blocks=Array.from({length:300},(_,i)=>({id:String(i),version:1,text:i===299?'会议在9点半开始。':'段落'+i,origin:'model'}));
  receive('把9点半改成9点');await wait(()=>!editor.running);assert.equal(editor.state.blocks[299].text,'会议在9点开始。');
});


test('CD05 a model edit cannot replace earlier facts when the user only adds a sentence',async t=>{
  const {editor,receive}=fixture(t,async input=>input.blocks.length?{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:input.utterance}]}:{kind:'append',text:input.utterance});
  receive('会议明天九点，预算五十万。');await wait(()=>!editor.running);
  receive('负责人是张伟。');await wait(()=>!editor.running);
  assert.equal(editor.view().text,'会议明天九点，预算五十万。\n\n负责人是张伟。');
  receive('张伟的伟改成王字旁的伟');await wait(()=>!editor.running);
  assert.ok(editor.view().text.includes('负责人是张玮'));
  assert.ok(editor.view().text.includes('预算五十万'));
});


test('SE02 explicit early lookup stays readonly even when the model omits the flag',async t=>{
  let accepted;
  const {editor,receive}=fixture(t,async()=>({kind:'dispatch',intent:{route:'spawn_new_task',requirements:'读取source.txt归纳事实',desktop:true,shell:true}}),{dispatch:async intent=>{accepted=intent;return {id:'receipt'};}});
  receive('先读source.txt，我继续说比较标准');await wait(()=>!editor.running);
  await editor.confirmDispatch(editor.state.candidates[0].id);
  assert.equal(accepted.preparation,true);assert.equal(accepted.readOnly,true);assert.equal(accepted.desktop,false);assert.equal(accepted.shell,false);
  assert.equal(editor.view().text,'');
});


test('CD11 failed整理 retries in the same active input session without stopping capture or duplication',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async input=>{if(++calls===1)throw Error('temporary model timeout');return {kind:'append',text:input.utterance};});
  const session=editor.state.inputSessionId;
  receive('会议九点开始，预算五十万。');await wait(()=>!editor.running);assert.equal(editor.view().pendingCount,1);
  receive('重试整理');await wait(()=>!editor.running);
  assert.equal(editor.state.status,'capturing');assert.equal(editor.state.inputSessionId,session);assert.equal(editor.view().pendingCount,0);assert.equal(editor.state.blocks.length,1);
  receive('还要保留原始材料。');await wait(()=>!editor.running);assert.equal(editor.state.blocks.length,2);assert.ok(!editor.view().text.includes('重试整理'));
});


test('CD05 a model cannot hide an unsolicited rewrite inside mixed actions',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async input=>++calls===1?{kind:'append',text:input.utterance}:{kind:'actions',actions:[{kind:'edit',patches:[{id:input.blocks[0].id,version:input.blocks[0].version,text:'错误地覆盖旧事实'}]},{kind:'append',text:input.utterance}]});
  receive('预算五十万元，不得发送。');await wait(()=>!editor.running);
  receive('再补充负责人信息。');await wait(()=>!editor.running);
  assert.equal(editor.view().text,'预算五十万元，不得发送。\n\n再补充负责人信息。');
});


test('CD11 ordinary business dictation and a one-character tail cannot become a clarification trap',async t=>{
  const {editor,receive}=fixture(t,async()=>({kind:'question',question:'下谷和卖狙具体是什么业务？'}));
  receive('看区位换几个');await wait(()=>!editor.running);
  receive('具');await wait(()=>!editor.running);
  assert.equal(editor.view().question,null);assert.equal(editor.view().pendingCount,0);
  assert.equal(editor.view().text,'看区位换几个\n\n具');
  await editor.finish();assert.equal(editor.view().status,'finalized');
});

test('CD11 reopening interrupted input resumes preserved raw segments with a fresh session',async t=>{
  let fail=true;const {editor,receive}=fixture(t,async x=>{if(fail)throw Error('timeout');return {kind:'append',text:x.utterance};});
  receive('具');await wait(()=>!editor.running);editor.interrupt();
  const old=editor.state.inputSessionId;fail=false;editor.begin();await wait(()=>!editor.running);
  assert.notEqual(editor.state.inputSessionId,old);assert.equal(editor.view().text,'具');assert.equal(editor.view().pendingCount,0);
  receive('继续补充');await wait(()=>!editor.running);assert.equal(editor.view().text,'具\n\n继续补充');
});

test('CD05 recognized command previews stay outside incoming manuscript and busy undo keeps capture',async t=>{
  let release;const {editor,receive}=fixture(t,()=>new Promise(r=>release=r));
  receive('帮我查询会议资料');assert.equal(editor.view().pendingSegments[0].previewable,false);
  receive('撤销');assert.equal(editor.view().status,'capturing');assert.equal(editor.view().pendingCount,1);
  release({kind:'dispatch',intent:{route:'spawn_new_task',requirements:'查询资料',readOnly:true}});await wait(()=>!editor.running);
  let hidden=0;editor.on('hide_requested',()=>hidden++);receive('关闭窗口');assert.equal(hidden,1);assert.equal(editor.view().text,'');
});


test('CD11 existing erroneous clarification recovers its consumed source before the preserved tail',async t=>{
  const {editor}=fixture(t);editor.interrupt();
  editor.state.question={kind:'clarification',text:'具体什么业务？',instruction:'看区位换几个',sourceId:'old-question'};
  editor.state.pending=[{id:'tail',revision:1,text:'具',question:structuredClone(editor.state.question)}];editor.begin();await wait(()=>!editor.running&&!editor.queue.length);
  assert.equal(editor.view().text,'看区位换几个\n\n具');assert.equal(editor.view().question,null);
});


test('new dictation archives unfinished content and fences a late model response',async t=>{
  let release;const {editor,receive}=fixture(t,()=>new Promise(resolve=>{release=resolve;}));
  receive('上一轮正文');const oldId=editor.state.id,oldInput=editor.state.inputSessionId;
  editor.state.question={kind:'clarification',text:'旧问题'};
  editor.begin({fresh:true});const newInput=editor.state.inputSessionId;
  assert.notEqual(newInput,oldInput);assert.notEqual(editor.state.id,oldId);
  assert.equal(editor.view().text,'');assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().question,null);
  const saved=editor.store.db.prepare('SELECT body FROM voice_document_sessions WHERE id=?').get(oldId);
  assert.equal(JSON.parse(saved.body).pending[0].text,'上一轮正文');
  release({kind:'append',text:'迟到的旧正文'});await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(editor.view().text,'');assert.equal(editor.state.inputSessionId,newInput);
});

test('dictation terminator survives ASR commas and missing sentence punctuation',()=>{
  for(const text of ['好就这样','好，就这样。','就这样吧','那就这样','会议九点开始好就这样','会议九点开始，好，就这样。']){
    const result=separateEditorControl(text,'好就这样');assert.equal(result.stop,true,text);
    assert.ok(!result.text.includes('好就这样'));
  }
  for(const text of ['写下好就这样','输入好，就这样','他说“好就这样”','逐字输入好就这样']){
    assert.equal(separateEditorControl(text,'好就这样').stop,false,text);
  }
});


test('ordinary dictation recovers unsolicited dispatch and mixed control results without a task or pending trap',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async()=>++calls===1?{kind:'dispatch',intent:{route:'spawn_new_task',requirements:'误判任务'}}:{kind:'actions',actions:[{kind:'noop'},{kind:'dispatch',intent:{route:'spawn_new_task',requirements:'误判任务'}}]});
  const notices=[];editor.on('notice',notice=>notices.push(notice));
  receive('今天下午我会整理文件');await wait(()=>!editor.running);
  receive('预算五十万，不要发送');await wait(()=>!editor.running);
  assert.equal(editor.view().text,'今天下午我会整理文件\n\n预算五十万，不要发送');
  assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().candidates.length,0);assert.equal(notices.length,0);
});

test('natural machine question becomes a readonly candidate and preserves ordinary text',async t=>{
  let calls=0;const {editor,receive}=fixture(t,async()=>{calls++;throw Error('model should not be needed');});
  receive('我现在电脑温度怎么样');await wait(()=>!editor.running);
  const view=editor.view();assert.equal(calls,0);assert.equal(view.pendingCount,0);assert.equal(view.text,'');
  assert.equal(view.candidates.length,1);assert.equal(view.candidates[0].intent.readOnly,true);
  assert.equal(view.candidates[0].intent.requirements,'我现在电脑温度怎么样');
  assert.equal(view.candidates[0].status,'proposed');
});


test('embedded screenshot correction deletes both earlier duplicate paragraphs without recording the command',async t=>{
  const utterance='我想说的是你好助手的情况是如何人生的生活是什么你把这两个人生的生活都给我删掉';
  let correctionCalls=0;
  const {editor,receive}=fixture(t,async input=>{
    if(input.utterance===utterance){correctionCalls++;return {kind:'edit',patches:input.blocks.filter(block=>block.text==='人生的生活').map(block=>({id:block.id,version:block.version,text:''}))};}
    return {kind:'append',text:input.utterance};
  });
  for(const [id,text] of [['one','人生的生活'],['two','人生的生活'],['keep','后文保留']]){receive(text,id);await wait(()=>!editor.running);}
  receive(utterance,'correction');await wait(()=>!editor.running);
  assert.equal(correctionCalls,1);assert.equal(editor.view().text,'后文保留');
  assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().question,null);assert.equal(editor.view().status,'capturing');
  editor.undo(editor.state.version);assert.equal(editor.view().text,'人生的生活\n\n人生的生活\n\n后文保留');
});

test('embedded editing that the model appends becomes a bound clarification rather than manuscript',async t=>{
  const command='我想说的是你好助手的情况是如何人生的生活是什么你把这两个人生的生活都给我删掉';
  const {editor,receive}=fixture(t,async input=>({kind:'append',text:input.utterance}));
  receive('原有内容');await wait(()=>!editor.running);
  receive(command);await wait(()=>!editor.running);
  assert.equal(editor.view().text,'原有内容');assert.equal(editor.view().pendingCount,0);
  assert.equal(editor.view().question.instruction,command);assert.equal(editor.view().question.kind,'clarification');
});

test('counted deletion applies only to the stated occurrences and asks when the count disagrees',()=>{
  const blocks=[{id:'a',version:2,editable:true,text:'人生的生活'},{id:'b',version:4,editable:true,text:'人生的生活'},{id:'c',version:1,editable:true,text:'保留内容'}];
  const result=naturalDeletion({utterance:'你把这两个人生的生活都给我删掉',blocks});
  assert.equal(result.kind,'edit');assert.deepEqual(result.patches,[{id:'a',version:2,text:''},{id:'b',version:4,text:''}]);
  assert.equal(naturalDeletion({utterance:'把这三个人生的生活都删掉',blocks}).kind,'question');
  for(const text of ['他说“你把这两个人生的生活都给我删掉”','写下你把这两个人生的生活都给我删掉','我明天把旧文件删掉','今天我会修改文稿，然后把原稿删掉'])assert.equal(editInstruction(text),false,text);
  assert.equal(editInstruction('你好，帮我把“人生的生活”删掉'),true);
});
