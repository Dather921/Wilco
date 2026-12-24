import test from 'node:test';import assert from 'node:assert/strict';
import {TTSBroker,speechChunks,speechRequests} from '../../src/tts-broker.mjs';

test('prolonged near silence is rejected even with detailed diagnostics disabled and never cached',async()=>{
 const events=[];let calls=0;const broker=new TTSBroker({settings:()=>({ttsUrl:'http://fixture'}),send:event=>events.push(event),fetchImpl:async()=>{calls++;return new Response(Buffer.alloc(24000*2*4),{headers:{'x-audio-sample-rate':'24000'}});}});
 try{for(const id of ['a','b'])await broker.speak({id,kind:'question',text:'哪场会议？'});assert.equal(calls,2);assert.equal(events.filter(e=>e.type==='editor_audio_end').length,0);assert.equal(events.filter(e=>e.type==='editor_audio_cancel').length,2);assert.ok(events.some(e=>e.code==='tts_unavailable'));}finally{broker.close();}
});
test('independent TTS normalizes time, chunks sentences and caches short prompts',async()=>{
  assert.deepEqual(speechChunks('**会议9:30开始。**\n请继续。'),['会议9点30分开始。','请继续。']);
  let calls=0;const frames=[];const broker=new TTSBroker({settings:()=>({ttsUrl:'http://fixture'}),send:e=>frames.push(e),fetchImpl:async()=>{calls++;return new Response(Buffer.alloc(16),{headers:{'x-audio-sample-rate':'24000'}});}});
  await broker.speak({id:'a',kind:'question',text:'你说完了吗？'});await broker.speak({id:'b',kind:'question',text:'你说完了吗？'});
  assert.equal(calls,1);assert.equal(frames.filter(e=>e.type==='editor_audio').length,2);assert.equal(frames.filter(e=>e.type==='editor_audio_end').length,2);broker.close();
});

test('a response retains one voice context across sentences and exposes actual service identity',async()=>{
 const events=[],bodies=[];const broker=new TTSBroker({settings:()=>({ttsUrl:'http://fixture'}),send:e=>events.push(e),fetchImpl:async(_url,options)=>{bodies.push(JSON.parse(options.body));return new Response(Buffer.alloc(48),{headers:{'x-talk-voice':'Vivian','x-talk-voice-profile':'preset-v2'}});}});
 await broker.speak({id:'multi',kind:'result',text:'硬盘查询完成。总容量两TB。详情已保存。'});assert.equal(bodies.length,1);assert.match(bodies[0].text,/总容量两TB/);
 assert.equal(events.find(e=>e.type==='editor_speech_identity').profile,'preset-v2');assert.ok(speechRequests('长'.repeat(1200)+'。').every(s=>s.length<=180));broker.close();
});
test('speech onset cancels queued/late TTS without clearing manuscript or tasks',async()=>{
  let release;const frames=[];const broker=new TTSBroker({settings:()=>({ttsUrl:'http://fixture'}),send:e=>frames.push(e),fetchImpl:async()=>new Promise(r=>release=()=>r(new Response(Buffer.alloc(16),{headers:{'x-audio-sample-rate':'24000'}})))});
  const pending=broker.speak({id:'old',kind:'question',text:'你说完了吗？'});await new Promise(r=>setTimeout(r,0));
  broker.cancel();release();await pending;
  assert.equal(frames.filter(e=>e.type==='editor_audio').length,0);assert.ok(frames.some(e=>e.type==='editor_audio_cancel'));broker.close();
});
