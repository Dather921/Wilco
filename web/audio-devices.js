import {attachPCM,pcmBase64} from './pcm-capture.js';
// Chromium device IDs may change when the local origin changes after restart.
export function resolveDevice(devices, kind, id='default', label='') {
  if (!id || id==='default') return 'default';
  const candidates=devices.filter(d=>d.kind===kind);
  if(candidates.some(d=>d.deviceId===id))return id;
  const matches=candidates.filter(d=>label&&d.label===label);
  if(matches.length===1)return matches[0].deviceId;
  throw new Error(`${kind==='audioinput'?'麦克风':'扬声器'}“${label||id}”不可用，请在设置中重新选择。`);
}
export async function selectedDevices(settings={}) {
  const devices=await navigator.mediaDevices.enumerateDevices();
  return {input:resolveDevice(devices,'audioinput',settings.microphoneId,settings.microphoneLabel),output:resolveDevice(devices,'audiooutput',settings.speakerId,settings.speakerLabel)};
}
export function pcm16(input,rate){
  const ratio=rate/16000,pcm=new Int16Array(Math.floor(input.length/ratio));
  for(let i=0;i<pcm.length;i++)pcm[i]=Math.max(-1,Math.min(1,input[Math.floor(i*ratio)]))*32767;
  let binary='';for(const b of new Uint8Array(pcm.buffer))binary+=String.fromCharCode(b);
  return btoa(binary);
}
export class KeywordCapture {
  constructor(host){this.host=host;this.generation=0;}
  async configure(settings){
    const signature=JSON.stringify([settings.keywordEnabled,settings.microphoneId,settings.microphoneLabel]);
    if(signature===this.signature)return;this.signature=signature;this.stop();const generation=this.generation;
    const key=JSON.stringify([settings.microphoneId||'default',settings.microphoneLabel||'']);
    if(!settings.keywordEnabled||!this.host)return;
    try{
      const devices=await navigator.mediaDevices.enumerateDevices();
      const id=resolveDevice(devices,'audioinput',settings.microphoneId,settings.microphoneLabel);
      const stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:id},echoCancellation:true,noiseSuppression:true},video:false});
      if(generation!==this.generation){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;this.context=new AudioContext();await this.context.resume();if(generation!==this.generation)return;
      const context=this.context;let recovering=false;
      context.onstatechange=async()=>{if(generation!==this.generation||recovering)return;if(context.state==='running'){this.host.keywordCapture({key,ready:true});return;}if(context.state==='closed'){this.host.keywordCapture({key,ready:false,error:'唤醒音频已关闭，请重新启用唤醒。'});return;}
        recovering=true;this.host.keywordCapture({key,ready:false});try{await context.resume();if(generation===this.generation)this.host.keywordCapture({key,ready:context.state==='running',...(context.state==='running'?{}:{error:'唤醒音频已挂起，请重新启用唤醒。'})});}catch(e){if(generation===this.generation)this.host.keywordCapture({key,ready:false,error:'唤醒音频恢复失败：'+e.message});}finally{recovering=false;}};
      const processor=await attachPCM({context,stream,current:()=>generation===this.generation,
        onFrame:pcm=>this.host.keywordAudio(key,pcmBase64(pcm)),
        onError:error=>this.host.keywordCapture({key,ready:false,error:error.message})});
      if(generation!==this.generation){processor.disconnect();return;}this.processor=processor;
      stream.getAudioTracks()[0].onended=()=>{if(generation===this.generation){this.stop();this.signature=null;this.host.keywordCapture({key,ready:false,error:'唤醒麦克风已断开，请重新选择设备。'});}};
      this.host.keywordCapture({key,ready:true,backend:this.processor.backend});
    }catch(e){if(generation===this.generation){this.stop();this.signature=null;this.host.keywordCapture({key,ready:false,error:e.message});}}
  }
  acquire(){if(!this.stream||!this.stream.getAudioTracks().some(t=>t.readyState==='live'))throw Error('本地唤醒麦克风不可用，请重新启用唤醒');return this.stream.clone();}
  stop(){this.generation++;this.processor?.disconnect();this.input?.disconnect();this.stream?.getTracks().forEach(t=>t.stop());this.context?.close().catch(()=>{});this.processor=this.input=this.stream=this.context=null;}
}
