import test from 'node:test';import assert from 'node:assert/strict';import {WebSocketServer} from 'ws';import {once} from 'node:events';
import {SpeakerGate} from '../../src/speaker-gate.mjs';
import http from 'node:http';
test('audio is withheld until enrolled, verified, and current; rejected sources never forward',async t=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');let accept=true,hold=false,held;const output=[],states=[];
 server.on('connection',ws=>ws.on('message',raw=>{const m=JSON.parse(raw),reply=()=>ws.send(JSON.stringify({id:m.id,accepted:accept,separated:true,score:.9,audio:m.type==='verify'?Buffer.alloc(32000,1).toString('base64'):undefined}));if(hold)held=reply;else reply();}));
 const gate=new SpeakerGate({url:`ws://127.0.0.1:${server.address().port}`,onAudio:x=>output.push(x),onState:s=>states.push(s)});
 t.after(async()=>{gate.close();for(const ws of server.clients)ws.terminate();await new Promise(r=>server.close(r));});
 const frame=Buffer.alloc(40000);for(let i=0;i<frame.length;i+=2)frame.writeInt16LE(900,i);
 gate.push(frame.toString('base64'));await gate.flush();assert.equal(output.length,0);
 assert.equal(await gate.enroll('AAAA'),true);gate.push(frame.toString('base64'));await gate.flush();assert.equal(output.length,1);
 accept=false;gate.push(frame.toString('base64'));await gate.flush();assert.equal(output.length,1);assert.equal(states.at(-1).state,'rejected');
 accept=true;hold=true;gate.push(frame.toString('base64'));const job=gate.flush();for(let i=0;i<100&&!held;i++)await new Promise(r=>setTimeout(r,5));gate.epoch++;held();await job;assert.equal(output.length,1);
});

test('late failure from old verification cannot revoke a new speaker binding',async()=>{
 const states=[];let rejectOld;const gate=new SpeakerGate({url:'unused',onAudio:()=>{},onState:s=>states.push(s)});
 gate.request=async type=>type==='enroll'?{accepted:true}:new Promise((_r,reject)=>rejectOld=reject);
 await gate.enroll('first');gate.push(Buffer.alloc(40000,16).toString('base64'));const old=gate.flush();
 while(!rejectOld)await new Promise(r=>setImmediate(r));await gate.enroll('second');rejectOld(Error('old transport failed'));await old;
 assert.equal(gate.locked,true);assert.equal(states.at(-1).state,'locked');gate.close();
});

test('closed speaker gate cannot bind or reopen again',async()=>{
 const gate=new SpeakerGate({url:'unused',onAudio:()=>{},onState:()=>{}});let requests=0;
 gate.request=async()=>{requests++;return {accepted:true};};gate.close();
 await assert.rejects(gate.enroll('audio'),/结束|关闭/);assert.equal(requests,0);
});

test('closing during a real WebSocket handshake rejects promptly without uncaught errors',async t=>{
 const sockets=new Set(),server=http.createServer();server.on('upgrade',(_req,socket)=>sockets.add(socket));server.listen(0,'127.0.0.1');await once(server,'listening');
 const gate=new SpeakerGate({url:`ws://127.0.0.1:${server.address().port}`,onAudio:()=>{},onState:()=>{},connectTimeoutMs:1000});
 t.after(async()=>{gate.close();for(const socket of sockets)socket.destroy();await new Promise(r=>server.close(r));});
 const pending=gate.connect(),rejected=assert.rejects(pending,/关闭|结束/);await new Promise(r=>setTimeout(r,20));gate.close();await rejected;await new Promise(r=>setTimeout(r,20));
});

test('an old request timeout cannot erase a later successful enrollment',async t=>{
 const server=new WebSocketServer({port:0,host:'127.0.0.1'});await once(server,'listening');
 server.on('connection',ws=>ws.on('message',raw=>{const m=JSON.parse(raw);if(m.type==='enroll')ws.send(JSON.stringify({id:m.id,accepted:true}));}));
 const gate=new SpeakerGate({url:`ws://127.0.0.1:${server.address().port}`,onAudio:()=>{},onState:()=>{},requestTimeoutMs:100});
 t.after(async()=>{gate.close();for(const ws of server.clients)ws.terminate();await new Promise(r=>server.close(r));});
 await gate.enroll('first');const rejected=assert.rejects(gate.request('verify','old'),/超时/);await new Promise(r=>setTimeout(r,10));await gate.enroll('second');await rejected;assert.equal(gate.locked,true);
});

test('malformed accepted audio is rejected instead of forwarded to S2S',async()=>{
 const output=[],states=[],gate=new SpeakerGate({url:'unused',onAudio:x=>output.push(x),onState:s=>states.push(s)});
 let response;gate.request=async type=>type==='enroll'?{accepted:true}:response;await gate.enroll('fixture');
 for(const value of ['', 'not base64!', 'AAAA', Buffer.alloc(32000).toString('base64')]){
  response={accepted:true,audio:value,separated:value!=='',score:.9};
  if(value.length>100)delete response.separated;
  gate.push(Buffer.alloc(40000,16).toString('base64'));await gate.flush();
 }
 assert.equal(output.length,0);assert.equal(states.at(-1).state,'rejected');gate.close();
});
