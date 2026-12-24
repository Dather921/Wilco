import test from 'node:test';import assert from 'node:assert/strict';import {VoiceClient} from '../../web/voice.js';
function setup(t,getMedia){const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');const oldWS=globalThis.WebSocket,oldAC=globalThis.AudioContext,oldLoc=globalThis.location;
 const sockets=[];class Socket {static OPEN=1;constructor(){this.readyState=1;sockets.push(this);}send(value){(this.sent??=[]).push(JSON.parse(value));}close(){this.readyState=3;}}
 class Context{sampleRate=48000;destination={};resume(){return Promise.resolve();}close(){return Promise.resolve();}createMediaStreamSource(){return {connect(){},disconnect(){}};}createScriptProcessor(){return {connect(){},disconnect(){}};}}
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:getMedia,enumerateDevices:async()=>[]}}});globalThis.WebSocket=Socket;globalThis.AudioContext=Context;globalThis.location={origin:'http://127.0.0.1:1'};
 t.after(()=>{if(original)Object.defineProperty(globalThis,'navigator',original);else delete globalThis.navigator;globalThis.WebSocket=oldWS;globalThis.AudioContext=oldAC;globalThis.location=oldLoc;});return sockets;
}
test('startup transport failure preserves its cause without acquiring microphone',async t=>{
 const old=globalThis.window;let acquired=0;const sockets=setup(t,async()=>{acquired++;});globalThis.window={desktopHost:{ensureSpeech:async()=>{throw Error("Error invoking remote method 'speech-ensure': Error: SSH认证失败");}}};t.after(()=>{if(old===undefined)delete globalThis.window;else globalThis.window=old;});const events=[],v=new VoiceClient(e=>events.push(e));await assert.rejects(v.connect(false),/SSH认证失败/);assert.equal(events.at(-1).message,'SSH认证失败');assert.equal(acquired,0);assert.equal(sockets.length,0);
});

test('voice error is preserved and releases microphone instead of becoming generic idle',async t=>{
 let stops=0;const sockets=setup(t,async()=>({getTracks:()=>[{stop:()=>stops++}]}));const events=[],v=new VoiceClient(e=>events.push(e));await v.start(false);
 sockets[0].onmessage({data:JSON.stringify({type:'error',message:'remote unavailable'})});assert.equal(events.at(-1).type,'error');assert.equal(events.at(-1).message,'remote unavailable');assert.equal(stops,1);assert.equal(v.stopped,true);assert.ok(!events.some(e=>e.type==='stopped'));
});
test('stopping during microphone acquisition discards a late stream without connecting',async t=>{
 let resolve,stops=0;const sockets=setup(t,()=>new Promise(r=>resolve=r));const v=new VoiceClient(()=>{});const pending=v.start(false);await new Promise(r=>setImmediate(r));v.stop();resolve({getTracks:()=>[{stop:()=>stops++}]});await pending;assert.equal(stops,1);assert.equal(sockets.length,0);
});
test('a late close from an old voice connection cannot stop a new connection',async t=>{
 const sockets=setup(t,async()=>({getTracks:()=>[{stop(){}}]}));const v=new VoiceClient(()=>{});await v.start(false);const oldClose=sockets[0].onclose;v.stop();await v.start(false);oldClose();assert.equal(v.stopped,false);assert.equal(v.socket,sockets[1]);v.stop();
});

test('voice uses selected microphone and output sink; missing device never opens default mic',async t=>{
 let constraints,stops=0;const sockets=setup(t,async c=>{constraints=c;return {getTracks:()=>[{stop:()=>stops++}]};});
 navigator.mediaDevices.enumerateDevices=async()=>[{kind:'audioinput',deviceId:'mic-new',label:'USB'},{kind:'audiooutput',deviceId:'speaker-new',label:'Speakers'}];
 let sink;AudioContext.prototype.setSinkId=async id=>{sink=id;};
 const events=[],v=new VoiceClient(e=>events.push(e));
 await v.start(false,{microphoneId:'mic-old',microphoneLabel:'USB',speakerId:'speaker-old',speakerLabel:'Speakers'});
 assert.equal(constraints.audio.deviceId.exact,'mic-new');assert.equal(sink,'speaker-new');assert.equal(sockets.length,1);v.stop();
 constraints=null;await v.start(false,{microphoneId:'missing',microphoneLabel:'Unplugged'});assert.equal(constraints,null);assert.equal(events.at(-1).type,'error');assert.match(events.at(-1).message,/不可用/);assert.equal(stops,1);
});

test('finish speaking releases mic but preserves response socket; resume uses same session',async t=>{
 let stops=0;const sockets=setup(t,async()=>({getTracks:()=>[{stop:()=>stops++}]}));
 const events=[],v=new VoiceClient(e=>events.push(e));await v.start(false);sockets[0].onmessage({data:JSON.stringify({type:'connected'})});
 const socket=v.socket,context=v.context;v.pause();assert.equal(stops,1);assert.equal(v.paused,true);assert.equal(v.ready,true);assert.equal(v.socket,socket);assert.equal(v.context,context);assert.equal(socket.sent.at(-1).type,'pause_input');
 socket.onmessage({data:JSON.stringify({type:'transcript',role:'assistant',text:'听见了'})});assert.equal(events.at(-1).text,'听见了');
 await v.resume();assert.equal(v.paused,false);assert.equal(sockets.length,1);assert.equal(socket.sent.at(-1).type,'resume_input');v.stop();assert.equal(stops,2);
});

test('text-only Quick connection never acquires microphone or constructs an AudioContext',async t=>{
 let acquired=0;const sockets=setup(t,async()=>{acquired++;throw new Error('Microphone must not be opened');});
 navigator.mediaDevices.enumerateDevices=async()=>{throw new Error('Text should not enumerate devices');};
 const v=new VoiceClient(()=>{}),id='text-00000000-0000-4000-8000-000000000000';
 const pending=v.sendText('只讨论方案',{id});await new Promise(r=>setImmediate(r));
 sockets[0].onopen();assert.equal(sockets[0].sent[0].microphone,false);assert.equal(sockets[0].sent[0].output,'text');
 sockets[0].onmessage({data:JSON.stringify({type:'connected'})});await new Promise(r=>setImmediate(r));
 assert.equal(sockets[0].sent.at(-1).type,'text');assert.equal(v.context,null);assert.equal(acquired,0);
 sockets[0].onmessage({data:JSON.stringify({type:'text_accepted',id})});await pending;v.stop();
});

test('speaker preparation failure keeps the text connection usable',async t=>{
 const original=globalThis.window;globalThis.window={desktopHost:{ensureSpeech:async()=>{},ensureSpeaker:async()=>{throw Error('speaker unavailable');}}};t.after(()=>{if(original===undefined)delete globalThis.window;else globalThis.window=original;});
 const sockets=setup(t,async()=>{throw Error('must not acquire microphone');}),v=new VoiceClient(()=>{});
 await v.start(false,{},false);sockets[0].onmessage({data:JSON.stringify({type:'connected'})});
 await assert.rejects(v.bindSpeaker('AAAA'),/speaker unavailable/);assert.equal(v.ready,true);assert.equal(v.stopped,false);
 const id='text-00000000-0000-4000-8000-000000000000',pending=v.sendText('仍然可以文字交流',{id});await new Promise(r=>setImmediate(r));assert.equal(sockets[0].sent.at(-1).type,'text');sockets[0].onmessage({data:JSON.stringify({type:'text_accepted',id})});await pending;v.stop();
});
