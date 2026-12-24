import {attachPCM} from './pcm-capture.js';
import {resolveDevice} from './audio-devices.js';

const $=id=>document.getElementById(id);
const start=$('practice-start');
const reset=$('practice-reset');
const info=$('practice-info');
const meter=$('mic-level');
const draft=$('lesson-draft');
const rows=[...document.querySelectorAll('.lesson li')];

async function recordSentence(signal,settings){
  const devices=await navigator.mediaDevices.enumerateDevices();
  const deviceId=resolveDevice(devices,'audioinput',settings.microphoneId,settings.microphoneLabel);
  signal.throwIfAborted();
  const stream=await navigator.mediaDevices.getUserMedia({audio:{
    deviceId:{exact:deviceId},echoCancellation:true,noiseSuppression:true
  }});
  let context,input,timer;
  try{
    signal.throwIfAborted();
    context=new AudioContext();
    await context.resume();
    const samples=new Int16Array(16000*12);
    const complete=Promise.withResolvers();
    let length=0;
    input=await attachPCM({context,stream,current:()=>!signal.aborted,
      onLevel:rms=>{meter.value=Math.min(1,rms*9);},
      onFrame:pcm=>{
        const frame=pcm.subarray(0,samples.length-length);
        samples.set(frame,length);
        length+=frame.length;
        if(length===samples.length)complete.resolve();
      },onError:complete.reject});
    signal.throwIfAborted();
    signal.addEventListener('abort',()=>complete.reject(signal.reason),{once:true});
    stream.getAudioTracks()[0].onended=()=>complete.reject(Error('麦克风已断开，请检查设备。'));
    timer=setTimeout(()=>complete.resolve(),12500);
    info.textContent='请读出高亮的句子';
    start.textContent='说完了';
    start.disabled=false;
    start.onclick=()=>complete.resolve();
    meter.hidden=false;
    await complete.promise;
    start.disabled=true;
    await input.flush();
    return new Uint8Array(samples.buffer,0,length*2);
  }finally{
    clearTimeout(timer);
    input?.disconnect();
    stream.getTracks().forEach(track=>track.stop());
    await context?.close().catch(()=>{});
  }
}

export function installPractice({api,host,current,configure}){
  let step=0,recording;
  function display(){
    rows.forEach((row,i)=>row.classList.toggle('current',i===step));
    start.disabled=false;
    start.hidden=step===rows.length;
    start.textContent=['开始练习','录制改写','录制结束语'][step]||'';
    reset.hidden=!step;
    start.onclick=run;
    meter.hidden=true;
  }
  function clear(){
    if(recording){
      recording.abort();
      void host.cancelPractice();
      recording=null;
    }
    step=0;
    info.textContent=draft.textContent='';
    draft.hidden=true;
    rows.forEach(row=>row.querySelector('small').textContent='');
    display();
  }
  async function run(){
    const {settings,state}=current();
    if(!settings.hasEditorApiKey)return configure('assistant');
    if(!state.ready){
      if(state.loading)info.textContent='正在加载语音模型，请稍候。';
      else configure('models');
      return;
    }
    const control=recording=new AbortController();
    const {signal}=control;
    info.textContent='正在打开麦克风…';
    start.disabled=true;
    reset.hidden=false;
    try{
      const audio=await recordSentence(signal,settings);
      signal.throwIfAborted();
      meter.hidden=true;
      info.textContent='正在本机识别…';
      const heard=await host.practiceAudio(audio);
      signal.throwIfAborted();
      rows[step].querySelector('small').textContent='识别到　'+heard;
      const text=heard.replace(/[\s，。、！,!.]/g,'');
      if(step===0){
        if(!/(?:[九9][点时]半|[九9][点时]三十|9[:：]30|9点30)/.test(text))throw Error('请再读一遍，记得说“九点半”。');
        draft.textContent=heard;
        draft.hidden=false;
        info.textContent='再说一句，试着改时间。';
      }else if(step===1){
        if(!/改|换|调整/.test(text))throw Error('试着说“把九点半改成九点”。');
        info.textContent='正在改写…';
        const result=await api('/api/assistant/lesson',{draft:draft.textContent,utterance:heard},signal);
        signal.throwIfAborted();
        if(result.text===draft.textContent||!/(?:[九9][点时](?!半|三十|30)|9[:：]00)/.test(result.text.replace(/\s/g,''))){
          throw Error('时间还没改成九点，请再试一次。');
        }
        draft.textContent=result.text;
        info.textContent='时间已改好，接着练习结束语。';
      }else{
        if(!/好就这样/.test(text))throw Error('再试一次，说“好，就这样”。');
        info.textContent='练习完成。正式录入时，说结束语就能提交。';
      }
      step++;
    }catch(error){
      if(signal.aborted)return;
      info.textContent=error.name==='NotAllowedError'?'请在 Windows 隐私设置中允许麦克风访问。':
        error.name==='NotFoundError'?'未找到麦克风，请检查声音设置。':
        error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    }finally{
      if(recording===control){
        recording=null;
        display();
      }
    }
  }
  reset.onclick=clear;
  return clear;
}
