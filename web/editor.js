import {bindEditorSurface} from './editor-surface.js';
import {t, errorText} from './i18n.js';
import './renderer-health.js';
import {attachPCM,pcmBase64} from './pcm-capture.js';
import {AudioPlayer} from './audio-player.js';
import {resolveDevice} from './audio-devices.js';
import {editorNotice} from './editor-notices.js';

const $=id=>document.getElementById(id),host=window.editorHost;
let documentState,session,settings,socket,stream,context,capture,epoch=0,capturing=false,connecting=false,ready=false;
let inputSessionId,sequence=0,buffer=[],bufferSamples=0,dirty=new Map(),target={available:false},channelReady=false;
const rows=new Map(),timings=[],manualTimers=new Map(),manualPending=new Map();
let processingTimer;
let followTail=true,lastScrollTop=0;
$('scroll').addEventListener('scroll',()=>{const s=$('scroll');if(s.scrollTop<lastScrollTop-1)followTail=false;else if(s.scrollHeight-s.scrollTop-s.clientHeight<55)followTail=true;lastScrollTop=s.scrollTop;});
$('scroll').addEventListener('wheel',event=>{if(event.deltaY<0)followTail=false;},{passive:true});
function scrollTail(scroll){const position=scroll.scrollTop;requestAnimationFrame(()=>{if((followTail||scroll.scrollTop>=position-1)&&document.activeElement?.getAttribute('contenteditable')!=='plaintext-only'){followTail=true;scroll.scrollTop=scroll.scrollHeight;}});}
let sharedCapturing=false,sharedGeneration,sharedEnd=0,sharedInitializing=false,sharedFrames=[];
let playback,playbackContext,muted=false,dispatchState,playbackGeneration=0,playbackQueue=Promise.resolve();
function enqueuePlayback(action){const generation=playbackGeneration;playbackQueue=playbackQueue.catch(()=>{}).then(()=>{if(generation===playbackGeneration)return action(generation);});}
let visible=!host,connectPromise,expanded=false,activation;
let speechVisible=false,questionVisible=false,feedbackTimer,questionAnimation,stopping=false;
const reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const setExpanded=value=>{
  if(expanded===Boolean(value)&&document.documentElement.dataset.layout===(value?'expanded':'compact'))return;
  expanded=Boolean(value);document.documentElement.dataset.layout=expanded?'expanded':'compact';
  void host?.setLayout?.(expanded?'expanded':'compact');
};
setExpanded(expanded);
function presentation(){
  const setup=!$('speaker-onboarding').hidden;
  const stage=setup?'setup':speechVisible?(questionVisible?'question':'manuscript'):'signal';
  const previous=document.documentElement.dataset.stage;
  document.documentElement.dataset.stage=stage;
  if(previous!==stage)measure('surface.'+stage);
  setExpanded(setup||speechVisible);
  if(previous!==stage&&!reducedMotion()&&speechVisible&&!setup&&previous==='signal'){
    $('scroll').animate([{opacity:0,transform:'translateY(18px) scale(.97)',filter:'blur(5px)'},{opacity:1,transform:'none',filter:'blur(0)'}],{duration:360,easing:'cubic-bezier(.16,1,.3,1)'});
  }
}
function revealSpeech(){if(!speechVisible){speechVisible=true;presentation();renderActivity();}}
function questionCard(text){
  const el=$('question'),wasVisible=questionVisible;
  questionVisible=Boolean(text)&&speechVisible;if(text)$('question-text').textContent=text;
  if(wasVisible===questionVisible){presentation();return;}
  questionAnimation?.cancel();
  if(questionVisible){
    el.hidden=false;
    if(!reducedMotion())questionAnimation=el.animate([{opacity:0,transform:'translateY(12px) scale(.97)',filter:'blur(4px)'},{opacity:1,transform:'none',filter:'blur(0)'}],{duration:320,easing:'cubic-bezier(.16,1,.3,1)'});
  }else if(!reducedMotion()&&!el.hidden){
    questionAnimation=el.animate([{opacity:1,transform:'none'},{opacity:0,transform:'translateY(8px) scale(.98)'}],{duration:160,easing:'ease-in',fill:'forwards'});
    const animation=questionAnimation;animation.finished.then(()=>{if(!questionVisible&&questionAnimation===animation){el.hidden=true;animation.cancel();}}).catch(()=>{});
  }else el.hidden=true;
  presentation();
}
const note=(text,code)=>{$('notice').textContent=errorText(editorNotice(text,code,capturing));};
const measure=(stage,extra={})=>{
  timings.push({...extra,stage,at:performance.now()});if(timings.length>512)timings.shift();
  if(socket?.readyState===WebSocket.OPEN&&channelReady)socket.send(JSON.stringify({type:'telemetry',stage,data:extra}));
};
// Useful for local diagnostics; contains timing metadata only, never PCM or manuscript.
window.editorMetrics=()=>timings.map(x=>({...x}));
window.addEventListener('error',event=>{
  const error=event.error;measure('renderer.error',{code:error?.name||'Error',message:String(error?.message||event.message||'').slice(0,500)});
  note(t('录入界面出现错误，文稿已保留；可点 × 关闭后重新唤醒。'));
});
window.addEventListener('unhandledrejection',event=>{
  measure('renderer.rejection',{code:event.reason?.name||'Error',message:String(event.reason?.message||t('未处理的异步错误')).slice(0,500)});
  note(t('有一步处理没有完成，文稿已保留；可关闭后重新唤醒。'));
});
function send(event){if(socket?.readyState!==WebSocket.OPEN)throw Error(t('文稿连接已断开，请重新打开'));socket.send(JSON.stringify(event));}
const lab=!host&&(location.pathname==='/lab'||new URLSearchParams(location.search).get('lab')==='1');
let labFinishing=false;
async function labTrace(){
  const response=await fetch('/api/workbench-traces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start'})});
  if(!response.ok)throw Error(t('无法创建录入记录'));
  const {id}=await response.json();
  if(parent!==window)parent.postMessage({type:'lab-trace',id},location.origin);
  return id;
}
function canStart(){return channelReady&&!connecting&&!capturing&&!labFinishing;}
function buttons(){
  document.documentElement.dataset.capture=connecting?'connecting':capturing?'listening':'idle';
  if(lab){
    $('lab-start').disabled=!canStart()||documentState?.status==='awaiting_clarification';
    $('lab-finish').disabled=!capturing||labFinishing;
    $('lab-state').textContent=labFinishing?t('正在复核文稿'):capturing?t('正在录音'):connecting?t('正在打开麦克风'):!channelReady?t('录入连接不可用'):documentState?.status==='awaiting_clarification'?t('等待澄清'):t('麦克风已关闭');
  }
  $('waveform').setAttribute('aria-label',capturing?t('正在聆听，说结束词完成录入'):t('等待唤醒词'));
}
function updateHint(){
  if(settings?.stopPhrase)document.querySelector('.voice-floor').title=t('录入时说“')+settings.stopPhrase+t('”结束，双击关闭，右键更多');
}
document.addEventListener('wilco-language',()=>{
  updateHint();
  buttons();
  for(const row of rows.values())row.setAttribute('aria-label',t('正文段落'));
  if(documentState)renderStatus(documentState);
});
function peek(text=documentState?.preview||documentState?.pendingSegments?.filter(p=>p.previewable).at(-1)?.text||documentState?.blocks?.filter(b=>b.text.trim()).at(-1)?.text){
  $('peek').textContent=text||t('随时说，也可以随时改。');
  $('peek').classList.toggle('provisional',Boolean(documentState?.preview||documentState?.pendingCount));
}
function renderPreview(text,stableLength=0){
  const preview=$('preview');preview.replaceChildren();if(!text)return;
  const stable=document.createElement('span');stable.className='stable-transcript';stable.textContent=text.slice(0,stableLength);
  const tail=document.createElement('span');tail.className='unsettled-tail';tail.textContent=text.slice(stableLength);preview.append(stable,tail);
}
function saveManual(id,row){
  clearTimeout(manualTimers.get(id));
  const edit=dirty.get(id);if(!edit||manualPending.has(id))return;
  try{manualPending.set(id,{...edit});send({type:'edit',id,...edit,keepLocked:document.activeElement===row});}
  catch(error){manualPending.delete(id);note(error.message);}
}
function render(doc){
  if(documentState?.id===doc.id&&doc.version<documentState.version)return;
  if(documentState?.id!==doc.id){
    for(const timer of manualTimers.values())clearTimeout(timer);
    manualTimers.clear();manualPending.clear();dirty.clear();
    rows.clear();$('manuscript').replaceChildren();
  }
  const previousStatus=documentState?.status;documentState=doc;
  $('processing-state').textContent=doc.finishingRound||doc.status==='draining'?t('录音已停止，正在整理文稿…'):t('正在整理…');
  const busy=doc.processing||doc.finishingRound||doc.status==='draining';
  if(busy){if(!processingTimer&&$('processing-state').hidden)processingTimer=setTimeout(()=>{processingTimer=null;if(visible)$('processing-state').hidden=false;},1200);}
  else{clearTimeout(processingTimer);processingTimer=null;$('processing-state').hidden=true;}
  const scroll=$('scroll'),follow=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<55;
  const seen=new Set();
  for(const block of doc.blocks){
    seen.add(block.id);let row=rows.get(block.id);
    if(!row){
      row=document.createElement('p');row.className='block';row.dataset.id=block.id;
      row.setAttribute('contenteditable','plaintext-only');row.setAttribute('role','textbox');row.setAttribute('aria-label',t('正文段落'));
      row.addEventListener('focus',()=>{send({type:'lock',id:block.id});});
      row.addEventListener('input',()=>{dirty.set(block.id,{version:Number(row.dataset.version),text:row.textContent});row.dataset.dirty='true';clearTimeout(manualTimers.get(block.id));manualTimers.set(block.id,setTimeout(()=>saveManual(block.id,row),220));buttons();});
      row.addEventListener('blur',()=>{saveManual(block.id,row);try{send({type:'lock',id:block.id,locked:false});}catch{}});
      row.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();row.blur();}});
      rows.set(block.id,row);$('manuscript').append(row);
    }
    if(!doc.processing)row.classList.remove('editing');
    const edit=dirty.get(block.id);
    const pending=manualPending.get(block.id);
    if(pending&&block.origin==='keyboard'&&block.text===pending.text&&block.version>pending.version){
      manualPending.delete(block.id);
      if(edit?.text===block.text){dirty.delete(block.id);delete row.dataset.dirty;}
      else if(edit){edit.version=block.version;row.dataset.version=block.version;manualTimers.set(block.id,setTimeout(()=>saveManual(block.id,row),220));}
    }
    if(!dirty.has(block.id)&&row.dataset.version!==String(block.version)){
      if(row.textContent!==block.text){
        const before=row.textContent,after=block.text;
        if(document.activeElement===row){note(t('正在编辑的段落收到新版本，请先结束键盘编辑'));continue;}
        let prefix=0,suffix=0;
        while(prefix<before.length&&prefix<after.length&&before[prefix]===after[prefix])prefix++;
        // Keep surrogate pairs intact at the animation boundary.
        if(prefix&&/[\uD800-\uDBFF]/u.test(after[prefix-1]))prefix--;
        while(suffix<before.length-prefix&&suffix<after.length-prefix&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
        if(suffix&&/[\uDC00-\uDFFF]/u.test(after[after.length-suffix]))suffix--;
        const span=document.createElement('span');span.className='patch-arrival';span.textContent=after.slice(prefix,after.length-suffix);
        row.replaceChildren(document.createTextNode(after.slice(0,prefix)),span,document.createTextNode(suffix?after.slice(-suffix):''));
        span.addEventListener('animationend',()=>{if(span.isConnected)span.replaceWith(document.createTextNode(span.textContent));},{once:true});
      }
      row.dataset.version=block.version;row.classList.remove('editing','arrived');
      measure('patchPainted',{version:doc.version});
    }
    row.hidden=!block.text.trim()&&!dirty.has(block.id)&&document.activeElement!==row;
  }
  for(const [id,row]of rows)if(!seen.has(id)&&!dirty.has(id)){row.remove();rows.delete(id);}
  $('empty').hidden=doc.blocks.some(b=>b.text.trim())||Boolean(doc.preview||doc.pendingCount||doc.thought);
  renderPreview(doc.preview||'',doc.previewStable||0);
  $('incoming').textContent=[doc.answerPreview,doc.thought?.text,...(doc.pendingSegments||[]).filter(p=>p.previewable).map(p=>p.text)].filter(Boolean).join('\n\n');
  if(capturing&&(doc.preview||doc.pendingCount))revealSpeech();
  renderStatus(doc);
  if(!doc.incomplete&&!doc.pendingCount)note('');
  renderActivity();presentation();peek();buttons();if(follow&&expanded)scrollTail(scroll);
}
function renderStatus(doc){
  const labels={idle:t('文稿已就绪'),capturing:capturing?t('正在聆听'):t('等待麦克风'),draining:t('正在完成尾段…'),finalized:t('文稿已整理，可继续修改或使用'),interrupted:t('文稿已保留，请检查未完成内容')};
  $('status').textContent=doc.processing?t('正在整理，仍可继续说话'):labels[doc.status]||t('文稿已保存');
}
function renderActivity(){
  const doc=documentState;
  const pendingTasks=(dispatchState?.items||[]).filter(i=>i.pending&&i.status==='waiting');
  const latest=(doc?.feedback||[]).filter(f=>f.kind!=='question'&&Date.now()-f.at<20000).at(-1);
  const text=doc?.question?.text||pendingTasks.map(i=>i.pending.question).join('\n')||latest?.text||'';
  questionCard(text);clearTimeout(feedbackTimer);
  if(latest&&!doc?.question&&!pendingTasks.length)feedbackTimer=setTimeout(renderActivity,Math.max(20,20010-(Date.now()-latest.at)));
}
async function play(msg,generation=playbackGeneration){
  try{if(!playbackContext){playbackContext=new AudioContext();playback=new AudioPlayer(playbackContext,e=>measure('playback',{...e,state:e.stage}));const devices=await navigator.mediaDevices.enumerateDevices(),sink=resolveDevice(devices,'audiooutput',settings?.speakerId,settings?.speakerLabel);if(sink!=='default'){if(!playbackContext.setSinkId)throw Error(t('当前环境不支持所选扬声器'));await playbackContext.setSinkId(sink);}}await playbackContext.resume();if(generation===playbackGeneration&&visible&&!muted)playback.receive(msg);else measure('playback',{state:'discard',responseId:msg.responseId,reason:visible?'muted':'window_hidden'});}catch(e){measure('playback',{state:'error',responseId:msg.responseId,reason:e.name,contextState:playbackContext?.state});note(t('播报不可用，文字已保留：')+e.message);}
}
function connect(){
  if(channelReady)return Promise.resolve();
  if(connectPromise)return connectPromise;
  const pending=openChannel().finally(()=>{if(connectPromise===pending)connectPromise=null;});connectPromise=pending;return pending;
}
async function openChannel(){
  const opening=showGeneration;
  const response=await fetch('/api/editor');if(!response.ok)throw Error(t('无法加载文稿，请从Wilco打开'));
  const data=await response.json();if(!visible||opening!==showGeneration)return;
  session=data.session;settings=data.settings;updateHint();$('speaker-onboarding').hidden=settings.speakerIsolation!==true;render(data.document);
  if(!visible||opening!==showGeneration)return;
  const trace=lab?null:host?.trace?await host.trace():(await (await fetch('/api/workbench-traces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'start'})})).json()).id;
  if(!visible||opening!==showGeneration)return;
  const channel=new WebSocket(location.origin.replace('http','ws')+'/api/editor/voice?session='+encodeURIComponent(session.activeId)+'&generation='+session.generation+'&traceId='+encodeURIComponent(trace||''));socket=channel;
  channel.onmessage=async e=>{
    if(socket!==channel||!visible)return;
    try{
      const msg=JSON.parse(e.data);
      if(msg.type==='editor_state')render(msg.document);
      else if(msg.type==='editor_answer_ready'){if(visible&&!capturing&&!connecting){revealSpeech();await start({fresh:false});}}
      else if(msg.type==='editor_activity'){if(msg.speaking)revealSpeech();}
      else if(msg.type==='editor_ready'){
        inputSessionId=msg.inputSessionId;ready=true;
        $('capability').textContent=t('当前服务分句转写；临时转写能力未核实');
        for(const pcm of buffer)send({type:'audio',inputSessionId,seq:sequence++,audio:pcmBase64(pcm)});
        buffer=[];bufferSamples=0;
      }else if(msg.type==='editor_capabilities'){$('capability').textContent=t('流式临时转写已收到');}
      else if(msg.type==='editor_preview'){
        const scroll=$('scroll'),follow=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<55;
        if(msg.text){revealSpeech();$('empty').hidden=true;}renderPreview(msg.text,msg.stableLength||0);peek(msg.text);$('peek').classList.add('provisional');measure('partialPainted');
        if(follow)scrollTail(scroll);
      }else if(msg.type==='editor_processing'){
        for(const id of msg.targets||[])rows.get(id)?.classList.add('editing');
      }else if(msg.type==='editor_dispatch'){dispatchState=msg.state;renderActivity();}
      else if(msg.type==='editor_feedback'){renderActivity();}
      else if(msg.type==='editor_audio'){if(!muted)enqueuePlayback(generation=>play(msg,generation));}
      else if(msg.type==='editor_audio_end'){enqueuePlayback(()=>playback?.finish(msg.responseId));}
      else if(msg.type==='editor_audio_cancel'){playbackGeneration++;playback?.cancel(msg.responseId);}
      else if(msg.type==='editor_notice'){note(msg.message,msg.code);if(msg.code==='rejected'){manualPending.clear();if(capturing&&!inputSessionId)stopCapture();}}
      else if(msg.type==='editor_hide'){close();}
      else if(msg.type==='editor_workspace'){void host?.workspace?.();}
      else if(msg.type==='editor_delivery'){
        if(msg.action==='复制文稿'){if(host?.copy)await host.copy(msg.version);else await navigator.clipboard.writeText(msg.text);note(t('文稿已复制'));}
        else if(msg.action==='写入目标'&&host?.insert){const result=await host.insert(msg.version);note(result.message);}
        else if(msg.action==='放入聊天'&&host?.use)await host.use(msg.version);
        else note(t('此操作需要桌面版'));
      }
      else if(msg.type==='editor_error'){labFinishing=false;stopCapture();note(msg.message,'speech_unavailable');$('status').textContent=t('语音暂不可用，文稿已保留');}
      else if(msg.type==='editor_capture'&&!msg.capturing){
        if(lab)labFinishing=Boolean(msg.draining);
        stopCapture();if(msg.draining)$('status').textContent=t('录音已停止，正在整理文稿…');else measure('finalReady',{elapsedMs:msg.elapsedMs});
      }
    }catch(error){note(error.message);}
  };
  await new Promise((resolve,reject)=>{channel.onopen=resolve;channel.onerror=()=>reject(Error(t('文稿连接失败')));channel.onclose=()=>reject(Error(t('文稿连接已结束')));});
  if(!visible||opening!==showGeneration){channel.close();return;}
  channelReady=true;buttons();
  channel.onclose=()=>{if(socket!==channel)return;channelReady=false;labFinishing=false;stopCapture();if(visible)note(t('文稿连接已结束。重新打开可恢复已保存内容。'));buttons();};
  if(host){updateTarget(await host.target());}

}
async function start(options={}){
  if(capturing||connecting||!channelReady)return;
  if(settings.speakerIsolation===true){$('speaker-onboarding').hidden=false;note(t('请选择普通语音输入，或在设置中保留声纹锁定并使用旧入口。'));return;}
  connecting=true;host?.captureState?.('connecting');note('');measure('captureRequested');$('status').textContent='正在准备麦克风…';buttons();
  const current=++epoch;
  try{
    if(options.shared&&host?.beginShared){
      ready=false;buffer=[];bufferSamples=0;sequence=0;inputSessionId=null;
      sharedCapturing=true;sharedInitializing=true;sharedFrames=[];
      const initial=await host.beginShared();
      if(current!==epoch){void host.endShared();return;}
      sharedGeneration=initial.generation;sharedEnd=initial.cutoff;
      sharedInitializing=false;
      for(const frame of [...initial.frames,...sharedFrames].sort((a,b)=>a.start-b.start))sharedFrame(frame);
      await host.ensureSpeech();if(current!==epoch)return;
      send({type:'start',fresh:options.fresh!==false,wakePreroll:initial.wakePreroll===true,traceId:await host?.trace?.()});
      if(current!==epoch)return;sharedFrames=[];capturing=true;connecting=false;host.captureState('connected');buttons();return;
    }
    await host?.ensureSpeech?.();if(current!==epoch)return;
    const devices=await navigator.mediaDevices.enumerateDevices();
    const device=resolveDevice(devices,'audioinput',settings.microphoneId,settings.microphoneLabel);
    const acquired=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:device},echoCancellation:true,noiseSuppression:true},video:false});
    if(current!==epoch){acquired.getTracks().forEach(t=>t.stop());return;}
    stream=acquired;const captureContext=new AudioContext();context=captureContext;await captureContext.resume();
    if(current!==epoch){acquired.getTracks().forEach(t=>t.stop());void captureContext.close().catch(()=>{});return;}
    ready=false;buffer=[];bufferSamples=0;sequence=0;inputSessionId=null;
    const traceId=lab&&options.fresh!==false?await labTrace():await host?.trace?.();
    if(current!==epoch)return;
    send({type:'start',fresh:options.fresh!==false,traceId});
    const attached=await attachPCM({context:captureContext,stream:acquired,current:()=>current===epoch,
      onError:error=>{if(current!==epoch)return;note(error.message);stopCapture();try{send({type:'cancel'});}catch{}},
      onLevel:level,
      onFrame:pcm=>{
        try{
          if(!stream)return;
          if(!timings.some(x=>x.stage==='firstCapturedSample'&&x.epoch===current))measure('firstCapturedSample',{epoch:current});
          if(socket.bufferedAmount>256000)throw Error(t('网络发送积压，采音已暂停，避免静默丢音'));
          if(ready)send({type:'audio',inputSessionId,seq:sequence++,audio:pcmBase64(pcm)});
          else{bufferSamples+=pcm.length;if(bufferSamples>240000)throw Error(t('转写连接尚未就绪，未提交音频已超过十五秒；请重试'));buffer.push(pcm.slice());}
        }catch(error){note(error.message);stopCapture();try{send({type:'cancel'});}catch{}}
      }});
    if(current!==epoch){attached.disconnect();return;}
    capture=attached;
    capturing=true;connecting=false;host?.captureState?.('connected');$('orb').classList.add('listening');$('status').textContent=t('正在聆听');
    if(capture.fallback)$('capability').textContent=t('兼容采音：')+capture.fallback;
    measure('captureAttached',{backend:capture.backend,contextState:context.state});buttons();
    stream.getAudioTracks()[0].onended=()=>{if(capturing&&current===epoch){note(t('麦克风已断开，采音停止'));stopCapture();try{send({type:'cancel'});}catch{}}};
  }catch(error){if(current!==epoch)return;stopCapture();note(error.message);try{send({type:'cancel'});}catch{}}
}
function stopCapture(){
  epoch++;if(sharedCapturing)void host?.endShared?.().catch(()=>{});sharedCapturing=false;sharedFrames=[];
  void host?.captureState?.('idle')?.catch(()=>{});capturing=false;connecting=false;ready=false;buffer=[];bufferSamples=0;
  const oldCapture=capture;capture=null;try{oldCapture?.disconnect();}catch(error){measure('cleanupError',{component:'worklet'});}
  const tracks=stream?.getTracks()||[];stream=null;for(const t of tracks){try{t.onended=null;t.stop();}catch{}}
  const oldContext=context;context=null;void oldContext?.close().catch(()=>{});$('orb').classList.remove('listening');level(0);buttons();
}
let voicedFrames=0;
function level(rms){
  voicedFrames=(capturing||connecting)&&rms>.012?voicedFrames+1:0;if(voicedFrames>=3)revealSpeech();
  updateWave(rms,!capturing&&!connecting&&rms===0);
}
function sharedFrame(frame){
  if(!sharedCapturing)return;
  if(sharedInitializing){sharedFrames.push(frame);return;}
  if(frame.generation!==sharedGeneration||frame.end<=sharedEnd)return;
  try{
    if(frame.start>sharedEnd)throw Error(t('唤醒音频序列缺失，请重新开始'));
    const raw=atob(frame.audio),skip=Math.max(0,sharedEnd-frame.start)*2,pcm=new Int16Array((raw.length-skip)/2);
    for(let i=skip,j=0;i<raw.length;i+=2,j++)pcm[j]=(raw.charCodeAt(i)|(raw.charCodeAt(i+1)<<8));
    sharedEnd=frame.end;let energy=0;for(const sample of pcm)energy+=(sample/32768)**2;level(Math.sqrt(energy/Math.max(1,pcm.length)));
    if(socket.bufferedAmount>256000)throw Error(t('网络发送积压，采音已暂停'));
    if(ready)send({type:'audio',inputSessionId,seq:sequence++,audio:pcmBase64(pcm)});
    else{bufferSamples+=pcm.length;if(bufferSamples>240000)throw Error(t('转写未就绪，唤醒后的音频超过十五秒；请重试'));buffer.push(pcm);}
  }catch(e){note(e.message);stopCapture();try{send({type:'cancel'});}catch{}}
}
host?.onPCM?.(sharedFrame);
host?.onSharedError?.(message=>{if(sharedCapturing){note(message);stopCapture();try{send({type:'cancel'});}catch{}}});

$('plain-speech').onclick=async()=>{
  $('plain-speech').disabled=true;
  try{
    await connect();
    const response=await fetch('/api/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({speakerIsolation:false})});
    if(!response.ok)throw Error((await response.json()).error||t('无法更新录入方式'));
    channelReady=false;socket?.close();socket=null;connectPromise=null;
    if(visible){await connect();await start();}
  }catch(error){note(error.message);}
  finally{$('plain-speech').disabled=false;}
};
async function finish(){
  measure('finishRequested');const hadReady=ready,finishingEpoch=epoch;let incomplete=false;
  try{await capture?.flush?.();}catch(e){incomplete=true;note(e.message);}
  if(finishingEpoch!==epoch)return;
  if(lab)labFinishing=hadReady;
  stopCapture();try{send({type:hadReady?'finish':'cancel',incomplete});}catch(e){labFinishing=false;buttons();note(e.message);}

}
function updateTarget(value){target=value;buttons();}
async function animateStop(generation){
  if(stopping)return;
  stopping=true;
  stopCapture();
  playbackGeneration++;playback?.cancel();
  if(!reducedMotion()){
    const animation=document.querySelector('.voice-editor').animate(
      [{opacity:1,transform:'none'},{opacity:0,transform:'translateY(12px) scale(.97)'}],
      {duration:180,easing:'ease-in',fill:'forwards'});
    await animation.finished.catch(()=>{});
  }
  void host?.stopped?.(generation);
}
let showGeneration=0;
function hide(){
  clearTimeout(processingTimer);processingTimer=null;$('processing-state').hidden=true;
  clearTimeout(feedbackTimer);voicedFrames=0;speechVisible=false;questionVisible=false;stopping=false;questionAnimation?.cancel();$('question').hidden=true;
  playbackGeneration++;visible=false;showGeneration++;activation=null;connectPromise=null;channelReady=false;
  const oldSocket=socket;socket=null;try{oldSocket?.close();}finally{stopCapture();}
  try{playback?.dispose();}catch{}finally{playback=null;void playbackContext?.close().catch(()=>{});playbackContext=null;}
}
const close=()=>{void host?.close?.();if(!stopping)hide();};
async function show(options={}){
  if(activation)return options.toggleCapture||options.startCapture||options.finishCapture?activation.then(()=>show(options)):activation;
  const wasVisible=visible;visible=true;
  if(!wasVisible){
    document.querySelector('.voice-editor').getAnimations().forEach(animation=>animation.cancel());
    note('');stopping=false;speechVisible=false;questionVisible=false;
    questionAnimation?.cancel();$('question').hidden=true;presentation();
  }
  if(!wasVisible&&!reducedMotion())requestAnimationFrame(()=>requestAnimationFrame(()=>{
    if(visible&&!stopping)document.querySelector('.voice-floor').animate(
      [{opacity:0,transform:'translateY(18px) scale(.75)'},{opacity:1,transform:'none'}],
      {duration:420,easing:'cubic-bezier(.16,1,.3,1)'});
  }));
  const run=(async()=>{
    const generation=showGeneration;measure('shown');
    try{await connect();if(!visible||generation!==showGeneration)return;
      if(options.finishCapture&&capturing)await finish();
      if(options.startCapture&&!capturing&&!connecting&&canStart())await start(options);
      if(options.toggleCapture){if(capturing)await finish();else if(!connecting&&canStart())await start();}
    }catch(error){if(visible&&generation===showGeneration){note(error.message);$('status').textContent=t('暂时无法打开文稿');}}
  })().finally(()=>{if(activation===run)activation=null;});activation=run;return run;
}
host?.onHide?.(hide);host?.onShow?.(show);host?.onTarget?.(updateTarget);
host?.onStopping?.(animateStop);
host?.onResumeQuestion?.(()=>{
  stopping=false;
  document.querySelector('.voice-editor').getAnimations().forEach(animation=>animation.cancel());
  revealSpeech();
});
const updateWave=bindEditorSurface(document,close);
window.addEventListener('beforeunload',()=>stopCapture());
if(lab){
  document.documentElement.classList.add('lab-editor');
  $('lab-controls').hidden=false;
  $('lab-start').onclick=()=>void show({startCapture:true});
  $('lab-finish').onclick=()=>void finish();
}
if(!host)void show();
