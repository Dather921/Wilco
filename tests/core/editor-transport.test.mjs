import {editorToolReply} from '../fixtures/editor-tool-reply.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {once} from 'node:events';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';import {createServer} from '../../src/server.mjs';
import {partialTranscript} from '../../src/editor-speech.mjs';
import {editorConfig} from '../../src/editor-config.mjs';
const wait=async fn=>{const end=Date.now()+3000;while(!fn()){if(Date.now()>end)throw Error('transport deadline');await new Promise(r=>setTimeout(r,10));}};
test('real websocket editor isolates upstream replies, drains ASR and preserves session scope',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-editor-'));
  const upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
  let peer;const sent=[];upstream.on('connection',ws=>{peer=ws;ws.on('message',raw=>{const e=JSON.parse(raw);sent.push(e);if(e.type==='session.update')ws.send(JSON.stringify({type:'session.updated'}));});});
  const app=await createServer({port:0,dataDir:directory,detailedTrace:true,settings:()=>({workspace:directory,speechUrl:'ws://127.0.0.1:'+upstream.address().port,stopPhrase:'好就这样'}),
    editorGateway:{next:async messages=>{const input=JSON.parse(messages[1].content);return editorToolReply(input.phase==='review'?(input.unprocessedSpeech?.length?{kind:'append',text:input.unprocessedSpeech.map(s=>s.text).join('\n')}:{kind:'noop'}):{kind:'append',text:input.utterance});}}});
  let ws;t.after(async()=>{ws?.terminate();for(const p of upstream.clients)p.terminate();await app.close();await new Promise(r=>upstream.close(r));await fs.rm(directory,{recursive:true,force:true});});
  const events=[];ws=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});
  ws.on('message',raw=>events.push(JSON.parse(raw)));await once(ws,'open');ws.send('{"type":"start"}');
  await wait(()=>events.some(e=>e.type==='editor_ready'));const input=events.find(e=>e.type==='editor_ready').inputSessionId;
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'undo-empty',transcript:'撤销'}));
  await wait(()=>events.some(e=>e.type==='editor_notice'&&e.code==='control_rejected'));
  assert.ok(!events.some(e=>e.type==='editor_error'));
  peer.send(JSON.stringify({type:'input_audio_buffer.speech_started',item_id:'one'}));
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.delta',item_id:'one',delta:'预算'}));
  peer.send(JSON.stringify({type:'response.created',response:{id:'unwanted'}}));
  peer.send(JSON.stringify({type:'response.audio.delta',delta:'AAAA'}));
  await wait(()=>events.some(e=>e.type==='editor_preview'));
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.delta',item_id:'one',delta:'预算50万'}));
  await wait(()=>events.some(e=>e.type==='editor_preview'&&e.text==='预算50万'));
  assert.ok(sent.some(e=>e.type==='response.cancel'));assert.ok(!events.some(e=>e.type==='audio'));
  ws.send(JSON.stringify({type:'audio',inputSessionId:input,seq:0,audio:Buffer.alloc(320).toString('base64')}));
  peer.send(JSON.stringify({type:'input_audio_buffer.speech_stopped'}));ws.send('{"type":"finish"}');
  setTimeout(()=>peer?.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'one',transcript:'预算50万，不发送'})),40);
  await wait(()=>events.some(e=>e.type==='editor_state'&&e.document.status==='finalized'));
  assert.equal(events.findLast(e=>e.type==='editor_state').document.text,'预算50万，不发送');
  const trace=app.workbenchTraces.read(app.workbenchTraces.list('main')[0].id,'main');
  assert.ok(trace.audio.some(a=>a.stream.startsWith('input:')&&a.bytes===320));assert.ok(trace.details.some(d=>d.step==='asr.event'));
  for(const name of ['connection.ready','audio.first','transcript.final','queue.enqueue','request.start','request.end','document.apply','drain.end'])
    assert.ok(trace.events.some(event=>event.name===name),name);
  assert.equal(trace.session.status,'completed');
  assert.ok(!JSON.stringify(trace.events).includes('预算50万'));assert.ok(trace.details.some(d=>d.step==='model.input'));assert.ok(trace.details.some(d=>d.step==='model.output'));
  const get=await fetch(app.origin+'/api/editor',{headers:{'x-vwa-token':app.token}});assert.equal((await get.json()).document.text,'预算50万，不发送');
  assert.equal((await fetch(app.origin+'/api/editor')).status,401);
  // Cancellation must fence an ASR drain already waiting on a final turn.
  const readyCount=events.filter(e=>e.type==='editor_ready').length;
  ws.send('{"type":"start"}');
  await wait(()=>events.filter(e=>e.type==='editor_ready').length>readyCount);
  peer.send(JSON.stringify({type:'input_audio_buffer.speech_started',item_id:'cancelled-tail'}));
  ws.send('{"type":"finish"}');ws.send('{"type":"cancel"}');
  await wait(()=>app.editors.get('main').view().status==='interrupted');
  await new Promise(r=>setTimeout(r,450));
  assert.equal(app.editors.get('main').view().status,'interrupted');
  assert.equal(app.editors.get('main').view().text,'预算50万，不发送');
  const post=async b=>(await fetch(app.origin+'/api/sessions',{method:'POST',headers:{'x-vwa-token':app.token},body:JSON.stringify(b)})).json();
  const other=await post({action:'create',title:'隔离'});
  await post({action:'switch',id:other.id});
  const current=await (await fetch(app.origin+'/api/editor',{headers:{'x-vwa-token':app.token}})).json();
  assert.equal(current.document.text,'');
});

test('QAA hypothesis revisions replace previews; explicit incremental providers append deltas',()=>{
  assert.equal(partialTranscript('周四',{delta:'周五下午'}),'周五下午');
  assert.equal(partialTranscript('好就',{delta:'好就这样'}),'好就这样');
  assert.equal(partialTranscript('重复',{delta:'重复'},'delta'),'重复重复');
  const s={baseUrl:'http://original/v1',model:'original',apiKey:'original',editorBackend:'speech'};
  assert.equal(editorConfig(s).model,'talk-voice-35b');assert.equal(s.model,'original');
  assert.equal(editorConfig({...s,editorBackend:'pi'}).model,'original');
});

test('shutdown tolerates websocket close callbacks arriving after trace database disposal',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-trace-shutdown-'));
  const upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
  upstream.on('connection',socket=>socket.on('message',raw=>{if(JSON.parse(raw).type==='session.update')socket.send('{"type":"session.updated"}');}));
  let app,ws;
  t.after(async()=>{ws?.terminate();await app?.close();for(const socket of upstream.clients)socket.terminate();await new Promise(resolve=>upstream.close(resolve));await fs.rm(directory,{recursive:true,force:true});});
  for(let round=0;round<3;round++){
    app=await createServer({port:0,dataDir:path.join(directory,String(round)),settings:()=>({workspace:directory,speechUrl:'ws://127.0.0.1:'+upstream.address().port,editorSpeechOutput:'off'})});
    ws=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});
    const events=[];ws.on('message',raw=>events.push(JSON.parse(raw)));await once(ws,'open');ws.send('{"type":"start","fresh":true}');
    await wait(()=>events.some(event=>event.type==='editor_ready'));
    const closed=once(ws,'close');const traces=app.workbenchTraces;await app.close();app=null;await closed;
    assert.doesNotThrow(()=>traces.end(events[0]?.traceId,'interrupted'));
    await new Promise(resolve=>setTimeout(resolve,20));
  }
});

test('CD12 a finalized manuscript remains ready to copy after graceful application restart',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-finalized-restart-'));
  const options={port:0,dataDir:directory,settings:()=>({workspace:directory}),editorGateway:{next:async messages=>editorToolReply(JSON.parse(messages[1].content).phase==='review'?{kind:'noop'}:{kind:'append',text:JSON.parse(messages[1].content).utterance})}};
  let app=await createServer(options);
  t.after(async()=>{await app?.close();await fs.rm(directory,{recursive:true,force:true});});
  await fetch(app.origin+'/api/editor',{headers:{'x-vwa-token':app.token}});
  const editor=app.editors.get('main');editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'final-body',revision:1,text:'保留已封稿正文。'});await editor.finish();
  assert.equal(editor.view().status,'finalized');await app.close();app=null;
  app=await createServer(options);
  const response=await fetch(app.origin+'/api/editor',{headers:{'x-vwa-token':app.token}}),doc=(await response.json()).document;
  assert.equal(doc.text,'保留已封稿正文。');assert.equal(doc.status,'finalized');assert.equal(doc.incomplete,false);
});


test('native stop hides before final review while preserving the connection until persistence',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-native-stop-'));
  const upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');
  let peer,release,stopped=false,settled=false,ws;
  upstream.on('connection',socket=>{peer=socket;socket.on('message',raw=>{if(JSON.parse(raw).type==='session.update')socket.send('{"type":"session.updated"}');});});
  const app=await createServer({port:0,dataDir:directory,settings:()=>({workspace:directory,speechUrl:'ws://127.0.0.1:'+upstream.address().port,editorSpeechOutput:'off'}),
    onEditorStop:()=>{stopped=true;},onEditorSettled:()=>{settled=true;ws.close();},editorGateway:{next:async messages=>{if(JSON.parse(messages[1].content).phase==='review')return editorToolReply({kind:'noop'});await new Promise(resolve=>release=resolve);return editorToolReply(JSON.parse(messages[1].content).phase==='review'?{kind:'noop'}:{kind:'append',text:JSON.parse(messages[1].content).utterance});}}});
  t.after(async()=>{release?.();ws?.terminate();for(const socket of upstream.clients)socket.terminate();await app.close();await new Promise(resolve=>upstream.close(resolve));await fs.rm(directory,{recursive:true,force:true});});
  ws=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});
  let input;ws.on('message',raw=>{const event=JSON.parse(raw);if(event.type==='editor_ready')input=event.inputSessionId;});
  await once(ws,'open');ws.send('{"type":"start","fresh":true}');await wait(()=>input);
  peer.send(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'slow',transcript:'正文必须保留'}));await wait(()=>release);
  const finishing=app.finishEditor();await wait(()=>stopped);assert.equal(settled,false);assert.equal(ws.readyState,WebSocket.OPEN);
  assert.equal(app.editors.get('main').view().processing,true);
  release();await finishing;await wait(()=>settled&&ws.readyState===WebSocket.CLOSED);
  const document=app.editors.get('main').view();assert.equal(document.status,'finalized');assert.equal(document.text,'正文必须保留');
  assert.equal(app.dispatcher.inputSessions.size,0);
});
