const WebSocket=require('ws');

// A second session.updated is an ordered barrier after the final commit.
// Wait for all stopped segments, including the last one still being decoded.
function transcribeLesson(audio,port,signal,language){
  if(!(audio instanceof Uint8Array)||audio.length<3200||audio.length>384000||audio.length%2){
    throw Error('请读完一句话再停止录音。');
  }
  return new Promise((resolve,reject)=>{
    const socket=new WebSocket('ws://127.0.0.1:'+port+'/v1/asr');
    const results=new Map();
    let sent=false,committed=false,finished=false;
    const timeout=setTimeout(()=>finish('识别超时，请再试一次。'),20000);
    const cancel=()=>finish('已结束练习。');
    function finish(error){
      if(finished)return;
      finished=true;
      clearTimeout(timeout);
      signal.removeEventListener('abort',cancel);
      socket.terminate();
      const text=[...results.values()].join('').trim();
      if(error||!text)reject(Error(error||'没有听清，请靠近麦克风再读一次。'));
      else resolve(text);
    }
    const update=()=>socket.send(JSON.stringify({type:'session.update',session:{max_segment_ms:12000,language}}));
    socket.on('error',()=>finish('本机语音识别暂时不可用，请重新加载语音模型。'));
    socket.on('close',()=>finish('识别连接已关闭，请重试。'));
    signal.addEventListener('abort',cancel,{once:true});
    socket.on('message',raw=>{
      let event;
      try{event=JSON.parse(raw);}catch{return finish('识别服务返回异常。');}
      if(finished)return;
      if(event.type==='error')return finish('本机识别失败，请重试。');
      if(event.type==='session.created')return update();
      if(event.type==='session.updated'){
        if(!sent){
          sent=true;
          const bytes=Buffer.from(audio);
          for(let i=0;i<bytes.length;i+=12800){
            socket.send(JSON.stringify({type:'input_audio_buffer.append',audio:bytes.subarray(i,i+12800).toString('base64')}));
          }
          socket.send(JSON.stringify({type:'input_audio_buffer.commit'}));
          return update();
        }
        committed=true;
      }
      if(event.type==='input_audio_buffer.speech_stopped')results.set(event.item_id,null);
      if(event.type.endsWith('.completed'))results.set(event.item_id,event.transcript);
      if(committed&&![...results.values()].includes(null))finish();
    });
  });
}

module.exports={transcribeLesson};
