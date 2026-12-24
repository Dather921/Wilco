import {bindEditorSurface} from './editor-surface.js';
import {t, errorText, bindLabels} from './i18n.js';
import {attachPCM} from './pcm-capture.js';
import {resolveDevice} from './audio-devices.js';

const $=id=>document.getElementById(id);
const start=$('practice-start');
const reset=$('practice-reset');
const info=$('practice-info');
const prompt=$('practice-prompt');
const frame=$('practice-editor');
let draft,transcript,updateLevel;

function practiceTime(sentence,english,half){
  if(english){
    const hasHalf=/\b(?:nine|0?9)[:\s.-]*(?:thirty|30)\b|\bhalf past nine\b/i.test(sentence);
    return half?hasHalf:!hasHalf&&/\b(?:nine|0?9(?!:\d*[1-9]))\b/i.test(sentence);
  }
  const text=sentence.replace(/\s/g,'');
  return half?/(?:[九9][点时]半|[九9][点时]三十|9[:：]30|9点30)/.test(text)
    :/(?:[九9][点时](?!半|三十|30)|9[:：]00)/.test(text);
}

async function recordSentence(signal,settings,promptLabel){
  const devices=await navigator.mediaDevices.enumerateDevices();
  signal.throwIfAborted();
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
    let length=0,voiced=0,quiet=0,rms=0;
    input=await attachPCM({context,stream,current:()=>!signal.aborted,
      onLevel:value=>{rms=value;updateLevel(value);},
      onFrame:pcm=>{
        const frame=pcm.subarray(0,samples.length-length);
        samples.set(frame,length);
        length+=frame.length;
        if(rms>0.012){voiced+=frame.length;quiet=0;}
        else quiet+=frame.length;
        if(voiced>=2000&&quiet>=12000)complete.resolve();
        if(length===samples.length)complete.resolve();
      },onError:complete.reject});
    signal.throwIfAborted();
    signal.addEventListener('abort',()=>complete.reject(signal.reason),{once:true});
    stream.getAudioTracks()[0].onended=()=>complete.reject(Error(t('麦克风已断开，请检查设备。')));
    timer=setTimeout(()=>complete.resolve(),12500);
    updateLevel(0,true);
    info.textContent=promptLabel();
    start.textContent=t('说完了');
    start.disabled=false;
    start.onclick=()=>complete.resolve();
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

export function installPractice({api,host,current,configure,enableWake}){
  let step=0,recording,active=false;
  function loadEditor(){
    if(!frame.src){
      frame.onload=()=>{
        const root=frame.contentDocument;
        if(!root.getElementById('manuscript'))return;
        bindLabels(root);
        root.documentElement.dataset.layout='expanded';
        root.documentElement.dataset.stage='manuscript';
        root.querySelector('.drag-handle').style.webkitAppRegion='no-drag';
        updateLevel=bindEditorSurface(root,close);
        draft=root.getElementById('manuscript').appendChild(root.createElement('p'));
        draft.className='block';
        draft.setAttribute('aria-live','polite');
        transcript=root.getElementById('preview');
        root.getElementById('empty').hidden=true;
        if(active)enter();
      };
      frame.src='/editor.html?practice=1';
    }
  }
  function promptLabel(){
    const wake=current().settings.keywordEnabled?t('说出唤醒词，或点击开始'):t('按下快捷键，或点击开始');
    return [wake,t('读出这句话，稍作停顿'),t('现在试着改时间'),t('可以继续改稿，或说出结束词'),t('练习完成')][step];
  }
  function status(value){
    if(!active||step!==0||!current().settings.keywordEnabled)return;
    info.textContent=value.state==='waiting'?promptLabel():
      value.state==='error'?errorText(value.error):t('正在准备唤醒…');
  }
  function showPrompt(){
    const {settings}=current();
    const english=settings.speechLanguage==='en';
    const wake=settings.keywordEnabled?settings.wakePhrase:settings.recordShortcut.replace('Control','Ctrl');
    prompt.textContent=[wake,english?'We have a meeting tomorrow at nine thirty.':'明天上午九点半在三楼开会。',
      english?'Change nine thirty to nine.':'把九点半改成九点。',settings.stopPhrase,t('可以开始使用 Wilco 了')][step];
    info.textContent=promptLabel();
  }
  function enter(){
    clear();
    active=true;
    frame.hidden=false;
    void enableWake();
    if(!draft){
      start.disabled=true;
      loadEditor();
      return;
    }
    frame.contentDocument.documentElement.lang=document.documentElement.lang;
    frame.contentDocument.querySelector('.voice-floor').title=t('录入时说“')+current().settings.stopPhrase+t('”结束，双击关闭，右键更多');
    showPrompt();
    if(current().settings.keywordEnabled)void host.keywordState().then(status);
  }
  function wake(){
    if(!active||step!==0||recording||!draft)return;
    step=1;
    showPrompt();
    void run();
  }
  function display(){
    start.disabled=false;
    start.hidden=step===4;
    start.textContent=step?t('再试一次'):t('点击开始');
    $('next').disabled=step!==4;
    reset.hidden=!step;
    start.onclick=step?()=>run():wake;
  }
  function clear(){
    active=false;
    if(recording){
      recording.abort();
      void host.cancelPractice();
      recording=null;
    }
    step=0;
    info.textContent=prompt.textContent='';
    if(draft){
      draft.textContent=transcript.textContent='';
      updateLevel(0,true);
    }
    display();
  }
  function close(){
    if(!active)return;
    clear();
    frame.hidden=true;
    void enableWake();
    info.textContent=t('练习已关闭');
    start.textContent=t('重新练习');
    start.onclick=enter;
  }
  async function run(){
    const {settings,state}=current();
    if(!settings.hasEditorApiKey)return configure('assistant');
    if(!state.ready){
      if(state.loading)info.textContent=t('正在加载语音模型，请稍候。');
      else configure('models');
      return;
    }
    const control=recording=new AbortController();
    const {signal}=control;
    info.textContent=t('正在打开麦克风…');
    start.disabled=true;
    reset.hidden=true;
    let success=false;
    try{
      const audio=await recordSentence(signal,settings,promptLabel);
      signal.throwIfAborted();
      info.textContent=t('正在本机识别…');
      updateLevel(0,true);
      const heard=await host.practiceAudio(audio);
      signal.throwIfAborted();
      const normalize=value=>value.toLowerCase().replace(/[\s，。、！,!.?？]/g,'');
      if(step===1&&normalize(heard)===normalize(settings.wakePhrase)){
        success=true;
        return;
      }
      transcript.textContent=heard;

      const english=settings.speechLanguage==='en';
      const ending=normalize(heard)===normalize(settings.stopPhrase);
      if(ending){
        if(step!==3)throw Error(promptLabel());
        step=4;
      }else{
        if(!heard.trim()||step===1&&!practiceTime(heard,english,true)){
          throw Error(t('请跟着上方提示再读一次。'));
        }
        info.textContent=t('正在改写…');
        const result=await api('/api/assistant/lesson',{draft:draft.textContent,utterance:heard},signal);
        signal.throwIfAborted();
        if(step===1&&!practiceTime(result.text,english,true))throw Error(t('请跟着上方提示再读一次。'));
        draft.textContent=result.text;
        // Keep editing the same preview until the user explicitly ends practice.
        if(step===1)step=2;
        else if(step===2&&practiceTime(result.text,english,false))step=3;
      }
      transcript.textContent='';
      showPrompt();
      success=true;
    }catch(error){
      if(signal.aborted)return;
      transcript.textContent='';
      info.textContent=error.name==='NotAllowedError'?t('请在 Windows 隐私设置中允许麦克风访问。'):
        error.name==='NotFoundError'?t('未找到麦克风，请检查声音设置。'):
        errorText(error.message);
    }finally{
      if(recording===control){
        recording=null;
        display();
        if(success&&step<4)void run();
      }
    }
  }
  reset.onclick=enter;
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&active)close();});
  function translate(){
    if(!active){
      info.textContent=t('练习已关闭');
      start.textContent=t('重新练习');
      return;
    }
    showPrompt();
    if(draft)frame.contentDocument.documentElement.lang=document.documentElement.lang;
    if(recording)start.textContent=t('说完了');
    else display();
  }
  return {enter,clear,wake,status,translate,finished:()=>step===4};
}
