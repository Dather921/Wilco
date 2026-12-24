const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktopHost', {
  copyText: text=>ipcRenderer.invoke('workspace-copy-text',text),
  showTaskHistory:()=>ipcRenderer.invoke('task-history-show'),
  openEditor:()=>ipcRenderer.invoke('editor-open'),
  onLessonWake:callback=>ipcRenderer.on('lesson-wake',(_event,kind)=>callback(kind)),
  registerShortcut:key=>ipcRenderer.invoke('record-shortcut',key),
  practiceAudio:audio=>ipcRenderer.invoke('lesson-transcribe',audio),
  cancelPractice:()=>ipcRenderer.invoke('lesson-cancel'),
  modelStatus:()=>ipcRenderer.invoke('model-status'),
  installModels:(choice,offline)=>ipcRenderer.invoke('model-install',choice,offline),
  cancelModels:()=>ipcRenderer.invoke('model-cancel'),
  applyModels:choice=>ipcRenderer.invoke('model-apply',choice),
  onModelState:callback=>ipcRenderer.on('model-state',(_e,state)=>callback(state)),
  onModelProgress:callback=>ipcRenderer.on('model-progress',(_e,event)=>callback(event)),
  onTaskHistory:callback=>ipcRenderer.on('task-history-open',(_e,request)=>callback(request)),
  performanceSample: value => ipcRenderer.send('performance-sample',value),
  startupReady: metrics => ipcRenderer.send('startup-ready',metrics),
  bundledSpeech: process.argv.includes("--talk-local-speech"),
  version: process.argv.find(value=>value.startsWith('--talk-version='))?.slice('--talk-version='.length)||'unknown',
  windowControl: action => ipcRenderer.invoke('window-control',action),
  onWindowState: callback => ipcRenderer.on('window-state',(_e,state)=>callback(state)),
  localSpeaker: (action, samples) => ipcRenderer.invoke('local-speaker', action, samples),
  keywordAudio: (key,audio) => ipcRenderer.send('keyword-audio',key,audio),
  keywordCapture: state => ipcRenderer.send('keyword-capture',state),
  onKeywordState: callback => ipcRenderer.on('keyword-state', (_e,state) => callback(state)),
  keywordState: () => ipcRenderer.invoke('get-keyword-state'),
  chooseWorkspace: () => ipcRenderer.invoke('choose-workspace'),
  onEmergency: callback => ipcRenderer.on('emergency-stop', () => callback())
});

// Transfer once; subsequent health heartbeats bypass the main process.
ipcRenderer.on('ui-health-port',event=>{const port=event.ports[0];if(port)window.postMessage({type:'talk-ui-health-port'},'*',[port]);});
