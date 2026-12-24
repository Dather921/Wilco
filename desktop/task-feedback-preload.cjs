const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('taskPanel',{select:id=>ipcRenderer.invoke('task-feedback-select',id),control:(id,action,text)=>ipcRenderer.invoke('task-feedback-control',id,action,text)});
contextBridge.exposeInMainWorld('taskFeedback',{home:()=>ipcRenderer.invoke('task-feedback-home'),open:id=>ipcRenderer.invoke('task-feedback-open',id),move:(dx,dy)=>ipcRenderer.invoke('task-feedback-move',dx,dy),layout:mode=>ipcRenderer.invoke('task-feedback-layout',mode),hide:()=>ipcRenderer.invoke('task-feedback-hide'),audioState:data=>ipcRenderer.invoke('task-feedback-audio-state',data),audioMetric:data=>ipcRenderer.invoke('task-feedback-audio-metric',data),onAudio:callback=>ipcRenderer.on('task-audio',(_event,event)=>callback(event)),onUpdate:callback=>ipcRenderer.on('task-feedback',(_event,feedback)=>callback(feedback))});

// Transfer once; subsequent health heartbeats bypass the main process.
ipcRenderer.on('ui-health-port',event=>{const port=event.ports[0];if(port)window.postMessage({type:'talk-ui-health-port'},'*',[port]);});
