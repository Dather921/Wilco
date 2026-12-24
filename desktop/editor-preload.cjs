const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('editorHost',{
  captureState:state=>ipcRenderer.invoke('editor-capture-state',state),
  beginShared:()=>ipcRenderer.invoke('editor-shared-begin'),endShared:()=>ipcRenderer.invoke('editor-shared-end'),
  onPCM:callback=>ipcRenderer.on('editor-pcm',(_e,frame)=>callback(frame)),
  onSharedError:callback=>ipcRenderer.on('editor-shared-error',(_e,message)=>callback(message)),
  ensureSpeech:()=>ipcRenderer.invoke('editor-ensure'),close:()=>ipcRenderer.invoke('editor-close'),
  editText:()=>ipcRenderer.invoke('editor-focus'),target:()=>ipcRenderer.invoke('editor-target'),
  insert:version=>ipcRenderer.invoke('editor-insert',version),use:version=>ipcRenderer.invoke('editor-use',version),
  copy:version=>ipcRenderer.invoke('editor-copy',version),
  trace:()=>ipcRenderer.invoke('editor-trace'),
  setLayout:layout=>ipcRenderer.invoke('editor-layout',layout),workspace:()=>ipcRenderer.invoke('editor-workspace'),
  onShow:callback=>ipcRenderer.on('editor-show',(_e,options)=>callback(options)),
  onStopping:callback=>ipcRenderer.on('editor-stopping',(_e,generation)=>callback(generation)),
  onResumeQuestion:callback=>ipcRenderer.on('editor-resume-question',()=>callback()),
  stopped:generation=>ipcRenderer.invoke('editor-stopped',generation),
  onTarget:callback=>ipcRenderer.on('editor-target-state',(_e,target)=>callback(target)),
  onHide:callback=>ipcRenderer.on('editor-hide',(_e,generation)=>{try{callback();}finally{void ipcRenderer.invoke('editor-hidden',generation);}})
});

// Transfer once; subsequent health heartbeats bypass the main process.
ipcRenderer.on('ui-health-port',event=>{const port=event.ports[0];if(port)window.postMessage({type:'talk-ui-health-port'},'*',[port]);});
