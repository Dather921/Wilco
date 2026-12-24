import {AudioPlayer} from './audio-player.js';
import {selectedDevices} from './audio-devices.js';
export class VoiceClient {
  constructor(onEvent){this.onEvent=onEvent;this.sources=new Set();this.nextAudio=0;this.generation=0;this.stopped=true;this.playbackEnabled=false;this.preference='auto';this.waiters=[];this.finishedResponses=new Set();this.cancelledResponses=new Set();this.audioEpoch=0;}
  async start(desktop,settings={},microphone=true){
    if(this.ready){this.deviceSettings=settings;if(microphone)await this.resume();return;}
    this.stop(false);this.lastError=null;const generation=++this.generation;this.stopped=false;this.paused=!microphone;this.ready=false;this.deviceSettings=settings;this.desktopAllowed=desktop;this.onEvent({type:'starting',microphone});
    const current=()=>generation===this.generation&&!this.stopped;
    this.startTimer=setTimeout(()=>{if(current())this.fail('语音初始化超时，请检查麦克风、隧道和语音服务。');},20000);this.startTimer.unref?.();
    try{
      await globalThis.window?.desktopHost?.ensureSpeech?.();if(!current())return;
      let devices,stream;if(microphone){devices=await selectedDevices(settings);if(!current())return;
      stream=await (this.acquireInput?this.acquireInput():navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:devices.input},echoCancellation:true,noiseSuppression:true},video:false}));
      if(!current()){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;await this.ensureOutput(settings,devices.output);if(!current())return;}else if(this.playbackEnabled){await this.ensureOutput(settings);if(!current())return;}
      const socket=new WebSocket(location.origin.replace('http','ws')+'/api/voice'+(this.sessionId?'?session='+encodeURIComponent(this.sessionId)+'&generation='+this.sessionGeneration:''));this.socket=socket;
      socket.onopen=()=>{if(current())socket.send(JSON.stringify({type:'start',inputMode:this.inputMode||'task',desktop,microphone,composer:microphone&&settings.confirmTasks===true,taskId:this.taskId,output:this.playbackEnabled?'audio':'text',preference:this.preference}));};
      socket.onmessage=e=>{if(!current())return;try{const msg=JSON.parse(e.data);
        if(msg.type==='error'){this.fail(msg.message);return;}
        if(msg.type==='disconnected'){this.fail('语音服务连接已断开，请重新开始说话。');return;}
        if(msg.type==='control_stop')this.pause({finished:['composer_finished','composer_cancelled'].includes(msg.reason)});
        if(msg.type==='speaker_bound'&&this.speakerPending?.requestId===msg.requestId){const p=this.speakerPending;this.speakerPending=null;if(msg.accepted)p.resolve();else p.reject(Error('未能可靠锁定唤醒者，请单独说出完整唤醒词'));}
        if(msg.type==='connected'){if(this.inputDiagnostics)socket.send(JSON.stringify({type:'audio_input',settings:this.inputDiagnostics}));clearTimeout(this.startTimer);this.ready=true;this.traceId=msg.traceId;for(const waiter of this.waiters.splice(0))waiter.resolve();}
        if(msg.type==='text_accepted'){if(this.textPending?.id===msg.id){this.textPending.resolve(msg);this.textPending=null;}}
        if(msg.type==='text_error'){this.textPending?.reject(new Error(msg.message));this.textPending=null;}
        if(msg.type==='audio'){void this.receiveAudio(msg);}
        else if(msg.type==='interrupt'){if(msg.responseId)this.cancelledResponses.add(msg.responseId);else this.audioEpoch++;this.player?.cancel(msg.responseId,msg.reason||'interrupted');}
        else if(msg.type==='response_done'){this.finishedResponses.add(msg.responseId);this.player?.finish(msg.responseId);this.onEvent(msg);}
        else this.onEvent(msg);
      }catch(error){this.fail('语音数据处理失败：'+error.message);}};
      socket.onerror=()=>{if(current())this.fail('语音通道连接失败，请检查隧道和服务。');};
      socket.onclose=()=>{if(current())this.fail('语音连接已断开，请重新开始说话。');};
      if(microphone){this.attachInput(stream,current,socket);}
    }catch(error){if(current())this.fail(error.name==='NotAllowedError'?'麦克风访问未获允许，请检查系统麦克风权限。':error.name==='NotFoundError'?'未找到可用麦克风。':error.message);}
  }
  attachInput(stream,current,socket){
      const actual=stream.getAudioTracks?.()[0]?.getSettings?.()||{};this.inputDiagnostics={echoCancellation:actual.echoCancellation??null,noiseSuppression:actual.noiseSuppression??null,channelCount:actual.channelCount??null,sampleRate:actual.sampleRate??null};this.onEvent({type:'audio_input',settings:this.inputDiagnostics});
      this.input=this.context.createMediaStreamSource(stream);this.processor=this.context.createScriptProcessor(2048,1,1);
      this.processor.onaudioprocess=e=>{if(!current()||this.paused||!this.ready||socket.readyState!==WebSocket.OPEN)return;
        const input=e.inputBuffer.getChannelData(0),ratio=this.context.sampleRate/16000,pcm=new Int16Array(Math.floor(input.length/ratio));
        for(let i=0;i<pcm.length;i++)pcm[i]=Math.max(-1,Math.min(1,input[Math.floor(i*ratio)]))*32767;
        const bytes=new Uint8Array(pcm.buffer);let binary='';for(const b of bytes)binary+=String.fromCharCode(b);
        socket.send(JSON.stringify({type:'audio',audio:btoa(binary)}));
      };
      this.input.connect(this.processor);this.processor.connect(this.context.destination);
  }
  async ensureOutput(settings=this.deviceSettings||{},sink){
    if(this.outputPromise)return this.outputPromise;if(this.context)return;const generation=this.generation;this.outputPromise=this.createOutput(settings,sink,generation);try{return await this.outputPromise;}finally{this.outputPromise=null;}
  }
  async createOutput(settings,sink,generation){
    if(sink===undefined){const {resolveDevice}=await import('./audio-devices.js');sink=resolveDevice(await navigator.mediaDevices.enumerateDevices(),'audiooutput',settings.speakerId,settings.speakerLabel);}
    if(generation!==this.generation)throw new Error('连接已取消');const context=new AudioContext();this.context=context;
    if(sink!=='default'){if(!context.setSinkId)throw new Error('当前运行环境不支持扬声器选择');await context.setSinkId(sink);}await context.resume();this.player=new AudioPlayer(context,e=>{this.onEvent({type:'playback',...e});if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify({type:'playback_trace',traceId:this.traceId,...e}));});
  }
  async connect(desktop,settings={}){
    if(this.stopped)await this.start(desktop,settings,false);
    if(this.ready)return;
    if(this.stopped)throw new Error(this.lastError||'语音连接失败，请检查服务设置。');
    await new Promise((resolve,reject)=>this.waiters.push({resolve,reject}));
  }
  async setPlayback(enabled,preference=this.preference){
    this.preference=preference;
    this.playbackEnabled=enabled;
    if(preference==='never')this.player?.mute(true);else this.player?.mute(false);
    if(enabled&&this.ready)await this.ensureOutput();
    if(this.ready)this.socket.send(JSON.stringify({type:'set_output',output:enabled?'audio':'text',preference}));
  }
  async sendText(text,{id,desktop=false,shell=false,taskId=null,settings={}}){
    await this.connect(desktop,settings);
    if(this.textPending)throw new Error('上一条文字仍在提交中');
    return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(this.textPending?.id===id){this.textPending=null;reject(new Error('文字回执超时，请查看对话记录；重试会使用相同编号去重。'));}},20000);this.textPending={id,resolve:v=>{clearTimeout(timer);resolve(v);},reject:e=>{clearTimeout(timer);reject(e);}};this.socket.send(JSON.stringify({type:'text',id,text,desktop,shell,taskId,output:this.playbackEnabled?'audio':'text'}));});
  }
  pause({finished=false}={}){
    if(this.stopped)return;if(!this.ready){this.stop();return;}if(this.paused){if(finished)this.onEvent({type:'input_state',capturing:false,draining:false});return;}
    this.paused=true;this.input?.disconnect();this.stream?.getTracks().forEach(t=>t.stop());this.stream=null;
    if(!finished)this.socket.send(JSON.stringify({type:'pause_input'}));this.onEvent({type:'input_paused'});if(finished)this.onEvent({type:'input_state',capturing:false,draining:false});
  }
  async resume(desktop=this.desktopAllowed){
    if(this.stopped||!this.ready)return;if(!this.paused||this.resuming)return;
    if(this.deviceSettings?.confirmTasks===true&&!this.revisionInput)this.beginComposer();this.resuming=true;const generation=this.generation;let stream;
    try{
      const devices=await selectedDevices(this.deviceSettings);
      if(generation!==this.generation||this.stopped)return;
      stream=await (this.acquireInput?this.acquireInput():navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:devices.input},echoCancellation:true,noiseSuppression:true},video:false}));
      if(generation!==this.generation||this.stopped){stream.getTracks().forEach(t=>t.stop());return;}
      this.stream=stream;await this.ensureOutput(this.deviceSettings,devices.output);if(generation!==this.generation||this.stopped)return;
      const current=()=>generation===this.generation&&!this.stopped;this.processor?.disconnect();this.attachInput(stream,current,this.socket);
      if(this.inputDiagnostics)this.socket.send(JSON.stringify({type:'audio_input',settings:this.inputDiagnostics}));
      this.desktopAllowed=desktop===true;this.socket.send(JSON.stringify({type:'resume_input',desktop,shell:this.shellAllowed===true}));this.paused=false;this.onEvent({type:'input_resumed'});
    }catch(e){stream?.getTracks().forEach(t=>t.stop());if(generation===this.generation)this.onEvent({type:'input_error',message:'重新开启麦克风失败：'+e.message});}
    finally{if(generation===this.generation)this.resuming=false;}
  }
  setInputMode(mode){if(!['task','draft'].includes(mode))throw Error('未知输入模式');if(this.inputMode!==mode){this.stop();this.inputMode=mode;}}
  setSession(id,generation){if(this.sessionId!==id||this.sessionGeneration!==generation)this.stop(false);this.sessionId=id;this.sessionGeneration=generation;}
  setContext(taskId){this.taskId=taskId;if(this.ready)this.socket.send(JSON.stringify({type:'context',taskId}));}
  setPermissions(desktop,shell=false){this.desktopAllowed=desktop===true;this.shellAllowed=shell===true;if(this.ready)this.socket.send(JSON.stringify({type:'permissions',desktop:this.desktopAllowed,shell:this.shellAllowed}));}
  requestCorrection(sourceId){if(!this.ready)throw new Error('请先开始语音，或在输入框中直接更正任务。');this.socket.send(JSON.stringify({type:'request_correction',source_id:sourceId}));}
  async bindSpeaker(audio){
    if(!this.ready||!audio)throw Error('唤醒语音不足，请重新说出完整唤醒词');
    const generation=this.generation;await globalThis.window?.desktopHost?.ensureSpeaker?.();if(!this.ready||generation!==this.generation)throw Error('说话人绑定会话已改变');
    const requestId=crypto.randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{if(this.speakerPending?.requestId===requestId)this.speakerPending=null;reject(Error('说话人绑定超时'));},18000);this.speakerPending={requestId,resolve:()=>{clearTimeout(timer);resolve();},reject:e=>{clearTimeout(timer);reject(e);}};this.socket.send(JSON.stringify({type:'speaker_enroll',requestId,audio}));});
  }
  verifyKeyword(action,audio){if(this.ready&&audio)this.socket.send(JSON.stringify({type:'speaker_keyword',action,audio}));}
  beginComposer(){this.revisionInput=false;if(this.ready)this.socket.send(JSON.stringify({type:'composer_begin'}));}
  selectCandidate(proposalId,optionId){if(!this.ready)throw Error('连接已关闭');this.socket.send(JSON.stringify({type:'composer_select',proposalId,optionId}));}
  confirmComposer(){if(this.ready)this.socket.send(JSON.stringify({type:'composer_confirm'}));}
  cancelComposer(){this.pause();if(this.ready)this.socket.send(JSON.stringify({type:'composer_cancel'}));}
  beginRevision(taskId){this.revisionInput=true;if(!this.ready)throw Error('请先连接语音');this.socket.send(JSON.stringify({type:'begin_revision',taskId}));}
  selectRevision(taskId){if(!this.ready)throw Error('连接已关闭');this.socket.send(JSON.stringify({type:'select_revision',taskId}));}
  cancelRevision(){this.revisionInput=false;this.pause();if(this.ready)this.socket.send(JSON.stringify({type:'cancel_revision'}));}
  replyClarification(id,text,cancel=false){if(!this.ready)throw new Error('语音会话已结束，请重新说明。');this.socket.send(JSON.stringify({type:'clarification_reply',id,text,cancel}));}
  fail(message){this.lastError=String(message||'语音连接失败').replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');this.stop(false);this.onEvent({type:'error',message:this.lastError});}
  async receiveAudio(frame){
    const generation=this.generation,epoch=this.audioEpoch;
    try{await this.ensureOutput();if(generation!==this.generation||this.stopped)return;if(epoch!==this.audioEpoch||this.cancelledResponses.has(frame.responseId))this.player.cancel(frame.responseId,'cancelled_before_context_ready');this.player.muted=this.preference==='never';this.player.receive(frame);if(this.finishedResponses.has(frame.responseId))this.player.finish(frame.responseId);}catch(e){this.onEvent({type:'playback',stage:'error',reason:e.message});}
  }
  play(data,rate){this.player?.receive({audio:data,rate,responseId:'legacy'});}
  silence(notify=true){this.audioEpoch++;this.player?.cancel(null,'user_stop');this.nextAudio=0;if(notify&&this.socket?.readyState===WebSocket.OPEN)this.socket.send(JSON.stringify({type:'interrupt'}));}
  stop(emit=true){
    this.speakerPending?.reject(new Error('说话人会话结束'));this.speakerPending=null;for(const waiter of this.waiters.splice(0))waiter.reject(new Error('Quick Agent 连接已关闭'));this.textPending?.reject(new Error('连接中断，文字提交状态请查看对话记录。'));this.textPending=null;
    clearTimeout(this.startTimer);const wasActive=!this.stopped;this.generation++;this.stopped=true;this.paused=false;this.resuming=false;this.ready=false;this.silence(false);
    this.processor?.disconnect();this.input?.disconnect();this.processor=null;this.input=null;
    this.stream?.getTracks().forEach(t=>t.stop());this.stream=null;
    if(this.socket){this.socket.onclose=null;this.socket.onerror=null;this.socket.onmessage=null;this.socket.close();this.socket=null;}
    this.player?.dispose();this.player=null;this.context?.close().catch(()=>{});this.context=null;if(emit&&wasActive)this.onEvent({type:'stopped'});
  }
}
