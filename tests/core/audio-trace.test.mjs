import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveDevice} from '../../web/audio-devices.js';
import {VoiceTraces,sanitizeTrace} from '../../src/voice-trace.mjs';
test('saved devices rebind by unique label after origin change but never fall back silently',()=>{
 const devices=[{kind:'audioinput',deviceId:'new',label:'USB mic'},{kind:'audiooutput',deviceId:'speaker',label:'USB mic'}];
 assert.equal(resolveDevice(devices,'audioinput','old','USB mic'),'new');
 assert.equal(resolveDevice(devices,'audioinput','default'),'default');
 assert.throws(()=>resolveDevice(devices,'audioinput','missing','Headset'),/不可用/);
 assert.throws(()=>resolveDevice([...devices,{kind:'audioinput',deviceId:'second',label:'USB mic'}],'audioinput','old','USB mic'),/不可用/);
});
test('trace records remain session-bound, preserve handoff payload, and redact credentials',()=>{
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'talk-trace-'));
 try{
  const traces=new VoiceTraces(directory,()=>({apiKey:'secret-example'}));const first=traces.create(),second=traces.create();
  first.write('pi.handoff.request',{payload:{goal:'Create example.txt',requestGuard:()=>{}},apiKey:'secret-example',text:'Bearer abc secret-example'});
  second.write('session.start',{value:2});
  const rows=traces.read(first.id);assert.equal(rows.length,1);assert.equal(rows[0].data.payload.goal,'Create example.txt');assert.ok(!JSON.stringify(rows).includes('secret-example'));assert.ok(!JSON.stringify(rows).includes('Bearer abc'));
  assert.throws(()=>traces.read('../escape'),/Invalid/);assert.equal(traces.list().length,2);
  assert.equal(sanitizeTrace({audio:'aaaa'}).audio,'[binary omitted]');
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
});
