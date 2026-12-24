import {t, errorText} from './i18n.js';
import {attachPCM,pcmBase64} from './pcm-capture.js';
import {resolveDevice} from './audio-devices.js';

// Owns a short, visible ASR-only microphone session, separate from dictation.
export class ApprovalCapture{
  constructor(status=()=>{}){this.status=status;this.epoch=0;}
  async start(task){
    this.stop();const epoch=this.epoch;this.questionId=task.questionId;
    this.status(t('正在连接语音回答…'));
    try{
      const settings=await fetch('/api/settings').then(r=>r.json());if(epoch!==this.epoch)return;
      const devices=await navigator.mediaDevices.enumerateDevices();if(epoch!==this.epoch)return;
      const acquired=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:resolveDevice(devices,'audioinput',settings.microphoneId,settings.microphoneLabel)},echoCancellation:true,noiseSuppression:true},video:false});
      if(epoch!==this.epoch){acquired.getTracks().forEach(t=>t.stop());return;}
      this.stream=acquired;const context=this.context=new AudioContext();await context.resume();if(epoch!==this.epoch)return;
      const url=new URL('/api/approval/voice',location.href);url.protocol=location.protocol==='https:'?'wss:':'ws:';url.searchParams.set('executionId',task.executionId);url.searchParams.set('questionId',task.questionId);
      const socket=this.socket=new WebSocket(url);let ready=false,seq=0;
      socket.onmessage=event=>{
        if(epoch!==this.epoch)return;const e=JSON.parse(event.data);
        if(e.type==='approval_ready'){ready=true;this.status(settings.speechLanguage==='en'?t('请说 yes 或 no，或使用下方按钮。')
          :e.filtered?t('只听本人，请说“我同意”或“我不同意”'):t('正在听，请回答“是”或“否”'));}
        if(e.type==='approval_retry')this.status(errorText(e.message));
        if(e.type==='approval_answered'){this.stop();this.status(e.allowed?t('已批准'):t('已拒绝'));}
        if(e.type==='approval_error'||e.type==='approval_closed'){this.stop();this.status(errorText(e.message));}
      };
      socket.onclose=()=>{if(epoch===this.epoch){this.stop();this.status(t('语音回答已结束，可点击按钮继续'));}};
      socket.onerror=()=>{if(epoch===this.epoch){this.stop();this.status(t('语音回答连接失败，请使用批准或拒绝按钮'));}};
      const capture=await attachPCM({context,stream:acquired,current:()=>epoch===this.epoch,
        onFrame:pcm=>{if(ready&&socket.readyState===1){if(socket.bufferedAmount>128000){this.stop();this.status(t('语音网络积压，请使用按钮'));return;}socket.send(JSON.stringify({type:'audio',seq:seq++,audio:pcmBase64(pcm)}));}},
        onError:()=>{this.stop();this.status(t('麦克风不可用，请使用按钮'));}});
      if(epoch!==this.epoch){capture.disconnect();return;}this.capture=capture;
      this.timer=setTimeout(()=>{if(epoch===this.epoch){this.stop();this.status(t('语音回答已超时，可点击麦克风重试'));}},22000);
    }catch(error){if(epoch===this.epoch){this.stop();this.status(t('语音回答不可用：')+errorText(error.message)+t('，可直接点击按钮'));}}
  }
  stop(){this.epoch++;clearTimeout(this.timer);this.questionId=null;this.capture?.disconnect();this.capture=null;this.stream?.getTracks().forEach(t=>t.stop());this.stream=null;void this.context?.close().catch(()=>{});this.context=null;this.socket?.close();this.socket=null;}
}
