import {WebSocket} from 'ws';

// This grammar is deliberately limited to a currently bound approval question.
// It is not a general dictation classifier and never writes the manuscript.
export function approvalAnswer(text){
  const value=String(text||'').normalize('NFKC').replace(/[\s，。！？,.!?、]/gu,'');
  if(['是','是的','同意','我同意','我确认同意','批准','允许','可以','确认','好的','好','yes','ok'].includes(value.toLowerCase()))return true;
  if(['否','不是','不','不可以','不同意','我不同意','我拒绝','不批准','拒绝','不允许','取消','no'].includes(value.toLowerCase()))return false;
  return null;
}

export function bridgeApprovalVoice(client,{engine,localSpeaker,executionId,questionId,chatId,settings,isLive=()=>true,onClose=()=>{},record=()=>{},createSocket=url=>new WebSocket(url,{handshakeTimeout:8000,maxPayload:1024*1024})}){
  let filter,upstream,closed=false,ready=false,seq=-1,answered=false,timer;
  const current=()=>{const t=engine.get(executionId);if(!isLive()||t.sessionId!==chatId||t.status!=='waiting'||t.pending?.id!==questionId||t.pending.kind!=='approval')throw Error('审批已结束或任务已变化');return t;};
  const send=event=>{if(!closed&&client.readyState===1)client.send(JSON.stringify(event));};
  const close=reason=>{if(closed)return;record('approval.voice.closed',{executionId,questionId,reason});closed=true;filter?.close();clearTimeout(timer);engine.off('tasks',check);if(upstream){upstream.removeAllListeners();upstream.on('error',()=>{});upstream.close();}client.close();onClose();};
  const fail=message=>{send({type:'approval_error',message});close('error');};
  const check=()=>{if(answered)return;try{current();}catch{send({type:'approval_closed',message:'问题已处理，语音回答已停止'});close('stale');}};
  try{
    current();const s=settings();if(s.speechBackend!=='standalone')throw Error('语音审批需要独立ASR服务，请使用批准或拒绝按钮');
    filter = localSpeaker?.open({
      approval:true,
      output: pcm => {
        if (!closed && ready && isLive()) upstream.send(JSON.stringify({type:'input_audio_buffer.append',audio:pcm.toString('base64')}));
      },
      decision: info => {
        record('approval.voice.speaker',{executionId,questionId,...info});
        if (!info.accepted && info.durationMs >= 400)
          send({type:'approval_retry',message:'未能确认是本人，请完整说“我同意”或“我不同意”，也可点击按钮。'});
      },
      error: fail
    });
    upstream=createSocket(s.asrUrl||'ws://127.0.0.1:8777/v1/asr');
    engine.on('tasks',check);
    timer=setTimeout(()=>fail('语音回答已超时，可点击麦克风重试或使用批准、拒绝按钮'),20000);timer.unref?.();
    upstream.on('open',()=>upstream.send(JSON.stringify({type:'session.update',session:{type:'realtime',...(s.speechLanguage==='en'?{language:'en'}:{}),instructions:'仅转写用户回答，不回复。',tools:[],tool_choice:'none',output_modalities:['text'],audio:{input:{turn_detection:{type:'server_vad',create_response:false,interrupt_response:false}}}}})));
    upstream.on('message',raw=>{
      if(closed||answered)return;
      try{
        current();const e=JSON.parse(String(raw));
        if(e.type==='session.updated'&&!ready){ready=true;send({type:'approval_ready',questionId,filtered:!!filter});record('approval.voice.ready',{executionId,questionId});}
        if(e.type==='error')throw Error('语音识别暂不可用，请使用批准或拒绝按钮');
        if(e.type!=='conversation.item.input_audio_transcription.completed')return;
        const answer=approvalAnswer(e.transcript);
        record('approval.voice.answer',{executionId,questionId,recognized:answer!==null,allowed:answer});
        if(answer===null){send({type:'approval_retry',message:'请只回答“是”或“否”，也可以点击按钮'});return;}
        current();answered=true;engine.answer(executionId,questionId,answer?'是':'否',answer);
        send({type:'approval_answered',allowed:answer});close('answered');
      }catch(error){fail(error.message);}
    });
    upstream.on('error',()=>fail('无法连接语音识别，可直接点击批准或拒绝'));
    upstream.on('close',()=>{if(!closed)fail('语音连接已断开，请使用批准或拒绝按钮');});
    client.on('message',raw=>{
      try{current();const e=JSON.parse(String(raw));
        if(e.type==='cancel')return close('cancelled');
        if(e.type!=='audio'||!ready)return;
        if(!Number.isInteger(e.seq)||e.seq!==seq+1||typeof e.audio!=='string'||e.audio.length>20000||!/^[A-Za-z0-9+/]*={0,2}$/u.test(e.audio)||Buffer.from(e.audio,'base64').length%2)throw Error('音频不完整，请重新回答');
        seq=e.seq;
        if (filter) filter.push(Buffer.from(e.audio,'base64'));
        else upstream.send(JSON.stringify({type:'input_audio_buffer.append',audio:e.audio}));
      }catch(error){fail(error.message);}
    });
    client.on('close',()=>close('client_closed'));
  }catch(error){fail(error.message);}
  return {close};
}
