import {WebSocket} from 'ws';
import {randomUUID} from 'node:crypto';
import {redact} from './settings.mjs';
import {TurnCoordinator} from './turn-coordinator.mjs';
import {TTSBroker} from './tts-broker.mjs';

// QAA 0.2.12 forwards the full progressive hypothesis in `delta`.
// Providers following the incremental delta contract can opt in explicitly.
export function partialTranscript(previous,event,mode='snapshot') {
  if(typeof event.transcript==='string')return event.transcript;
  return mode==='delta'?previous+(event.delta||''):event.delta||'';
}

export function stripBufferedWakePrefix(text,phrase){
  const source=String(text||'').trimStart();
  if(/^[a-z]+(?: [a-z]+){1,4}$/i.test(phrase)){
    const prefix=new RegExp('^'+phrase.split(' ').join('[\\s,.!]+')+'(?:[\\s,.!?，。！？]+|$)','i');
    return source.replace(prefix,'');
  }
  return phrase&&source.startsWith(phrase)?source.slice(phrase.length).replace(/^[\s，,。.!！?？]+/u,''):String(text||'');
}

// Transcription-only consumer. Upstream model replies and tool calls never reach the editor.
export function bridgeEditorSpeech(client, {editor, localSpeaker, settings,dispatcher,backgroundSpeech, isLive = () => true, onStop = () => {},onSettled = () => {},trace}) {
  const record=(lane,name,data)=>trace?.event(lane,name,data);
  const attachedAt=performance.now();
  let audioFrames=0,audioBytes=0,partials=0;
  let inputChunks=[],inputBytes=0;
  const flushInput=()=>{if(inputBytes){trace?.audio?.('input:'+sessionId,Buffer.concat(inputChunks),16000);inputChunks=[];inputBytes=0;}};
  const ttsStarted=new Set();
  let clarificationPlayback=null, clarificationTimer;
  const answerReady=()=>{
    clearTimeout(clarificationTimer);
    if(!clarificationPlayback||closed||!isLive()||editor.state.roundPhase!=='awaiting_clarification')return;
    clarificationPlayback=null;send({type:'editor_answer_ready',questionId:editor.state.question?.id});
  };
  record('capture','socket.open');
  let filter;
  let upstream, closed = false, ready = false, capturing = false, finishing = false;
  let timer, flushTimer, waitingFinal = false, lastAudioSeq = -1, finishGeneration = 0;
  let nextSegment = randomUUID(), sessionId, lastFinalAt = 0, suppressedResponse=false,wakePrefix='',wakePrefixSegment;
  const revisions = new Map(), completed = new Set();
  let segmentTimer,activeSpeech=false,serverSegments=false;const awaitingFinals=new Set();
  const clearSegment=()=>{clearTimeout(segmentTimer);segmentTimer=null;};
  const armSegment=()=>{clearSegment();if(settings().speechBackend!=='standalone'||serverSegments)return;segmentTimer=setTimeout(()=>{
    if(capturing&&activeSpeech&&ready){record('asr','segment.commit',{itemId:nextSegment,reason:'bounded_long_speech'});up({type:'input_audio_buffer.commit'});}
  },Math.max(1000,Math.min(10000,settings().editorSegmentMs||5000)));segmentTimer.unref?.();};
  const send = event => {
    if(event.type==='editor_audio'&&!ttsStarted.has(event.responseId)){
      ttsStarted.add(event.responseId);record('tts','audio.first',{requestId:event.responseId});
    }
    if(clarificationPlayback===event.responseId&&['editor_speech_status','editor_audio_cancel'].includes(event.type))setTimeout(answerReady,0);
    if(event.type==='editor_speech_status')record('tts','speech.skipped',{requestId:event.responseId,reason:event.reason});
    if(event.type==='editor_speech_identity')record('tts','speech.identity',{requestId:event.responseId,voice:event.voice,profile:event.profile,backend:event.backend});
    if(['editor_audio_start','editor_audio_end','editor_audio_cancel'].includes(event.type))record('tts',event.type.replace('editor_',''),{requestId:event.responseId});
    if (!closed && isLive() && client.readyState === 1) client.send(JSON.stringify(event));
  };
  const turns=new TurnCoordinator({editor,waitMs:settings().thoughtWaitMs||5500});
  const tts=new TTSBroker({settings,send,diagnostics:trace?.detailed?(step,body,pcm,rate)=>{const audioId=pcm?trace.audio(body.requestId||body.responseId,pcm,rate):undefined;trace.detail(body.responseId||'foreground',step,{...body,...(audioId?{audioId}:{})});}:undefined});
  const feedback=value=>{
    record('editor',value.kind==='question'?'turn.question':'feedback',{kind:value.kind,characters:value.text?.length||0});
    send({type:'editor_feedback',feedback:value});
    if(backgroundSpeech&&dispatcher?.state.items.some(item=>item.id===value.sourceId))return;
    if(capturing&&turns.speaking&&['question','answer','result'].includes(value.kind)){record('tts','speech.skipped',{requestId:value.id,reason:'user_speaking'});return;}
    if(editor.roundBased&&value.kind==='question'){clarificationPlayback=value.id;clearTimeout(clarificationTimer);clarificationTimer=setTimeout(answerReady,90000);clarificationTimer.unref?.();}
    void tts.speak(value);
  };
  const speechCancel=()=>tts.cancel();
  const dispatchState=()=>send({type:'editor_dispatch',state:dispatcher.view(editor.chatId)});
  editor.on('feedback',feedback);editor.on('speech_cancel',speechCancel);
  dispatcher?.on('state',dispatchState);
  if(dispatcher)dispatchState();
  const state = value => send({type:'editor_state', document:value});
  const preview = value => send({type:'editor_preview', ...value});
  const notice = value => {record('editor','notice',{code:value.code});send({type:'editor_notice', ...value});};
  const processing = value => send({type:'editor_processing', ...value});
  editor.on('state', state); editor.on('preview', preview); editor.on('notice', notice); editor.on('processing', processing);
  send({type:'editor_state', document:editor.view()});
  const up = event => { if (upstream?.readyState === 1) upstream.send(JSON.stringify(event)); };
  function closeUpstream() {
    filter?.close(); filter=null;
    flushInput();
    clearTimeout(timer); clearInterval(flushTimer);clearSegment();activeSpeech=false;
    if (upstream) { upstream.removeAllListeners(); upstream.on('error',()=>{}); upstream.close(); upstream = null; }
    ready = false;
  }
  function fail(message) {
    record('asr','connection.failed',{code:'speech_transport',frames:audioFrames,bytes:audioBytes});trace?.end('failed');
    const wasFinishing=finishing;
    finishGeneration++; capturing = false; finishing = false; closeUpstream();
    turns.stop();
    backgroundSpeech?.setPaused(false);
    if(editor.state.inputSessionId===sessionId){editor.interrupt();dispatcher?.protectInput(editor.chatId,false);}
    send({type:'editor_error', message:redact(message,settings())});
    send({type:'editor_capture', capturing:false});
    if(wasFinishing)onSettled();
  }
  async function finish(captureIncomplete = false, dismiss = true) {
    if (finishing) return;
    const generation = ++finishGeneration;
    finishing = true; capturing = false;editor.prepareFinish?.();
    clearSegment();
    record('capture','stop.request',{frames:audioFrames,bytes:audioBytes,count:partials});
    turns.stop();
    send({type:'editor_capture', capturing:false, draining:true});
    if (dismiss) onStop();
    if(dismiss&&!editor.roundBased){editor.feedback('录音已结束，正在整理并提交本轮任务。','notice');editor.publish();}
    if (filter) {
      await filter.finish();
      if (generation !== finishGeneration) return;
    }
    const started = performance.now(), cutoff = lastAudioSeq;
    let frames = 0;
    flushTimer = setInterval(() => {
      if (frames++ < 12) up({type:'input_audio_buffer.append', audio:Buffer.alloc(3200).toString('base64')});
    },100);
    // Only the known in-flight ASR turn is allowed across the sample cutoff.
    while ((waitingFinal||awaitingFinals.size||performance.now()-started<350) && performance.now() - started < 4200 && isLive() && generation === finishGeneration)
      await new Promise(resolve => setTimeout(resolve,20));
    if (generation !== finishGeneration) return;
    if (!isLive()) {finishing=false;closeUpstream();if(dismiss)onSettled();return;}
    const missing = waitingFinal || awaitingFinals.size>0 || captureIncomplete; closeUpstream();
    await editor.finish({timeoutMs:settings().editorTimeoutMs||180000, incomplete:missing});
    if (generation !== finishGeneration) return;
    const holdClarification=()=>{
      if(!editor.roundBased||editor.state.status!=='awaiting_clarification')return false;
      finishing=false;
      if(closed){editor.interrupt();dispatcher?.protectInput(editor.chatId,false);backgroundSpeech?.setPaused(false);trace?.end('interrupted');if(dismiss)onSettled();return true;}
      record('editor','round.clarification',{questionId:editor.state.question?.id,documentId:editor.state.id});
      send({type:'editor_capture',capturing:false,draining:false});return true;
    };
    if(holdClarification())return;
    if(dismiss&&editor.state.status==='finalized'){
      const candidates=editor.state.candidates.filter(c=>c.status==='proposed'&&(editor.roundBased||c.inputSessionId===sessionId));
      for(const candidate of candidates){
        if(generation!==finishGeneration||editor.state.inputSessionId!==sessionId)break;
        try{await editor.confirmDispatch(candidate.id);}catch(error){if(error.specialClarification)break;editor.feedback('任务提交失败，请重新唤醒并重述任务。原因为'+redact(error.message,settings()),'notice');editor.publish();}
      }
      if(holdClarification())return;
      if(!editor.state.candidates.some(c=>['accepted','failed'].includes(c.status))){editor.feedback('本轮文稿已保存。','notice');editor.publish();}
    }else if(dismiss){editor.feedback('录音已结束，部分内容还未整理完成，原始口述已保留。请重新唤醒并重述未完成的内容。','notice');editor.publish();}
    finishing = false;
    record('editor','drain.end',{durationMs:Math.round(performance.now()-started),pending:editor.view().pendingCount,status:editor.state.status});
    trace?.end(editor.state.status==='finalized'?'completed':'interrupted');
    dispatcher?.protectInput(editor.chatId,false);
    backgroundSpeech?.setPaused(false);
    send({type:'editor_capture', capturing:false, draining:false, cutoffSeq:cutoff,
      elapsedMs:Math.round(performance.now()-started), missingFinal:missing, lastFinalAt});
    if(dismiss)onSettled();
  }
  const finishRequested = () => void finish();
  editor.on('finish_requested', finishRequested);
  const hideRequested=()=>send({type:'editor_hide'});editor.on('hide_requested',hideRequested);
  const workspaceRequested=()=>send({type:'editor_workspace'});editor.on('workspace_requested',workspaceRequested);
  const deliveryRequested=async action=>{try{await finish(false,false);const doc=editor.view();if(doc.status!=='finalized'||doc.incomplete)throw Error('还有未完成内容，请说重试整理');send({type:'editor_delivery',action,version:doc.version,text:doc.text});}catch(error){send({type:'editor_notice',message:redact(error.message,settings())});}};
  editor.on('delivery_requested',deliveryRequested);
  function routeTaskReply(text){
    if(/^(?:停止播报|关闭播报|开启播报)[。！!\s]*$/u.test(text.trim())){tts.muted=!/^开启/u.test(text.trim());if(tts.muted)tts.cancel();editor.note(tts.muted?'播报已关闭':'播报已开启');return true;}
    const control=/^(暂停|继续|取消)(?:后台)?任务[。！!\s]*$/u.exec(text.trim());
    if(control&&dispatcher){const tasks=dispatcher.view(editor.chatId).tasks.filter(t=>!['review','cancelled','failed'].includes(t.status));if(tasks.length!==1){editor.note('请打开工作空间选择任务，当前任务目标不唯一');return true;}try{dispatcher.control({chatId:editor.chatId,taskId:tasks[0].id,action:{暂停:'pause',继续:'resume',取消:'cancel'}[control[1]]});}catch(e){editor.note(e.message);}return true;}
    const reply=/^(?:回答后台|告诉后台|回复任务)[：:，,\s]*(.+?)[。！!\s]*$/u.exec(text.trim());
    if(!reply||!dispatcher)return false;
    const waiting=dispatcher.view(editor.chatId).items.filter(i=>i.status==='waiting'&&i.pending&&i.executionId);
    if(waiting.length!==1){editor.feedback(waiting.length?'多个任务正在提问，请在任务卡片中选择回答。':'后台没有等待回答的问题。','notice');editor.publish();return true;}
    const item=waiting[0],pending=item.pending;
    const allowed=pending.kind==='approval'?/^(允许|同意|确认|是)$/u.test(reply[1]):undefined;
    try{dispatcher.engine.answer(item.executionId,pending.id,reply[1],allowed);}catch(error){editor.note(error.message,'task_answer_rejected');return true;}
    editor.feedback('后台已收到回答，文稿仍可继续录入。','notice',item.id);editor.publish();return true;
  }
  function start(fresh = false, wakePreroll = false) {
    if (capturing || finishing || upstream) throw Error('已有录入仍在运行');
    if (settings().speakerIsolation === true) throw Error('当前连续输入适配尚未支持声纹锁定；请保持旧语音入口或显式关闭锁定后使用');
    const url = new URL(settings().speechBackend==='standalone'?(settings().asrUrl||'ws://127.0.0.1:8777/v1/asr'):settings().speechUrl);
    if (!['ws:','wss:'].includes(url.protocol)) throw Error('语音地址必须是WS(S)');
    filter = localSpeaker?.open({
      output: pcm => {
        if (isLive() && (capturing || finishing)) up({type:'input_audio_buffer.append', audio:pcm.toString('base64')});
      },
      decision: info => record('capture','speaker.window',info),
      error: fail
    });
    const view = editor.begin({fresh,traceId:trace?.id}); sessionId = view.inputSessionId; lastAudioSeq = -1;
    wakePrefix=wakePreroll?settings().wakePhrase||'你好助手':'';wakePrefixSegment=undefined;
    record('capture','session.begin',{inputSessionId:sessionId,documentId:view.id,fresh});
    dispatcher?.protectInput(editor.chatId,true);
    backgroundSpeech?.setPaused(true);
    revisions.clear(); completed.clear();awaitingFinals.clear();serverSegments=false; waitingFinal = false; nextSegment = randomUUID();
    capturing = true;
    upstream = new WebSocket(url, {handshakeTimeout:10000, maxPayload:2*1024*1024,headers:trace?{'X-Talk-Trace-ID':trace.id}:{}});
    record('asr','connection.start');
    upstream.on('open', () => up({type:'session.update', session:{type:'realtime',
      instructions:'仅转写用户语音，不回复，不执行，不调用工具。', tools:[], tool_choice:'none',...(settings().speechBackend==='standalone'?{...(settings().speechLanguage==='en'?{language:'en'}:{}),max_segment_ms:Math.max(2000,Math.min(10000,settings().editorSegmentMs||5000))}:{}),
      output_modalities:['text'], audio:{input:{turn_detection:{type:'server_vad', create_response:false, interrupt_response:false}}}}}));
    timer = setTimeout(()=>fail('转写连接超时，文稿已保留'),15000);
    upstream.on('message', raw => {
      if (closed && !finishing || !isLive()) return;
      try {
        const e = JSON.parse(raw.toString());if(trace?.detailed)trace.detail(e.item_id||nextSegment,'asr.event',e);
        if (['session.updated','session.created'].includes(e.type) && !ready) {
          if (e.type !== 'session.updated') return;
          ready = true; clearTimeout(timer);
          serverSegments=Number(e.session?.max_segment_ms)>0;
          record('asr','connection.ready',{durationMs:Math.round(performance.now()-attachedAt)});
          turns.start();
          send({type:'editor_ready', inputSessionId:sessionId,
            capabilities:{partial:'unverified', final:true, provider:'existing-realtime'},
            message:'转写已连接；临时转写能力等待实际事件核实'});
          return;
        }
        if (e.type === 'error') throw Error(e.error?.message || e.message || '转写服务错误');
        if (e.type.startsWith('response.')) {
          if(!suppressedResponse&&!['response.done','response.cancelled'].includes(e.type)){
            suppressedResponse=true;up({type:'response.cancel'});
          }
          return;
        }
        if (e.type === 'input_audio_buffer.speech_started') {
          record('asr','speech.start',{itemId:e.item_id});
          turns.speech(true);
          if (!finishing || filter) { waitingFinal = true; nextSegment = e.item_id || randomUUID();awaitingFinals.add(nextSegment);activeSpeech=true;armSegment(); }
          send({type:'editor_activity', speaking:true,itemId:e.item_id}); return;
        }
        if (e.type === 'input_audio_buffer.speech_stopped') {record('asr','speech.stop',{itemId:e.item_id});clearSegment();activeSpeech=false;turns.speech(false);if(e.item_id)awaitingFinals.add(e.item_id);waitingFinal = true; send({type:'editor_activity',speaking:false,itemId:e.item_id}); return; }
        const partial = e.type === 'conversation.item.input_audio_transcription.delta';
        const final = e.type === 'conversation.item.input_audio_transcription.completed';
        if (!partial && !final || !capturing && !finishing) return;
        const id = e.item_id || nextSegment;
        if (final){awaitingFinals.delete(id);waitingFinal=awaitingFinals.size>0;}
        if(!final&&(completed.has(id)||id!==nextSegment)){record('asr','partial.obsolete',{itemId:id});return;}
        if (completed.has(id)&&final&&(revisions.get(id)?.rawText??revisions.get(id)?.text)===e.transcript)return;
        if(!final)completed.delete(id);
        const prior = revisions.get(id) || {revision:0,text:''};
        let text = final ? e.transcript : partialTranscript(prior.text,e,settings().speechPartialMode||'snapshot');
        if(final&&wakePrefix&&String(text||'').trim()&&(!wakePrefixSegment||wakePrefixSegment===id)){
          wakePrefixSegment=id;text=stripBufferedWakePrefix(text,wakePrefix);
        }
        const revision = prior.revision + 1; revisions.set(id,{revision,text,...(final?{rawText:e.transcript}:{})});
        if (final) {
          record('asr','transcript.final',{itemId:id,revision,characters:text?.length||0,count:partials});
          completed.add(id); waitingFinal = awaitingFinals.size>0; lastFinalAt = Date.now();
          // Guard unexpected output from providers which do not honor transcription-only.
          suppressedResponse=false;
          if(!routeTaskReply(text))editor.receive({inputSessionId:sessionId,id,revision,text,acousticContinuation:Number(e.overlap_samples)>0});else{editor.state.preview='';editor.publish();}
        } else {
          partials++;if(partials===1||partials%10===0)record('asr','transcript.partial',{itemId:id,characters:text.length,count:partials});
          editor.preview({inputSessionId:sessionId,id,revision,text});
          send({type:'editor_capabilities',partial:true});
        }
      } catch (error) { fail(error.message); }
    });
    upstream.on('error', error => fail(error.message));
    upstream.on('close', () => { if (!closed && !finishing) fail('转写服务断开；已接收文稿保留，采音停止'); });
  }
  client.on('message', async raw => {
    try {
      if (!isLive()) throw Error('聊天已切换');
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'start') {
        if(!capturing&&!finishing&&msg.traceId)trace?.bind?.(msg.traceId);
        start(msg.fresh === true,msg.wakePreroll===true);
      }
      else if (msg.type === 'audio') {
        if (!capturing || finishing || !ready || msg.inputSessionId !== sessionId) return;
        if (!Number.isInteger(msg.seq) || msg.seq <= lastAudioSeq || typeof msg.audio !== 'string' ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(msg.audio) || msg.audio.length > 20000) throw Error('音频帧无效');
        if (msg.seq !== lastAudioSeq + 1) throw Error('音频序列缺失，输入已暂停，请检查设备或连接');
        lastAudioSeq = msg.seq;
        if (filter) filter.push(Buffer.from(msg.audio,'base64'));
        else up({type:'input_audio_buffer.append', audio:msg.audio});
        if(!filter && trace?.detailed){const pcm=Buffer.from(msg.audio,'base64');inputChunks.push(pcm);inputBytes+=pcm.length;if(inputBytes>=32000)flushInput();}
        audioFrames++;audioBytes+=Buffer.byteLength(msg.audio,'base64');
        if(audioFrames===1)record('capture','audio.first',{bytes:audioBytes});
        else if(audioFrames%125===0)record('capture','audio.progress',{frames:audioFrames,bytes:audioBytes});
      } else if (msg.type === 'finish') await finish(msg.incomplete === true);
      else if (msg.type === 'lock') editor.lock(msg.id,msg.locked !== false);
      else if (msg.type === 'edit') editor.manual(msg);
      else if (msg.type === 'undo') editor.undo(msg.version);
      else if (msg.type === 'clear') editor.clear(msg.version);
      else if (msg.type === 'dispatch_confirm') await editor.confirmDispatch(msg.id);
      else if (msg.type === 'dispatch_cancel') editor.cancelDispatch(msg.id);
      else if (msg.type === 'task_control') {if(!dispatcher)throw Error('派发器不可用');dispatcher.control({...msg,chatId:editor.chatId});}
      else if (msg.type === 'task_answer') {if(!dispatcher||dispatcher.task(msg.taskId).chatId!==editor.chatId)throw Error('任务不属于当前聊天');const item=dispatcher.state.items.find(i=>i.id===msg.workItemId&&i.taskId===msg.taskId);if(!item?.executionId)throw Error('执行工作项不存在');dispatcher.engine.answer(item.executionId,msg.questionId,msg.value,msg.allowed);}
      else if (msg.type === 'mute') {if(msg.muted)tts.cancel();tts.muted=msg.muted===true;}
      else if (msg.type === 'telemetry') {
        const allowed=new Set(['shown','partialPainted','patchPainted','captureRequested','captureAttached','firstCapturedSample','finalReady','cleanupError','surface.signal','surface.manuscript','surface.question','playback']);
        if(allowed.has(msg.stage))record('ui',msg.stage,msg.data);
        if(msg.stage==='playback'&&msg.data?.responseId===clarificationPlayback&&['complete','error','discard'].includes(msg.data?.state))answerReady();
        if(trace?.detailed&&msg.stage==='playback')trace.detail(msg.data?.responseId||'foreground','playback',msg.data);
      }
      else if (msg.type === 'retry') {
        if(finishing)throw Error('正在完成尾段，请稍后重试');
        editor.retry({keepCapturing:capturing});
        if(!capturing)await editor.finish({timeoutMs:settings().editorTimeoutMs||180000});
      }
      else if (msg.type === 'cancel' || msg.type === 'discard') {
        finishGeneration++; capturing=false; finishing=false; closeUpstream();
        turns.stop();dispatcher?.protectInput(editor.chatId,false);
        if(msg.type === 'discard')editor.discardPending();else editor.interrupt();
        send({type:'editor_capture',capturing:false});
      }
      else if (msg.type === 'command') {
        if(finishing)throw Error('正在完成尾段，请稍后修改');
        if (typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 6000) throw Error('请输入有效修改要求');
        if(routeTaskReply(msg.text))return;
        const active = editor.state.status === 'capturing';
        if (!active) editor.begin();
        editor.receive({inputSessionId:editor.state.inputSessionId,id:randomUUID(),revision:1,text:msg.text});
        if (!active) await editor.finish({timeoutMs:settings().editorTimeoutMs||180000});
      }
    } catch (error) {
      if (filter && !capturing && !finishing) closeUpstream();
      record('capture','command.rejected',{code:'invalid_state_or_command'});send({type:'editor_notice',code:'rejected',message:redact(error.message,settings())}); }
  });
  client.on('close', () => {
    record('capture','socket.close',{frames:audioFrames,bytes:audioBytes,status:finishing?'draining':'closed'});
    if(!finishing)trace?.end('interrupted');
    closed=true;clearTimeout(clarificationTimer);clarificationPlayback=null;
    if (!finishing) { finishGeneration++; closeUpstream(); }
    turns.dispose();tts.close();
    if (!finishing && editor.state.inputSessionId===sessionId){editor.interrupt();dispatcher?.protectInput(editor.chatId,false);}
    if(!finishing)backgroundSpeech?.setPaused(false);
    editor.off('feedback',feedback);editor.off('speech_cancel',speechCancel);
    dispatcher?.off('state',dispatchState);
    editor.off('state',state); editor.off('preview',preview); editor.off('notice',notice);
    editor.off('processing',processing); editor.off('finish_requested',finishRequested);editor.off('hide_requested',hideRequested);editor.off('delivery_requested',deliveryRequested);
    editor.off('workspace_requested',workspaceRequested);
  });
  return {finish,get capturing(){return capturing||finishing;}, close:()=>{
    const wasFinishing=finishing;
    finishGeneration++;
    capturing=false;
    finishing=false;
    closeUpstream();
    turns.stop();
    if (editor.state.inputSessionId===sessionId) editor.interrupt();
    dispatcher?.protectInput(editor.chatId,false);
    if(wasFinishing)onSettled();
    client.close();
  }};
}
