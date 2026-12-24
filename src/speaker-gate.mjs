import {WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';
// Sentence buffering happens before S2S, so rejected speakers never reach ASR.
export class SpeakerGate {
 constructor({url,onAudio,onState,Socket=WebSocket,connectTimeoutMs=8000,requestTimeoutMs=15000}){Object.assign(this,{url,onAudio,onState,Socket,connectTimeoutMs,requestTimeoutMs});this.closed=false;this.transport=0;this.epoch=0;this.pending=new Map();this.frames=[];this.bytes=0;this.silence=0;this.locked=false;this.jobs=0;this.chain=Promise.resolve();}
 async connect(){
  if(this.closed)throw Error('说话人会话已结束');
  if(this.socket?.readyState===1)return;
  if(this.connecting)return this.connecting;
  const transport=++this.transport;
  const current=socket=>!this.closed&&this.transport===transport&&this.socket===socket;
  const job=new Promise((resolve,reject)=>{const socket=this.socket=new this.Socket(this.url,{maxPayload:450000});const timer=setTimeout(()=>{reject(Error('说话人服务连接超时'));if(current(socket)){this.fail();socket.terminate();}},this.connectTimeoutMs);this.cancelConnect=()=>{clearTimeout(timer);reject(Error('说话人会话已关闭'));};
   socket.once('open',()=>{clearTimeout(timer);if(current(socket))resolve();else reject(Error('说话人连接已过期'));});socket.on('error',()=>{clearTimeout(timer);reject(Error('说话人服务不可用'));if(current(socket))this.fail();});socket.on('close',()=>{clearTimeout(timer);reject(Error('说话人服务断开'));if(current(socket))this.fail();});socket.on('message',raw=>{if(!current(socket))return;let value;try{value=JSON.parse(raw);}catch{return this.fail();}const p=this.pending.get(value.id);if(p){this.pending.delete(value.id);clearTimeout(p.timer);p.resolve(value);}});
  });this.connecting=job;try{await job;}finally{if(this.connecting===job){this.connecting=null;this.cancelConnect=null;}}
 }
 fail(){if(this.closed)return;this.locked=false;this.epoch++;this.frames=[];this.bytes=0;this.silence=0;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('说话人服务不可用，音频未放行'));}this.pending.clear();this.onState({state:'unavailable'});}
 async request(type,audio){const requestEpoch=this.epoch;await this.connect();if(requestEpoch!==this.epoch)throw Error('说话人请求已过期');if(this.closed)throw Error('说话人会话已结束');const id=randomUUID(),socket=this.socket;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);if(this.socket===socket&&requestEpoch===this.epoch)this.fail();reject(Error('说话人验证超时，音频未放行'));},this.requestTimeoutMs);this.pending.set(id,{resolve,reject,timer});try{socket.send(JSON.stringify({id,type,audio}),error=>{if(error){const p=this.pending.get(id);if(p){this.pending.delete(id);clearTimeout(timer);p.reject(Error('说话人请求发送失败'));if(this.socket===socket&&requestEpoch===this.epoch)this.fail();}}});}catch{this.pending.delete(id);clearTimeout(timer);reject(Error('说话人请求发送失败'));if(this.socket===socket&&requestEpoch===this.epoch)this.fail();}});}
 async enroll(audio){if(this.closed)throw Error('说话人会话已结束');this.epoch++;this.locked=false;this.frames=[];this.bytes=0;this.silence=0;const epoch=this.epoch;this.onState({state:'binding'});const result=await this.request('enroll',audio);if(epoch!==this.epoch)return false;this.locked=result.accepted===true;this.onState({state:this.locked?'locked':'unbound',reason:result.reason});return this.locked;}
 async keyword(audio){if(!this.locked)return false;const epoch=this.epoch,result=await this.request('verify',audio);return epoch===this.epoch&&result.accepted===true;}
 push(audio){
  if(!this.locked)return;
  const buffer=Buffer.from(audio,'base64');if(!buffer.length||buffer.length%2)return;
  let energy=0;for(let i=0;i<buffer.length;i+=2)energy+=(buffer.readInt16LE(i)/32768)**2;
  const quiet=Math.sqrt(energy/(buffer.length/2))<.008;
  if(quiet&&!this.bytes)return;
  this.frames.push(buffer);this.bytes+=buffer.length;this.silence=quiet?this.silence+buffer.length:0;
  if(this.silence>=16000||this.bytes>=256000)this.flush();
 }
 flush(){
  if(!this.bytes)return this.chain;
  const audio=Buffer.concat(this.frames),epoch=this.epoch;this.frames=[];this.bytes=0;this.silence=0;
  if(this.jobs>=2){this.fail();return this.chain;}
  this.jobs++;const work=async()=>{try{if(epoch!==this.epoch||!this.locked)return;const r=await this.request('verify',audio.toString('base64'));if(epoch!==this.epoch)return;const valid=r.accepted===true&&r.separated===true&&typeof r.audio==='string'&&r.audio.length<=384000&&/^[A-Za-z0-9+/]+={0,2}$/.test(r.audio);const pcm=valid?Buffer.from(r.audio,'base64'):null;if(pcm&&pcm.length>=19200&&pcm.length<=288000&&pcm.length%2===0){this.onAudio(r.audio);this.onState({state:'locked',score:r.score,elapsedMs:r.elapsedMs});}else this.onState({state:'rejected',reason:r.reason});}catch{if(epoch===this.epoch&&!this.closed)this.fail();}finally{this.jobs--;}};
  this.chain=this.chain.then(work,work);return this.chain;
 }
 close(){
  if(this.closed)return;this.closed=true;this.epoch++;this.transport++;this.locked=false;this.frames=[];this.bytes=0;this.silence=0;this.cancelConnect?.();
  for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('说话人会话结束'));}this.pending.clear();
  const socket=this.socket;this.socket=null;if(socket){if(socket.readyState===0)socket.terminate();else socket.close();}
  // Keep error listeners: ws may emit an error while closing an unfinished handshake.
 }
}
