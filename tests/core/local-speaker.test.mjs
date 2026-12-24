import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LocalSpeaker} from '../../desktop/local-speaker.cjs';

import {approvalAnswer} from '../../src/approval-voice.mjs';

test('explicit first-person approval and denial require a complete phrase', () => {
  assert.equal(approvalAnswer('我同意。'), true);
  assert.equal(approvalAnswer('我不同意。'), false);
  assert.equal(approvalAnswer('他说我同意。'), null);
});

function fixture(score = 0.9) {
  const speaker = new LocalSpeaker('');
  const events = {output:[], errors:[], windows:[]};
  const settings = {
    output: pcm => events.output.push(pcm),
    decision: info => events.windows.push(info),
    error: message => events.errors.push(message)
  };
  speaker.model = {
    async request(op, pcm) {return op==='A' ? pcm : Buffer.alloc(0);},
    async score() {return score;},
    close() {this.closed=true;}
  };
  return {speaker, events, settings};
}

test('invalidated registration blocks capture, never falls through to unfiltered audio', async()=>{
  const {speaker, events, settings} = fixture();
  const stream = speaker.open(settings);
  stream.push(Buffer.alloc(3840,3));
  assert.throws(()=>speaker.open(settings));
  speaker.invalidate();
  await stream.tail;
  assert.equal(events.errors.length,1);
  assert.equal(events.output.length,0);
  assert.throws(()=>speaker.open(settings));
  speaker.clear();
  assert.equal(speaker.open(settings),null);
  await assert.rejects(speaker.enroll(Buffer.alloc(96000)),/太短/);
});

test('identity gates short approvals and a final partial block without changing timing', async()=>{
  for (const [score, approval, pass] of [[0.56,true,true],[0.54,true,false],[0.14,false,false],[0.88,false,true]]) {
    const {speaker, events, settings} = fixture(score);
    const stream = speaker.open({...settings, approval});
    const pcm = Buffer.alloc(18240, 2);
    stream.push(pcm);
    await stream.finish();
    stream.close();
    assert.deepEqual(events.errors,[]);
    assert.deepEqual(Buffer.concat(events.output), pass?pcm:Buffer.alloc(pcm.length));
    assert.equal(events.windows.length, !approval && pass ? 2 : 1);
    assert.ok(events.windows.every(window => window.accepted === pass));
    assert.equal(events.windows.reduce((ms,window)=>ms+window.durationMs,0),pcm.length/32);
  }
});

test('late keyword and retired streams cannot authorize the next caller', async()=>{
  const {speaker} = fixture();
  const frame={generation:1,end:16000,audio:Buffer.alloc(32000,2).toString('base64')};
  const keyword={generation:1,receivedSamples:16000};
  assert.equal(await speaker.checkWake(keyword,[]),false);
  assert.equal(await speaker.checkWake(keyword,[frame]),true);
  const pending = speaker.checkWake(keyword,[frame]);
  speaker.invalidate();
  assert.equal(await pending,false);
});

test('dictation releases a strong prefix early, retains weak audio for retry and flushes once', async()=>{
  const {speaker,events,settings} = fixture();
  const probes = [];
  speaker.model.score = async pcm => {
    probes.push(pcm.length / 32);
    return probes.length === 1 ? 0.4 : 0.75;
  };
  const stream = speaker.open(settings);
  const speech = Buffer.alloc(720 * 32, 3);
  stream.push(speech.subarray(0,480 * 32));
  await stream.tail;
  assert.equal(events.output.length,0);
  stream.push(speech.subarray(480 * 32));
  await stream.tail;
  assert.deepEqual(probes,[480,720]);
  assert.deepEqual(Buffer.concat(events.output),speech);
  const tail = Buffer.alloc(80 * 32, 2);
  stream.push(tail);
  await Promise.all([stream.finish(),stream.finish()]);
  stream.close();
  assert.deepEqual(Buffer.concat(events.output),Buffer.concat([speech,tail]));
});

test('a pause clears prior speaker context and approval never releases a prefix', async()=>{
  const {speaker,settings,events} = fixture();
  const speech = Buffer.alloc(480 * 32, 3);
  const stream = speaker.open(settings);
  stream.push(speech);
  await stream.tail;
  assert.deepEqual(Buffer.concat(events.output),speech);
  speaker.model.score = async pcm => pcm.length > 960 * 32 ? 0.9 : 0.37;
  stream.push(Buffer.concat([Buffer.alloc(300 * 32),speech]));
  await stream.finish();
  stream.close();
  assert.deepEqual(Buffer.concat(events.output),Buffer.concat([speech,Buffer.alloc(780 * 32)]));
  events.output.length = 0;
  speaker.model.score = async () => 0.95;
  const approval = speaker.open({...settings,approval:true});
  approval.push(speech);
  await approval.tail;
  assert.equal(events.output.length,0);
  speaker.model.score = async () => 0.54;
  await approval.finish();
  approval.close();
  assert.deepEqual(Buffer.concat(events.output),Buffer.alloc(speech.length));
});
