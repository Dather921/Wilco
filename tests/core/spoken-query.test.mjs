import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {machineQuestion} from '../../src/manuscript-actions.mjs';
import {VoiceEditor,EditorStore,generateEditorResult} from '../../src/voice-editor.mjs';
import {editorConfig} from '../../src/editor-config.mjs';
import {publicSettings,redact,applyPendingEditorConnection} from '../../src/settings.mjs';
import {explicitDispatch} from '../../src/work-dispatcher.mjs';
import {systemInfo} from '../../src/system-info.mjs';

test('conversational machine queries bypass the frontend model and remain out of the manuscript',async()=>{
  const positives=['哎我现在的电脑的内存有多少','i我现在的电脑的内存有多少','嗯，那个，我这台电脑的硬盘多大','请问我的电脑内存有多少','你好助手，帮我查一下电脑的内存有多少'];
  for(const text of positives)assert.equal(machineQuestion(text),true,text);
  for(const text of ['逐字输入：哎我现在的电脑的内存有多少','“哎我现在的电脑的内存有多少”','我明天去买内存','他说我的电脑内存有多少'])assert.equal(machineQuestion(text),false,text);
  assert.equal(explicitDispatch('嗯，帮我读取工作目录文件'),true);
  assert.equal(explicitDispatch('文帮我新建一个任务在工作目录创建文本文件'),true);
  assert.equal(explicitDispatch('他说帮我读取工作目录文件'),false);
  assert.equal(explicitDispatch('他说“然后帮我读取文件”'),false);
  const db=new DatabaseSync(':memory:');let calls=0;
  const editor=new VoiceEditor({chatId:'fixture',store:new EditorStore(db),generate:async()=>{calls++;throw Error('query must be local');}});
  try{
    editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'screenshot',revision:1,text:positives[0]});
    while(editor.running)await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(calls,0);assert.equal(editor.view().text,'');assert.equal(editor.view().pendingCount,0);
    assert.equal(editor.view().candidates[0].intent.readOnly,true);
    assert.equal(editor.view().candidates[0].intent.requirements,positives[0]);
  }finally{editor.dispose();db.close();}
});

test('mixed requests and malformed output receive one bounded correction attempt',async()=>{
  let calls=0;const gateway={next:async messages=>{
    calls++;if(calls===1)return {content:'invalid json'};
    assert.ok(JSON.parse(messages[1].content).validationError);
    return {content:JSON.stringify({kind:'actions',actions:[{kind:'edit',patches:[{id:'a',version:1,text:'预算五十万元。'}]},{kind:'dispatch',intent:{route:'spawn_new_task',requirements:'创建预算说明文件，不运行命令。'}}]})};
  }};
  const result=await generateEditorResult({utterance:'把预算改成五十万元，然后帮我创建预算说明文件，不运行命令。',blocks:[]},gateway,new AbortController().signal);
  assert.equal(calls,2);assert.equal(result.actions.length,2);
  calls=0;await assert.rejects(generateEditorResult({utterance:'普通正文'}, {next:async()=>{calls++;return {content:'broken'};}},new AbortController().signal));assert.equal(calls,2);
});

test('removing a no-send sentence is an edit rather than a missing constraint',async()=>{
  let calls=0;await generateEditorResult({utterance:'把不要发送那句话删掉',blocks:[]},{next:async()=>{calls++;return {content:JSON.stringify({kind:'edit',patches:[{id:'a',version:1,text:''}]})};}},new AbortController().signal);
  assert.equal(calls,1);
});

test('memory-only lookup is bounded to the requested data and supports cancellation',async()=>{
  const data=await systemInfo(new AbortController().signal,'memory');
  assert.ok(data.memoryBytes>0);assert.ok(data.freeMemoryBytes>0);assert.equal(data.physical,undefined);assert.equal(data.volumes,undefined);
  const controller=new AbortController();controller.abort();await assert.rejects(systemInfo(controller.signal,'memory'));
});

test('explicit no-command requirement narrows the proposed new task permissions',async()=>{
  const db=new DatabaseSync(':memory:');
  const editor=new VoiceEditor({chatId:'fixture',store:new EditorStore(db),generate:async()=>({kind:'dispatch',intent:{route:'spawn_new_task',requirements:'创建文本文件',shell:true}})});
  try{
    editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'no-shell',revision:1,text:'帮我创建文本文件，不要运行命令。'});
    while(editor.running)await new Promise(resolve=>setTimeout(resolve,1));
    const candidate=editor.view().candidates[0];assert.equal(candidate.intent.shell,false);assert.match(candidate.intent.requirements,/不要运行命令/u);
  }finally{editor.dispose();db.close();}
});

test('file modification plus readback returns to the primary agent rather than a readonly reviewer',async()=>{
  const db=new DatabaseSync(':memory:');
  const editor=new VoiceEditor({chatId:'fixture',store:new EditorStore(db),targets:()=>[{id:'primary',taskId:'task',role:'primary'},{id:'reviewer',taskId:'task',role:'reviewer'}],
    generate:async()=>({kind:'dispatch',intent:{route:'spawn_same_task',agentId:'reviewer',taskId:'task',requirements:'将文件末尾改成等待的该核对，写完读回。'}})});
  try{
    editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'file-revision',revision:1,text:'修改刚才的文件任务，把末尾改成等待的该那个该核对，写完读回核查。'});
    while(editor.running)await new Promise(resolve=>setTimeout(resolve,1));
    const intent=editor.view().candidates[0].intent;assert.equal(intent.route,'interrupt_existing');assert.equal(intent.agentId,'primary');assert.match(intent.requirements,/改成待核对/u);
  }finally{editor.dispose();db.close();}
});

test('frontend retries one transient provider failure and does not retry authentication errors',async()=>{
  let calls=0;
  const result=await generateEditorResult({utterance:'今天下午开会'},{next:async()=>{if(++calls===1)throw Error('网关 HTTP 502');return {content:'{"kind":"append","text":"今天下午开会"}'};}},new AbortController().signal);
  assert.equal(calls,2);assert.equal(result.kind,'append');calls=0;
  await assert.rejects(generateEditorResult({utterance:'正文'},{next:async()=>{calls++;throw Error('网关 HTTP 401');}},new AbortController().signal));assert.equal(calls,1);
});

test('ordinary noop recovery keeps the no-send instruction intact',async()=>{
  const db=new DatabaseSync(':memory:');
  const editor=new VoiceEditor({chatId:'fixture',store:new EditorStore(db),generate:(input,signal)=>generateEditorResult(input,{next:async()=>({content:'{"kind":"noop"}'})},signal)});
  try{
    editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'recovery',revision:1,text:'今天预算五十万元，未经确认不要发送。'});
    while(editor.running)await new Promise(resolve=>setTimeout(resolve,1));
    assert.equal(editor.view().pendingCount,0);assert.equal(editor.view().text,'今天预算五十万元，未经确认不要发送。');
  }finally{editor.dispose();db.close();}
});

test('editor credential is independent, redacted and applied once on supported-version startup',()=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'talk-editor-key-'));
  try{
    const settings={apiKey:'original-task-secret',pi:{model:'original-task',apiKey:'original-task-secret'},editorModel:'fixture-flash',editorBackend:'speech',editorApiKey:'fixture-editor-secret'};
    assert.equal(editorConfig(settings).apiKey,'fixture-editor-secret');
    assert.equal(editorConfig({...settings,editorApiKey:''}).apiKey,'local-editor');
    assert.equal(publicSettings(settings).editorApiKey,undefined);assert.equal(publicSettings(settings).hasEditorApiKey,true);
    assert.equal(redact('fixture-editor-secret',settings),'[REDACTED]');
    fs.writeFileSync(path.join(directory,'app-settings.json'),JSON.stringify(settings));
    fs.writeFileSync(path.join(directory,'editor-connection.pending.json'),JSON.stringify({baseUrl:'https://example.invalid/v1',model:'next-flash',apiKey:'next-editor-secret'}));
    assert.equal(applyPendingEditorConnection(directory),true);assert.equal(applyPendingEditorConnection(directory),false);
    const applied=JSON.parse(fs.readFileSync(path.join(directory,'app-settings.json'),'utf8'));
    assert.equal(applied.editorApiKey,'next-editor-secret');assert.equal(applied.pi.apiKey,'original-task-secret');assert.equal(applied.editorModel,'next-flash');
    fs.writeFileSync(path.join(directory,'editor-connection.pending.json'),JSON.stringify({baseUrl:'https://example.invalid/v1',model:'task-flash',apiKey:'shared-fixture-secret',applyToTasks:true}));
    applyPendingEditorConnection(directory);
    const taskSettings=JSON.parse(fs.readFileSync(path.join(directory,'app-settings.json'),'utf8'));
    assert.equal(taskSettings.pi.model,'task-flash');assert.equal(taskSettings.pi.apiKey,'shared-fixture-secret');assert.equal(taskSettings.editorApiKey,'shared-fixture-secret');
  }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
