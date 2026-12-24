import {serviceAddress} from './assistant-setup.mjs';
import {validatePi,publicPi,retainSecrets,effectivePi} from './pi-config.mjs';
import { keywordDefaults, applyKeywordSettings } from './keyword-settings.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const privateDir = process.env.VWA_CONFIG_DIR || path.join(os.homedir(), '.config', 'voice-work-agent');
export const settingsPath = path.join(privateDir, 'app-settings.json');
export function applyPendingEditorConnection(directory){
  const pending=path.join(directory,'editor-connection.pending.json');
  if(!fs.existsSync(pending))return false;
  const connection=JSON.parse(fs.readFileSync(pending,'utf8'));
  const url=new URL(connection.baseUrl);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||typeof connection.model!=='string'||!connection.model.trim()||typeof connection.apiKey!=='string'||!connection.apiKey.trim())throw Error('待应用的文稿连接配置无效');
  const file=path.join(directory,'app-settings.json');
  const settings=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/u,'')):{};
  Object.assign(settings,{editorBackend:'speech',editorBaseUrl:url.href.replace(/\/$/u,''),editorModel:connection.model.trim(),editorApiKey:connection.apiKey.trim()});
  if(connection.applyToTasks===true){
    const modelSettings={baseUrl:url.href.replace(/\/$/u,''),model:connection.model.trim(),apiKey:connection.apiKey.trim()};
    Object.assign(settings,modelSettings);
    settings.pi={...settings.pi,...modelSettings};
  }
  const temporary=file+'.editor.'+process.pid+'.tmp';
  try{
    fs.writeFileSync(temporary,JSON.stringify(settings,null,2),{mode:0o600});
    fs.renameSync(temporary,file);
    fs.unlinkSync(pending);
  }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  return true;
}
// Bundled builds own both audio endpoints, including when opening older profiles.
const localSpeech = {
  speechConnectionMode:'direct', speechBackend:'standalone',
  asrUrl:'ws://127.0.0.1:18877/v1/asr', ttsUrl:'http://127.0.0.1:18878'
};
let storage;
export function protectEditorKey(safeStorage){
  storage=safeStorage;
}
export function loadSettings() {
  fs.mkdirSync(privateDir, { recursive: true });
  applyPendingEditorConnection(privateDir);
  const defaults = { baseUrl: '', apiKey: '', model: '', workspace: path.join(os.homedir(), 'VoiceWork'),
    ...keywordDefaults, uiLanguage:process.env.WILCO_UI_LANGUAGE==='en'?'en':'zh-CN', speechLanguage:'zh-CN', recordShortcut:'Control+Alt+D',codexApproval:'auto-review',confirmTasks:true, speakerIsolation:false, speakerServiceUrl:'ws://127.0.0.1:8776', microphoneId:'default', microphoneLabel:'', speakerId:'default', speakerLabel:'', speechUrl: 'ws://127.0.0.1:8765/v1/realtime', speechConnectionMode:'direct',
    editorBackend:'speech',editorBaseUrl:'http://127.0.0.1:8003/v1',editorModel:'talk-voice-35b',speechPartialMode:'snapshot',
    speculationEnabled:true,systemInfoEnabled:true,editorSegmentMs:5000,speechBackend:'standalone',asrUrl:'ws://127.0.0.1:8777/v1/asr',ttsUrl:'http://127.0.0.1:8778',ttsVoice:'Vivian',editorSpeechOutput:'auto',thoughtWaitMs:5500,editorTimeoutMs:180000,maxSteps: 20, timeoutMs: 180000 };
  const loaded = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '')) : {};
  const value = { ...defaults, ...loaded };
  if(value.protectedEditorKey){
    try{
      const data=storage.decryptString(Buffer.from(value.protectedEditorKey,'base64'));
      const {baseUrl,key}=JSON.parse(data);
      if(baseUrl===value.editorBaseUrl)value.editorApiKey=key;
    }catch{
      // A profile copied to another Windows account needs a new key.
      delete value.editorApiKey;
    }
    delete value.protectedEditorKey;
    if(!value.editorApiKey)value.setupComplete=false;
  }
  if (process.env.GATEWAY_IP) {
    let base = process.env.GATEWAY_IP.replace(/\/$/, '');
    if (!/^https?:\/\//.test(base)) base = 'http://' + base;
    value.baseUrl = base.endsWith('/v1') ? base : base + '/v1';
  }
  if (process.env.GATEWAY_API_KEY && process.env.TALK_PUBLIC_APP!=='1') value.apiKey = process.env.GATEWAY_API_KEY;
  if(process.env.TALK_LOCAL_SPEECH==='1') Object.assign(value,localSpeech);
  if(process.env.TALK_PUBLIC_APP==='1') Object.assign(value,{
    editorBackend:'speech',pi:publicTaskConfig(value.workspace,value.codexApproval),
    speechConnectionMode:'direct',speechBackend:'standalone',speakerIsolation:false,
    asrUrl:'ws://127.0.0.1:19877/v1/asr',ttsUrl:'http://127.0.0.1:19878'
  });
  return value;
}
function publicTaskConfig(workspace,codexTaskMode){
  return {agentBackend:'codex',workspace,codexMode:'native',codexTaskMode,permissionMode:'interactive'};
}
export function saveSettings(patch) {
  if(process.env.TALK_LOCAL_SPEECH==='1') patch={...patch,...localSpeech};
  const original=loadSettings();
  const previousAddress=original.editorBaseUrl;
  const value = applyKeywordSettings(original,patch);
  for(const key of ['uiLanguage','speechLanguage']){
    if(patch[key]===undefined)continue;
    if(!['en','zh-CN'].includes(patch[key]))throw Error('请选择支持的语言。');
    value[key]=patch[key];
  }
  if(patch.speechModels!==undefined){
    const {asr,tts}=patch.speechModels;
    if(!['nano','qwen'].includes(asr)||!['off','light','full'].includes(tts))throw Error('请选择可用的语音模型。');
    value.speechModels={asr,tts};
  }
  if(typeof patch.audioConfigured==='boolean')value.audioConfigured=patch.audioConfigured;
  if(patch.codexApproval!==undefined){
    if(!['auto-review','workspace-write','full-access','inherit'].includes(patch.codexApproval))throw Error('请选择 Codex 审批方式');
    value.codexApproval=patch.codexApproval;
  }
  if(patch.recordShortcut!==undefined){
    if(typeof patch.recordShortcut!=='string'||!/^(?:Control\+(?:Alt\+)?(?:Shift\+)?|Alt\+(?:Shift\+)?)(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Space)$/.test(patch.recordShortcut))throw Error('请使用 Ctrl 或 Alt 加字母、数字、空格或功能键');
    value.recordShortcut=patch.recordShortcut;
  }
  if(typeof patch.setupComplete==='boolean')value.setupComplete=patch.setupComplete;
  for(const [key,allowed]of [['editorBackend',['speech','pi']],['speechPartialMode',['snapshot','delta']],['speechBackend',['standalone','qaa']],['editorSpeechOutput',['auto','off']],['ttsVoice',['Vivian','Serena','Ryan','Aiden','Dylan','Eric','Ono_Anna','Sohee','Uncle_Fu']]])if(patch[key]!==undefined){if(!allowed.includes(patch[key]))throw Error('文稿/语音模式无效');value[key]=patch[key];}
  for(const [key,protocols]of [['asrUrl',['ws:','wss:']],['ttsUrl',['http:','https:']]])if(patch[key]!==undefined){const u=new URL(patch[key]);if(!protocols.includes(u.protocol)||u.username||u.password)throw Error('独立语音服务地址无效');value[key]=u.href.replace(/\/$/u,'');}
  for(const [key,min,max]of [['thoughtWaitMs',1000,30000],['editorTimeoutMs',5000,300000],['editorSegmentMs',2000,10000]])if(patch[key]!==undefined){const n=Number(patch[key]);if(!Number.isInteger(n)||n<min||n>max)throw Error('话轮/整理等待时间无效');value[key]=n;}
  if(patch.editorBaseUrl!==undefined){const u=new URL(patch.editorBaseUrl);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('文稿整理地址必须是HTTP(S)，不能包含凭据');value.editorBaseUrl=u.href.replace(/\/$/,'');}
  if(patch.editorModel!==undefined){if(typeof patch.editorModel!=='string'||!patch.editorModel.trim()||patch.editorModel.length>200)throw Error('文稿整理模型名无效');value.editorModel=patch.editorModel.trim();}
  if(patch.editorApiKey!==undefined){if(typeof patch.editorApiKey!=='string'||patch.editorApiKey.length>4096)throw Error('文稿整理密钥无效');if(patch.editorApiKey.trim())value.editorApiKey=patch.editorApiKey.trim();}
  for (const k of ['baseUrl', 'model', 'workspace', 'speechUrl', 'microphoneId', 'microphoneLabel', 'speakerId', 'speakerLabel']) if (typeof patch[k] === 'string') value[k] = patch[k].trim();
  for(const key of ['confirmTasks','speakerIsolation','speculationEnabled','systemInfoEnabled'])if(patch[key]!==undefined){if(typeof patch[key]!=='boolean')throw Error('开关值无效');value[key]=patch[key];}
  if(patch.speakerServiceUrl!==undefined){const u=new URL(patch.speakerServiceUrl);if(!['ws:','wss:'].includes(u.protocol)||u.username||u.password)throw Error('说话人服务地址无效');value.speakerServiceUrl=u.href;}
  if(patch.pi!==undefined)value.pi=validatePi(retainSecrets(patch.pi,effectivePi(value)));
  const speechAddress=new URL(value.speechUrl);if(!['ws:','wss:'].includes(speechAddress.protocol)||speechAddress.username||speechAddress.password)throw new Error('语音地址必须是 ws:// 或 wss:// 地址');
  if (patch.apiKey?.trim()) value.apiKey = patch.apiKey.trim();
  if (value.baseUrl) {
    const u = new URL(value.baseUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('网关地址必须是 HTTP(S)，不要把密钥放在地址里');
    value.baseUrl = value.baseUrl.replace(/\/$/, '');
  }
  if(process.env.TALK_PUBLIC_APP==='1'){
    value.pi=publicTaskConfig(value.workspace,value.codexApproval);
    if(patch.editorBaseUrl!==undefined){
      value.editorBaseUrl=serviceAddress(patch.editorBaseUrl);
      if(!patch.editorApiKey?.trim()&&value.editorBaseUrl!==previousAddress){
        throw Error('服务地址已改变，请填写新的 API Key。');
      }
    }
  }
  const tmp = settingsPath + '.tmp';
  const persisted={...value};
  if(storage&&value.editorApiKey){
    if(!storage.isEncryptionAvailable())throw Error('Windows 暂时无法保护 API Key，请重新登录系统后重试。');
    const data=JSON.stringify({baseUrl:value.editorBaseUrl,key:value.editorApiKey});
    persisted.protectedEditorKey=storage.encryptString(data).toString('base64');
    delete persisted.editorApiKey;
  }
  fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, settingsPath);
  return publicSettings(value);
}
export function publicSettings(value = loadSettings()) {
  const { apiKey, editorApiKey, ...safe } = value;
  return { ...safe, pi:publicPi(value.pi||{}), hasApiKey: Boolean(apiKey),hasEditorApiKey:Boolean(editorApiKey) };
}
export function redact(text, settings = loadSettings()) {
  let s = String(text);
  const secrets=[settings.apiKey,settings.editorApiKey,settings.pi?.apiKey];for(const server of Object.values(settings.pi?.mcpServers||settings.mcpServers||{}))for(const group of ['env','headers'])secrets.push(...Object.values(server[group]||{}));for(const secret of secrets)if(typeof secret==='string'){const expanded=secret.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,(_m,k)=>process.env[k]||'');if(expanded.length>=4)s=s.replaceAll(expanded,'[REDACTED]');}
  return s.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [REDACTED]');
}
