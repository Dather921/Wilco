import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {VoiceEditor,EditorStore} from '../../src/voice-editor.mjs';
import {machineQuestion} from '../../src/manuscript-actions.mjs';
const settle=async editor=>{while(editor.running||editor.queue.length)await new Promise(resolve=>setTimeout(resolve,5));};

test('actual failed user phrasing and VAD followup become one readonly task while raw speech survives',async()=>{
  const db=new DatabaseSync(':memory:'),store=new EditorStore(db);
  const editor=new VoiceEditor({chatId:'main',store,generate:async input=>({kind:'answer',text:'可以听见。'})});
  const receive=async(id,text)=>{editor.receive({inputSessionId:editor.state.inputSessionId,id,revision:1,text});await settle(editor);};
  try{
    for(const text of ['我看看我电脑内存多少吧','嗯那个我想让你看一下我们电脑的内存和硬盘的情况可以吧'])assert.equal(machineQuestion(text),true,text);
    editor.begin({fresh:true});
    await receive('first','你能听见我说话吗');await receive('second','OK你能听见我说话是吧');
    await receive('query','我看看我电脑内存多少吧');await receive('followup','啊内存和硬盘');await receive('confirm','OK那你帮我看一下吧那就这样');
    assert.equal(editor.view().candidates.length,1);assert.match(editor.view().candidates[0].intent.requirements,/硬盘/u);assert.equal(editor.view().text,'');
    assert.equal(editor.state.transcripts.length,5);assert.equal(editor.state.transcripts[0].outcome,'answer');
    const originalId=editor.state.id;editor.begin({fresh:true});
    const archived=JSON.parse(db.prepare('SELECT body FROM voice_document_sessions WHERE id=?').get(originalId).body);
    assert.equal(archived.transcripts[1].text,'OK你能听见我说话是吧');assert.equal(archived.transcripts.length,5);
    await receive('second-round','嗯那个我想让你看一下我电脑的内存和硬盘的情况可以吧');assert.equal(editor.view().candidates.length,1);
  }finally{editor.dispose();db.close();}
});

test('model context contains prior raw speech while later queued speech waits its own turn',async()=>{
  const db=new DatabaseSync(':memory:');let release;const inputs=[];
  const editor=new VoiceEditor({chatId:'main',store:new EditorStore(db),generate:async input=>{inputs.push(input);if(inputs.length===1)await new Promise(resolve=>release=resolve);return {kind:'append',text:input.utterance};}});
  try{
    editor.begin();for(const [id,text]of [['one','第一句原话'],['two','第二句原话'],['three','第三句原话']])editor.receive({inputSessionId:editor.state.inputSessionId,id,revision:1,text});
    release();await settle(editor);
    assert.deepEqual(inputs[1].recentSpeech.map(segment=>segment.text),['第一句原话']);
    assert.deepEqual(inputs[2].recentSpeech.map(segment=>segment.text),['第一句原话','第二句原话']);
  }finally{editor.dispose();db.close();}
});
