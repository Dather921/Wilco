import {editorToolReply} from '../fixtures/editor-tool-reply.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {WebSocket,WebSocketServer} from 'ws';
import {createServer} from '../../src/server.mjs';
import {machineQuestion} from '../../src/manuscript-actions.mjs';

const wait=async predicate=>{const end=Date.now()+10000;while(!predicate()){if(Date.now()>end)throw Error('submission deadline');await new Promise(resolve=>setTimeout(resolve,10));}};

test('disk question is recognized without punctuation or explicit assistant prefix',()=>{
  for(const text of ['我的电脑硬盘多大','我的硬盘多大','硬盘容量多少','这台电脑有多少内存'])assert.equal(machineQuestion(text),true,text);
  assert.equal(machineQuestion('我明天去买硬盘'),false);
});

test('stop submits current task once and delivers result after dictation socket closes',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-submit-'));
  const upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
  let peer,release;const feedback=[];
  upstream.on('connection',socket=>{peer=socket;socket.on('message',raw=>{if(JSON.parse(raw).type==='session.update')socket.send('{"type":"session.updated"}');});});
  const backend=await createServer({specialTaskGateway:{next:async()=>({content:JSON.stringify({kind:"ordinary"})})},port:0,dataDir:directory,onEditorFeedback:value=>feedback.push(value),
    settings:()=>({workspace:directory,confirmTasks:true,speechUrl:'ws://127.0.0.1:'+upstream.address().port,editorSpeechOutput:'off'}),
    editorGateway:{next:async messages=>editorToolReply(JSON.parse(messages[1].content).phase==='review'?{kind:'noop'}:{kind:'dispatch',text:JSON.parse(messages[1].content).utterance,intent:{route:'spawn_new_task',requirements:JSON.parse(messages[1].content).utterance,readOnly:true}})},
    gateway:{next:async()=>new Promise(resolve=>{release=()=>resolve({content:'夹具结果：物理硬盘合计1000GB。'});})}});
  let socket;t.after(async()=>{release?.();socket?.terminate();for(const client of upstream.clients)client.terminate();await backend.close();await new Promise(resolve=>upstream.close(resolve));await fs.rm(directory,{recursive:true,force:true});});
  socket=new WebSocket(backend.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:backend.origin,Cookie:'vwa_session='+backend.token}});
  const events=[];socket.on('message',raw=>events.push(JSON.parse(raw)));await once(socket,'open');socket.send('{"type":"start","fresh":true}');
  await wait(()=>events.some(event=>event.type==='editor_ready'));
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'disk',transcript:'我的电脑硬盘多大'}));
  await wait(()=>backend.editors.get('main').view().candidates.length===1);
  assert.equal(backend.engine.list().length,0);
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'stop',transcript:'好就这样'}));
  socket.close();
  await wait(()=>release);
  assert.equal(backend.dispatcher.state.items.length,1);
  const task=backend.engine.list()[0];assert.equal(task.permissions.desktop,false);assert.equal(task.permissions.shell,false);
  assert.ok(feedback.some(value=>value.kind==='dispatch'));
  release();await wait(()=>feedback.some(value=>value.kind==='result'));
  assert.match(feedback.find(value=>value.kind==='result').text,/1000GB/);
  assert.equal(backend.editors.get('main').view().text,'我的电脑硬盘多大');
  assert.equal(backend.dispatcher.state.items.length,1);
  assert.ok(backend.sessions.conversation('main').state.messages.some(message=>message.taskId===task.id));
  // Explicit dismissal releases capture without submitting the next candidate.
  socket=new WebSocket(backend.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:backend.origin,Cookie:'vwa_session='+backend.token}});
  let nextReady=false;socket.on('message',raw=>{if(JSON.parse(raw).type==='editor_ready')nextReady=true;});await once(socket,'open');socket.send('{"type":"start","fresh":true}');await wait(()=>nextReady);
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'cancel-disk',transcript:'我的硬盘多大'}));
  await wait(()=>backend.editors.get('main').view().candidates.length===1);
  socket.send('{"type":"cancel"}');await wait(()=>backend.editors.get('main').view().status==='interrupted');
  assert.equal(backend.dispatcher.state.items.length,1);
});
