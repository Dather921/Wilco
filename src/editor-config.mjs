import {effectivePi} from './pi-config.mjs';

export function editorConfig(settings,overrides){
  if(settings.editorBackend!=='speech')return {...effectivePi(settings,overrides),maxTokens:2200,timeoutMs:settings.editorTimeoutMs||180000};
  return {baseUrl:settings.editorBaseUrl||'http://127.0.0.1:8003/v1',model:settings.editorModel||'talk-voice-35b',
    apiKey:settings.editorApiKey||'local-editor',maxTokens:2200,timeoutMs:settings.editorTimeoutMs||180000,enableThinking:false,jsonMode:true};
}
