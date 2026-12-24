import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
import {stripBufferedWakePrefix} from '../../src/editor-speech.mjs';
import {once} from 'node:events';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';import {createServer} from '../../src/server.mjs';import {editorToolReply} from '../fixtures/editor-tool-reply.mjs';
const {EditorWindow}=createRequire(import.meta.url)('../../desktop/voice-editor.cjs');
function fixture(){const editor={ring:[{start:1840000,end:1920000}],audioGeneration:7,startTrace(){},record(){},async open(options){this.opened=options;}};return editor;}
test('long-idle segment timestamps recover from a fresh sample receipt without dropping following PCM',async()=>{
 const e=fixture();await EditorWindow.prototype.wake.call(e,{engine:'sherpa-onnx',audioPositionMs:200,audioDurationMs:800,receivedSamples:1920000,generation:7});
 assert.deepEqual(e.opened,{startCapture:true,shared:true});assert.equal(e.wakePreroll,true);assert.ok(e.wakeCutoff<=1920000-16000);assert.ok(e.wakeCutoff>=e.ring[0].start);
});
test('wake recovery refuses old receipts and different capture generations',async()=>{
 for(const receipt of [{receivedSamples:16000,generation:7},{receivedSamples:1920000,generation:6}]){
  const e=fixture();await assert.rejects(EditorWindow.prototype.wake.call(e,{engine:'sherpa-onnx',audioPositionMs:200,audioDurationMs:800,...receipt}),/重新唤醒/);assert.equal(e.opened,undefined);
 }
});
test('buffered wake removal keeps the following words and does not remove quoted or later occurrences',()=>{
 assert.equal(stripBufferedWakePrefix('你好助手，明天九点开会。','你好助手'),'明天九点开会。');
 assert.equal(stripBufferedWakePrefix('你好助手明天九点开会。','你好助手'),'明天九点开会。');
 assert.equal(stripBufferedWakePrefix('请写下你好助手这四个字。','你好助手'),'请写下你好助手这四个字。');
 assert.equal(stripBufferedWakePrefix('你好助手。','你好助手'),'');
 assert.equal(stripBufferedWakePrefix('明天九点开会。','你好助手'),'明天九点开会。');
});
test('buffered ASR handoff removes the trigger once, retains body and ignores duplicate finals',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-wake-handoff-')),upstream=new WebSocketServer({port:0,host:'127.0.0.1'});await once(upstream,'listening');let peer,client;
 upstream.on('connection',ws=>{peer=ws;ws.on('message',raw=>{if(JSON.parse(raw).type==='session.update')ws.send('{"type":"session.updated"}');});});
 const speechUrl='ws://127.0.0.1:'+upstream.address().port;
 const app=await createServer({port:0,dataDir:directory,settings:()=>({workspace:directory,wakePhrase:'你好助手',speechUrl}),editorGateway:{next:async messages=>editorToolReply({kind:'append',text:JSON.parse(messages[1].content).utterance})}});
 t.after(async()=>{client?.terminate();for(const p of upstream.clients)p.terminate();await app.close();await new Promise(r=>upstream.close(r));await fs.rm(directory,{recursive:true,force:true});});
 const wait=async p=>{const until=Date.now()+3000;while(!p()){if(Date.now()>until)throw Error('handoff deadline');await new Promise(r=>setTimeout(r,10));}};
 const events=[];client=new WebSocket(app.origin.replace('http','ws')+'/api/editor/voice',{headers:{Origin:app.origin,Cookie:'vwa_session='+app.token}});client.on('message',raw=>events.push(JSON.parse(raw)));await once(client,'open');client.send('{"type":"start","fresh":true,"wakePreroll":true}');await wait(()=>events.some(e=>e.type==='editor_ready'));
 const final={type:'conversation.item.input_audio_transcription.completed',item_id:'first',transcript:'你好助手，明天九点开会。'};peer.send(JSON.stringify(final));await wait(()=>app.editors.get('main').view().text==='明天九点开会。');peer.send(JSON.stringify(final));
 peer.send(JSON.stringify({type:final.type,item_id:'second',transcript:'你好助手这四个字需要保留。'}));await wait(()=>app.editors.get('main').view().text.includes('这四个字需要保留'));
 const text=app.editors.get('main').view().text;assert.equal(text.split('明天九点开会').length,2);assert.ok(text.includes('你好助手这四个字需要保留'));
});
