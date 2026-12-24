import test from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore} from '../../src/voice-editor.mjs';import {traceMetadata} from '../../src/workbench-trace.mjs';
const wait=async predicate=>{const until=Date.now()+3000;while(!predicate()){if(Date.now()>until)throw Error('Finish-only deadline');await new Promise(r=>setTimeout(r,5));}};
function fixture(t){const db=new DatabaseSync(':memory:'),sent=[];
 const editor=new VoiceEditor({chatId:'main',store:new EditorStore(db),finishOnly:true,autoDispatch:true,
   dispatch:async intent=>{sent.push(intent);return {workItemId:'once'};},
   generate:async input=>/帮我|先帮我/u.test(input.utterance)?{kind:'dispatch',intent:{route:'spawn_new_task',requirements:input.utterance}}:{kind:'append',text:input.utterance}});
 editor.begin({fresh:true});t.after(()=>{editor.dispose();db.close();});
 return {editor,sent,async say(text){editor.receive({inputSessionId:editor.state.inputSessionId,id:crypto.randomUUID(),revision:1,text});await wait(()=>!editor.running&&!editor.queue.length);}};
}
test('new flow displays task speech, waits despite auto-dispatch, and submits the corrected final manuscript once',async t=>{
 const {editor,sent,say}=fixture(t);await say('会议预算是50万元。');await say('帮我写会议备忘录，会议9点半开始。');
 assert.match(editor.view().text,/帮我写会议备忘录/);assert.equal(sent.length,0);
 const candidate=editor.state.candidates[0];await assert.rejects(editor.confirmDispatch(candidate.id),/结束本轮/);
 await say('把9点半改成9点');await say('把50万元改成15万元');await say('确认执行');assert.equal(sent.length,0);
 assert.match(editor.view().text,/15万元/);assert.ok(!editor.view().text.includes('把9点半改成'));assert.ok(!editor.view().text.includes('9点半'));
 await editor.finish();await editor.confirmDispatch(candidate.id);await editor.confirmDispatch(candidate.id);
 assert.equal(sent.length,1);assert.match(sent[0].requirements,/15万元/);assert.match(sent[0].requirements,/9点/);assert.ok(!sent[0].requirements.includes('50万元'));assert.equal(sent[0].preparation,false);
});
test('early-lookup wording cannot run before finish and deleted task speech is not executed',async t=>{
 const {editor,sent,say}=fixture(t);await say('先帮我读取source.txt，我继续说');assert.equal(editor.state.candidates[0].intent.preparation,false);assert.equal(sent.length,0);
 await say('删掉第一段');await editor.finish();await editor.confirmDispatch(editor.state.candidates[0].id);assert.equal(sent.length,0);assert.equal(editor.state.candidates[0].status,'cancelled');
});
test('hearing probe is a local answer and an incomplete round never dispatches',async t=>{
 const {editor,sent,say}=fixture(t);await say('嗯你可以听见我说话吗');assert.equal(editor.state.feedback.at(-1).kind,'answer');assert.equal(editor.state.feedback.at(-1).text,'听见了，请继续。');
 await say('帮我创建会议备忘录');await editor.finish({incomplete:true});await assert.rejects(editor.confirmDispatch(editor.state.candidates[0].id),/结束本轮/);assert.equal(sent.length,0);
});
test('playback trace retains actionable states while excluding text and PCM',()=>{
 assert.deepEqual(traceMetadata({state:'scheduled',responseId:'response',contextState:'running',scheduledSamples:24,reason:'window_hidden',text:'private',audio:'private'}),{state:'scheduled',responseId:'response',contextState:'running',scheduledSamples:24,reason:'window_hidden'});
});
