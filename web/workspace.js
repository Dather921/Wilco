import './renderer-health.js';
import {installPractice} from './practice.js';
import {KeywordCapture} from './audio-devices.js';
import {installSpeakerEnrollment} from './speaker-enrollment.js';
import {mountTaskHistory} from './task-history.js';

const host=window.desktopHost;
const $=id=>document.getElementById(id);
const dialog=$('settings-dialog');
let surface=dialog;
const wizard=$('onboarding');
const steps=['shortcut','assistant','models','audio','guide'];
const status=$('setup-status');
const keyword=new KeywordCapture(host);
const tabs=[...surface.querySelectorAll('[data-tab]')];
let session={activeId:'main',generation:1},settings,state,page='assistant',busy=false;
async function api(url,body,signal){
  const headers={'x-talk-session':session.activeId,'x-talk-generation':String(session.generation)};
  if(body!==undefined)headers['Content-Type']='application/json';
  const response=await fetch(url,{headers,signal,method:body===undefined?'GET':'POST',body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'暂时无法完成，请重试。');
  return result;
}
function message(text,error=false){
  status.textContent=text;
  status.classList.toggle('error',error);
}
function choice(){
  const radio=name=>surface.querySelector('input[name="'+name+'"]:checked').value;
  return {asr:radio('asr'),tts:radio('tts')};
}
function format(bytes){
  return bytes>=1e9?(bytes/1e9).toFixed(2)+' GB':Math.ceil(bytes/1e6)+' MB';
}
function refreshModels(){
  const {asr,tts}=choice();
  const models=state.models;
  const devices=state.devices||{};
  $('devices').hidden=!state.ready;
  $('devices').textContent=[devices.asr&&'识别 · '+devices.asr,devices.tts&&'播报 · '+devices.tts].filter(Boolean).join('　');
  const needed=(tts==='off'?[asr]:[asr,tts,'codec']).map(key=>models[key]).filter(m=>!m.installed);
  const size=needed.reduce((n,m)=>n+m.bytes,0);
  for(const tag of surface.querySelectorAll('[data-size]')){
    const key=tag.dataset.size;
    const item=models[key];
    const codec=['light','full'].includes(key)?models.codec:null;
    tag.textContent=item.installed&&(!codec||codec.installed)?'已下载':format(item.bytes+(codec?.bytes||0));
  }
  $('download-info').textContent=size?'需要下载 '+format(size):'所选模型已在本机';
  $('model-files').textContent='需要的文件：'+needed.map(m=>m.name).join('、');
  $('model-import').hidden=!size;
  $('next').textContent=size?'下载并使用':settings.setupComplete?'应用模型':'下一步';
}
function renderState(value){
  state=value;
  $('speech-state').textContent=state.loading?'正在加载语音模型…':state.error||'';
  if(state.ready&&settings?.keywordEnabled)void host.keywordState().then(renderKeyword);
  if(page==='models'&&(dialog.open||surface===wizard)&&!busy){
    refreshModels();
    $('next').disabled=state.loading;
    if(state.error)message(state.error,true);
  }
}
function selectTab(target){
  if(page==='audio')dialog.dispatchEvent(new Event('leave-audio'));
  if(page==='guide')practice.clear();
  page=target;
  void enableWake();
  for(const id of steps)if($(id))$(id).hidden=id!==page;
  for(const tab of tabs){
    $(tab.dataset.tab).hidden=tab.dataset.tab!==page;
    tab.setAttribute('aria-current',tab.dataset.tab===page?'page':'false');
  }
  surface.querySelector('.setup-scroll').scrollTop=0;
  if(surface===wizard){
    const index=steps.indexOf(page);
    $('step-name').textContent='首次设置　'+(index+1)+' / '+steps.length;
    $('step-progress').value=index+1;
    $('back').hidden=index===0;
  }
  $('next').disabled=page==='models'&&state.loading;
  $('next').textContent=page==='guide'?'完成':settings.setupComplete?'保存':'下一步';
  $('model-files').hidden=true;
  message('');
  if(page==='models')renderState(state);
  if(page==='audio')void populateDevices();
  if(page==='guide')practice.enter();
}
async function populateDevices(){
  const devices=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
  for(const [prefix,kind] of [['microphone','audioinput'],['speaker','audiooutput']]){
    const field=$(prefix+'-device');
    const id=settings[prefix+'Id'],label=settings[prefix+'Label'];
    field.replaceChildren(new Option('系统默认','default'));
    for(const d of devices.filter(d=>d.kind===kind&&d.deviceId&&!['default','communications'].includes(d.deviceId))){
      const selected=id===d.deviceId||!!label&&label===d.label;
      field.add(new Option(d.label||'设备 '+field.length,d.deviceId,false,selected));
    }
    if(id&&id!=='default'&&field.value==='default')field.add(new Option(label||'已选设备',id,false,true));
  }
}
const providers=[
  {name:'DeepSeek',url:'https://api.deepseek.com/v1',models:['deepseek-flash','deepseek-chat','deepseek-v4-flash']},
  {name:'智谱 GLM',url:'https://open.bigmodel.cn/api/paas/v4',models:['glm-4.5-flash','glm-4.6','glm-4-plus']},
  {name:'阿里云百炼 · 千问',url:'https://dashscope.aliyuncs.com/compatible-mode/v1',models:['qwen-flash','qwen-plus','qwen-max']},
  {name:'月之暗面 · Kimi',url:'https://api.moonshot.cn/v1',models:['kimi-k2.5','kimi-k2-0905-preview']},
  {name:'OpenAI',url:'https://api.openai.com/v1',models:['gpt-4.1-mini','gpt-4.1','gpt-4o-mini']},
  {name:'自定义 · OpenAI 兼容',url:'',models:[]}
];
for(const provider of providers)$('provider').add(new Option(provider.name,provider.url));
function manualMode(manual){
  $('model-name').hidden=manual;
  $('manual-model').hidden=!manual;
  $('toggle-manual').textContent=manual?'选择模型':'手动填写';
  $('toggle-manual').hidden=!$('model-name').length;
}
function models(options,selected){
  const list=$('model-name');
  list.replaceChildren(...options.map(id=>new Option(id,id)));
  if(options.includes(selected))list.value=selected;
  $('manual-model').value=selected||'';
  manualMode(!list.length||!!selected&&!options.includes(selected));
}
function clearProbe(){
  $('probe-result').className='';
  $('probe-result').textContent='发送一次简短的工具调用请求';
}
function clearKey(){
  $('service-key').value='';
  const stored=settings.hasEditorApiKey&&settings.editorBaseUrl===$('service-url').value.trim().replace(/\/+$/,'');
  $('service-key').placeholder=stored?'已保存，留空沿用':'粘贴服务商提供的密钥';
  clearProbe();
}
function providerForm(url,model){
  const entry=providers.find(item=>item.url===url)||providers.at(-1);
  $('provider').value=entry.url;
  $('service-url').value=url;
  $('service-url').readOnly=!!entry.url;
  clearKey();
  models(entry.models,model);
}
function connection(){
  const model=$('model-name').hidden?$('manual-model').value.trim():$('model-name').value;
  return {model,key:$('service-key').value.trim(),baseUrl:$('service-url').value.trim().replace(/\/+$/,'')};
}
async function probe(action){
  if(busy)return;
  loading(true);
  message('');
  const feedback=$('probe-result');
  feedback.className='';
  feedback.textContent=action==='list'?'正在获取可用模型…':'正在测试工具调用…';
  try{
    const values=connection();
    const result=await api('/api/assistant/probe',{...values,action});
    if(action==='list'){
      models(result.models,result.models.includes(values.model)?values.model:'');
      feedback.textContent='已获取 '+result.models.length+' 个模型，请选择支持工具调用的模型。';
    }else{
      feedback.textContent='连接成功，工具调用用时 '+(result.duration/1000).toFixed(2)+' 秒';
    }
    feedback.className='success';
  }catch(error){
    feedback.textContent=error.message;
    feedback.className='error';
  }finally{loading(false);}
}
$('toggle-manual').onclick=()=>{
  if(!$('model-name').hidden)$('manual-model').value=$('model-name').value;
  manualMode(!$('model-name').hidden);
  clearProbe();
};
$('provider').onchange=()=>providerForm($('provider').value);
$('service-url').oninput=()=>{clearKey();models([]);};
for(const field of ['manual-model','model-name','service-key'])$(field).oninput=clearProbe;
$('list-models').onclick=()=>probe('list');
$('test-provider').onclick=()=>probe('test');
const practice=installPractice({api,host,current:()=>({settings,state}),configure:selectTab});
const shortcut=$('record-shortcut');
function showShortcut(value){
  shortcut.dataset.key=value;
  shortcut.value=value.replace('Control','Ctrl').replaceAll('+',' + ');
}
shortcut.onkeydown=event=>{
  if(event.key==='Tab'||event.key==='Escape')return;
  event.preventDefault();
  if(['Control','Shift','Alt'].includes(event.key))return;
  const key=event.code.replace(/^(Key|Digit)/,'');
  if(event.metaKey||!(event.ctrlKey||event.altKey)||!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(key)){
    message('请按住 Ctrl 或 Alt，再按字母、数字、空格或功能键。',true);
    return;
  }
  showShortcut([event.ctrlKey&&'Control',event.altKey&&'Alt',event.shiftKey&&'Shift',key].filter(Boolean).join('+'));
  message('');
};
const approval=$('codex-approval');
approval.onchange=()=>{
  $('approval-note').textContent={
    'auto-review':'Codex 在工作区内执行，自动审核额外权限请求。需要你决定时会提示。',
    'workspace-write':'工作区之外的操作由你审批。',
    'inherit':'使用本机 Codex 的权限和审核偏好。',
    'full-access':'新任务可以访问整台电脑和网络，无需逐次批准。'
  }[approval.value];
};
function openPreferences(target){
  if(busy)return;
  showShortcut(settings.recordShortcut);
  approval.value=settings.codexApproval;
  approval.onchange();
  $('wake-phrase').value=settings.wakePhrase;
  $('stop-phrase').value=settings.stopPhrase;
  const saved=settings.speechModels||{asr:'nano',tts:'full'};
  for(const key of ['asr','tts'])surface.querySelector('input[name="'+key+'"][value="'+saved[key]+'"]').checked=true;
  $('wake-enabled').checked=settings.setupComplete||settings.audioConfigured?settings.keywordEnabled:true;
  providerForm(settings.editorBaseUrl,settings.editorModel);
  $('workspace-path').textContent=settings.workspace;
  $('workspace-path').title=settings.workspace;
  if(surface===dialog&&!dialog.open)dialog.showModal();
  selectTab(target||(!settings.hasEditorApiKey?'assistant':!settings.speechModels||state.error?'models':settings.setupComplete?'assistant':settings.audioConfigured?'guide':'audio'));
}
function loading(value){
  busy=value;
  for(const node of surface.querySelectorAll('button,input,select'))if(node.id!=='cancel-download')node.disabled=value;
  if(!value){
    if(page==='models')$('next').disabled=state.loading;
    if(page==='guide')$('next').disabled=!practice.finished();
    $('cancel-download').hidden=true;
    $('download-progress').hidden=true;
  }
}
async function save(patch){
  settings=await api('/api/settings',patch);
  await enableWake();
}
async function enableWake(){
  const listen=settings.setupComplete?!(dialog.open&&page==='audio'):page==='guide';
  await keyword.configure({...settings,keywordEnabled:listen&&settings.keywordEnabled});
}
async function configureModels(offline){
  const selection=choice();
  const unchanged=state.ready&&selection.asr===settings.speechModels?.asr&&selection.tts===settings.speechModels?.tts;
  if(!unchanged){
    $('cancel-download').hidden=false;
    $('download-progress').hidden=false;
    $('download-progress').value=0;
    message('正在检查已有文件…');
    const installed=await host.installModels(selection,offline);
    if(!installed){
      message('已取消，可继续下载。');
      return false;
    }
    $('cancel-download').hidden=true;
    message('正在加载所选模型…');
    state=await host.applyModels(selection);
    settings=await api('/api/settings');
    await enableWake();
  }
  return true;
}
async function configureAssistant(){
  const {model,key,baseUrl}=connection();
  if(!model||!baseUrl)throw Error('请填写服务地址和模型名称。');
  if(!key&&(!settings.hasEditorApiKey||settings.editorBaseUrl!==baseUrl))throw Error('请为这个服务填写 API Key。');
  const workspace=$('workspace-path').textContent;
  await save({workspace,codexApproval:approval.value,editorBaseUrl:baseUrl,editorModel:model,editorApiKey:key});
  $('service-key').placeholder='已保存，留空沿用';
  $('service-key').value='';
}
async function advance(offline=false){
  if(busy)return;
  loading(true);
  message('');
  try{
    if(page==='shortcut'){
      await host.registerShortcut(shortcut.dataset.key);
      try{await save({recordShortcut:shortcut.dataset.key});}
      catch(error){await host.registerShortcut(settings.recordShortcut);throw error;}
    }
    if(page==='models'&&!await configureModels(offline))return;
    if(page==='assistant')await configureAssistant();
    if(page==='audio'){
      const patch={audioConfigured:true,wakePhrase:$('wake-phrase').value,stopPhrase:$('stop-phrase').value,keywordEnabled:$('wake-enabled').checked};
      for(const prefix of ['microphone','speaker']){
        const field=$(prefix+'-device');
        patch[prefix+'Id']=field.value;
        patch[prefix+'Label']=field.value==='default'?'':field.selectedOptions[0]?.text||'';
      }
      await save(patch);
    }
    if(settings.setupComplete){dialog.close();return;}
    if(page==='guide'){
      if(!settings.hasEditorApiKey){selectTab('assistant');return;}
      if(!settings.speechModels||!state.ready){selectTab('models');return;}
      if(!settings.audioConfigured){selectTab('audio');return;}
      if(!practice.finished())throw Error('请先完成唤醒和口述练习。');
      practice.clear();
      await save({setupComplete:true});
      location.reload();
    }else{
      selectTab(steps[steps.indexOf(page)+1]);
    }
  }catch(error){
    message(error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''),true);
    if(page==='models'){
      state=await host.modelStatus();
      refreshModels();
      $('model-files').hidden=false;
    }
  }finally{
    loading(false);
    if(page==='models')refreshModels();
  }
}
async function openEditor(){
  if(!settings.setupComplete||!state.ready){openPreferences(!settings.hasEditorApiKey?'assistant':state.ready?undefined:'models');return;}
  await host.openEditor();
}
for(const action of ['minimize','maximize','close'])$('window-'+action).onclick=()=>host.windowControl(action);
host.onWindowState(({maximized})=>document.body.classList.toggle('maximized',maximized));
host.onModelProgress(({phase,done,total,source})=>{
  $('download-progress').value=done/total;
  const label={connect:'正在连接',download:'正在下载',import:'正在导入',verify:'校验文件',ready:'准备完成'}[phase];
  message(label+(source?' · '+source:'')+' · '+format(done)+' / '+format(total));
});
host.onModelState(value=>{
  renderState(value);
  if(settings&&state.ready)void enableWake();
});
function renderKeyword(value){
  if(page==='guide')practice.status(value);
  if(!state?.ready)return;
  $('speech-state').textContent=value.state==='error'?value.error||'请检查麦克风':
    value.state==='starting'?'正在准备唤醒…':'';
}
host.onKeywordState(renderKeyword);
session=await api('/api/sessions');
settings=await api('/api/settings');
state=await host.modelStatus();
renderState(state);
host.onLessonWake(kind=>{
  if(kind==='conflict'&&settings.setupComplete){
    openPreferences('shortcut');
    message('录入快捷键已被占用，请在设置中更换。',true);
  }
  if(page==='guide'&&!settings.setupComplete)practice.wake(kind);
});
function mountWorkspace(){
  const history=mountTaskHistory({api,openEditor,openTask:async record=>{
    if(session.chats.find(c=>c.id===record.sessionId)?.archived)await api('/api/sessions',{action:'update',id:record.sessionId,patch:{archived:false}});
    await api('/api/sessions',{action:'switch',id:record.sessionId});
    session=await api('/api/sessions');
  }});
  $('version').textContent='Wilco '+host.version;
  $('close-settings').onclick=()=>dialog.close();
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>{
    $('service-key').value='';
    void enableWake();
  });
  document.addEventListener('talk-settings-open',()=>openPreferences());
  installSpeakerEnrollment($('voice-lock'));
  const stream=new EventSource('/api/events');
  stream.onmessage=async event=>{
    const data=JSON.parse(event.data);
    if(data.kind==='session')session=await api('/api/sessions');
    if(['session','dispatch','task'].includes(data.kind))history.refresh();
  };
  window.addEventListener('beforeunload',()=>{stream.close();keyword.stop();});
}
$('cancel-download').onclick=()=>host.cancelModels();
$('model-import').onclick=()=>advance(true);
$('next').onclick=()=>advance();
$('choose-workspace').onclick=async()=>{
  const folder=await host.chooseWorkspace();
  if(folder)$('workspace-path').textContent=$('workspace-path').title=folder;
};
for(const tab of tabs)tab.onclick=()=>selectTab(tab.dataset.tab);
for(const input of document.querySelectorAll('input[type=radio]'))input.onchange=refreshModels;
if(settings.setupComplete){
  wizard.remove();
  mountWorkspace();
}else{
  surface=wizard;
  const scroll=wizard.querySelector('.setup-scroll');
  for(const id of steps.slice(0,-1))scroll.append($(id));
  wizard.querySelector('.preference-page').append($('setup-actions'));
  wizard.hidden=false;
  $('back').onclick=()=>selectTab(steps[steps.indexOf(page)-1]);
  openPreferences('shortcut');
}
void enableWake();
requestAnimationFrame(()=>host.startupReady({rendererMs:performance.now(),firstPaintMs:performance.getEntriesByType('paint')[0]?.startTime||0}));
