import {randomUUID} from 'node:crypto';
import {PcmToneGuard} from './pcm-quality.mjs';

export function speechChunks(text){
  const normalized=String(text).normalize('NFKC').replace(/https?:\/\/\S+/gu,'链接').replace(/(\d{1,2}):(\d{2})/gu,(_m,h,m)=>`${h}点${m==='00'?'':m+'分'}`).replace(/[*#`]/gu,'').trim();
  const out=[];for(const phrase of normalized.match(/[^。！？!?\n]+[。！？!?]?/gu)||[]){
    let remaining=phrase.trim();while(remaining.length>48){const at=Math.max(remaining.lastIndexOf('，',47),remaining.lastIndexOf(',',47),31);out.push(remaining.slice(0,at+1));remaining=remaining.slice(at+1).trim();}if(remaining)out.push(remaining);
  }return out;
}

// Keep one prosodic context for a response rather than restarting the voice at
// every full stop. The server's 400-character bound still applies.
export function speechRequests(text){
  const result=[];
  for(const chunk of speechChunks(text)){
    if(result.length&&result.at(-1).length+chunk.length+1<=180)result[result.length-1]+=' '+chunk;
    else result.push(chunk);
  }
  return result;
}

// Explicit text -> audio requests only. No ASR, chat model, tools or automatic reply.
export class TTSBroker{
  constructor({settings,send,fetchImpl=fetch,diagnostics}){Object.assign(this,{settings,send,fetchImpl,diagnostics});this.queue=Promise.resolve();this.epoch=0;this.cache=new Map();this.closed=false;}
  speak(feedback){
    const s=this.settings();if(this.closed)return;if(this.muted||s.editorSpeechOutput==='off'||!['question','answer','result'].includes(feedback.kind)){this.send({type:'editor_speech_status',responseId:feedback.id,reason:this.muted?'muted':s.editorSpeechOutput==='off'?'output_disabled':'visual_feedback'});return;}
    const epoch=this.epoch,responseId=feedback.id||randomUUID();
    const work=async()=>{
      if(this.closed||epoch!==this.epoch)return;
      const controller=this.controller=new AbortController();let sequence=0,requestIndex=0;this.responseId=responseId;const started=performance.now();
      const frame=(pcm,rate)=>{if(epoch===this.epoch&&!this.closed)this.send({type:'editor_audio',responseId,sequence:++sequence,rate,audio:pcm.toString('base64')});};
      try{
        this.send({type:'editor_audio_start',responseId});
        for(const text of speechRequests(feedback.text).slice(0,12)){
          if(controller.signal.aborted)break;
          const requestId=responseId+':tts:'+(++requestIndex),requestStarted=performance.now();let previousChunk=requestStarted,chunkIndex=0,totalSamples=0,quiet=0,longestQuiet=0;
          const log=(step,data,pcm,rate)=>this.diagnostics?.(step,{responseId,requestId,requestIndex,...data},pcm,rate);
          log('tts.request',{text,voice:s.ttsVoice||'Vivian',endpoint:s.ttsUrl||'http://127.0.0.1:8778',time:Date.now()});
          const capture=(pcm,rate,cached=false)=>{let energy=0,peak=0;for(let i=0;i<pcm.length;i+=2){const value=pcm.readInt16LE(i)/32768;energy+=value*value;peak=Math.max(peak,Math.abs(value));quiet=Math.abs(value)<.003?quiet+1:0;longestQuiet=Math.max(longestQuiet,quiet);if(quiet>=rate*3)throw Error('合成音频出现异常长静音，已停止本次播报');}const samples=pcm.length/2,now=performance.now();totalSamples+=samples;log('tts.chunk',{chunkIndex:++chunkIndex,bytes:pcm.length,rate,samples,totalSamples,audioMs:totalSamples/rate*1000,rms:Math.sqrt(energy/Math.max(1,samples)),peak,longestQuietMs:longestQuiet/rate*1000,gapMs:now-previousChunk,elapsedMs:now-requestStarted,cached},pcm,rate);previousChunk=now;};
          const key=JSON.stringify([s.ttsUrl,s.ttsVoice||'Vivian',text]);
          if(this.cache.has(key)){const entry=this.cache.get(key);if(entry.identity)this.send({...entry.identity,responseId});capture(entry.pcm,entry.rate,true);frame(entry.pcm,entry.rate);log('tts.end',{cached:true,elapsedMs:performance.now()-requestStarted,totalSamples,rate:entry.rate});continue;}
          const response=await this.fetchImpl((s.ttsUrl||'http://127.0.0.1:8778').replace(/\/$/u,'')+'/v1/speech',{
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,voice:s.ttsVoice||'Vivian',language:'Chinese',request_id:responseId}),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(120000)])});
          if(!response.ok)throw Error('TTS服务 HTTP '+response.status);
          log('tts.request',{stage:'headers',status:response.status,elapsedMs:performance.now()-requestStarted});
          const voice=response.headers.get('x-talk-voice'),profile=response.headers.get('x-talk-voice-profile');
          const identity=voice?{type:'editor_speech_identity',voice,profile:profile||'preset-unversioned',backend:response.headers.get('x-talk-tts-backend')||'unknown'}:null;
          if(identity)this.send({...identity,responseId});
          const contentType=response.headers.get('content-type')||'';
          if(/json|wav|mpeg|mp3|ogg|flac/iu.test(contentType))throw Error('TTS返回的不是PCM16音频，已停止播放');
          const rate=Number(response.headers.get('x-audio-sample-rate')||24000);if(![16000,22050,24000,44100,48000].includes(rate))throw Error('TTS采样率无效');
          const channels=response.headers.get('x-audio-channels'),format=response.headers.get('x-audio-format');
          if(channels&&channels!=='1'||format&&!['pcm_s16le','s16le','pcm16','pcm16le'].includes(format))throw Error('TTS音频格式不兼容，要求单声道PCM16');
          const toneGuard=new PcmToneGuard(rate);let held=[],heldBytes=0,startedAudio=false;
          const guardedFrame=part=>{toneGuard.inspect(part);if(startedAudio)frame(part,rate);else{held.push(part);heldBytes+=part.length;if(heldBytes>=rate*2*.30){frame(Buffer.concat(held),rate);held=[];startedAudio=true;}}};
          const chunks=[];let tail=Buffer.alloc(0),bytes=0;
          for await(const raw of response.body){
            const pcm=Buffer.concat([tail,Buffer.from(raw)]),even=pcm.length-pcm.length%2;tail=pcm.subarray(even);if(!even)continue;
            const part=pcm.subarray(0,even);bytes+=part.length;if(bytes>rate*2*90)throw Error('TTS输出超长');chunks.push(part);capture(part,rate);guardedFrame(part);
          }
          if(tail.length)throw Error('TTS尾包格式不完整');
          if(!bytes)throw Error('TTS未返回音频');
          if(held.length)frame(Buffer.concat(held),rate);
          log('tts.end',{bytes,rate,audioMs:bytes/2/rate*1000,totalSamples,elapsedMs:performance.now()-requestStarted,longestQuietMs:longestQuiet/rate*1000});
          if(text.length<=32&&bytes<rate*2*20&&epoch===this.epoch){this.cache.set(key,{pcm:Buffer.concat(chunks),rate,identity});while(this.cache.size>16)this.cache.delete(this.cache.keys().next().value);}
        }
        this.diagnostics?.('tts.end',{responseId,stage:'response',frames:sequence,requests:requestIndex,elapsedMs:performance.now()-started,cancelled:controller.signal.aborted});
        if(epoch===this.epoch&&!this.closed)this.send({type:'editor_audio_end',responseId});
      }catch(error){this.diagnostics?.('tts.error',{responseId,error:error.message,name:error.name,elapsedMs:performance.now()-started,cancelled:controller.signal.aborted});if(!controller.signal.aborted&&epoch===this.epoch&&!this.closed){this.send({type:'editor_notice',code:'tts_unavailable',message:'语音播报暂不可用，文字已保留：'+error.message});this.send({type:'editor_audio_cancel',responseId});}}
      finally{if(this.controller===controller)this.controller=null;}
    };
    this.queue=this.queue.then(work,work);return this.queue;
  }
  cancel(){this.diagnostics?.('tts.end',{responseId:this.responseId,stage:'cancel',reason:'client_cancel'});this.epoch++;this.controller?.abort();this.send({type:'editor_audio_cancel'});}
  close(){this.cancel();this.closed=true;this.cache.clear();}
}
