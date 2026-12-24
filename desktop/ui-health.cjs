const path=require('node:path');
function createUiWatchdog({electron,dataDir,probePath,onEvent=()=>{},suspectMs=3000,stalledMs=5000}){
 const {utilityProcess,MessageChannelMain}=electron;let child,ready=false,closed=false;const windows=new Map();
 const post=(message,ports)=>{if(!closed&&ready)try{child.postMessage(message,ports);}catch{}};
 const context=entry=>{try{const v=entry.context?.()||{};return {traceId:typeof v.traceId==='string'?v.traceId.slice(0,64):undefined,stage:typeof v.stage==='string'?v.stage.slice(0,40):undefined};}catch{return {};}};
 const transfer=entry=>{
  if(!ready||entry.win.isDestroyed())return;
  const {port1,port2}=new MessageChannelMain();let handle;
  try{const raw=entry.win.getNativeWindowHandle();handle=raw.length>=8?raw.readBigUInt64LE().toString():String(raw.readUInt32LE());}catch{}
  post({type:'window',id:entry.id,label:entry.label,handle,context:context(entry)},[port1]);
  entry.win.webContents.postMessage('ui-health-port',{},[port2]);
  post({type:'state',id:entry.id,visible:entry.win.isVisible(),context:context(entry)});
 };
 try{
  const file=path.join(__dirname,'../src/ui-watchdog.cjs').replace(/\.asar([\\/])/i,'.asar.unpacked$1');
  child=utilityProcess.fork(file,[],{serviceName:'Wilco UI watchdog',stdio:'ignore'});
  child.once('spawn',()=>child.postMessage({type:'init',dataDir,probePath,mainPid:process.pid,suspectMs,stalledMs}));
  child.on('message',m=>{if(m.type==='ready'){ready=true;for(const entry of windows.values())if(!entry.win.webContents.isLoading())transfer(entry);}if(m.type==='event')try{onEvent(m.entry);}catch{}});
  child.on('exit',code=>{if(!closed)try{onEvent({time:Date.now(),kind:'observer_exited',code});}catch{}ready=false;});
 }catch(error){try{onEvent({time:Date.now(),kind:'observer_unavailable',reason:error.name});}catch{}}
 const pulse=setInterval(()=>{post({type:'main'});for(const entry of windows.values())if(!entry.win.isDestroyed())post({type:'state',id:entry.id,visible:entry.win.isVisible(),context:context(entry)});},1000);pulse.unref?.();
 const registerWindow=(win,label,{context:getContext}={})=>{
  const id=String(win.webContents.id),entry={id,win,label,context:getContext};windows.set(id,entry);
  win.webContents.on('did-finish-load',()=>transfer(entry));
  for(const kind of ['show','hide','minimize','restore','move','moved'])win.on(kind,()=>post({type:kind==='move'||kind==='moved'?'event':'state',id,kind:'window_'+kind,visible:win.isVisible(),context:context(entry)}));
  win.on('unresponsive',()=>post({type:'event',id,kind:'electron_unresponsive'}));win.on('responsive',()=>post({type:'event',id,kind:'electron_responsive'}));
  win.webContents.on('render-process-gone',(_e,details)=>post({type:'event',id,kind:'renderer_exit',values:{reason:details.reason,code:details.exitCode}}));
  win.once('closed',()=>{windows.delete(id);post({type:'remove',id});});
  if(!win.webContents.isLoading())transfer(entry);
 };
 const childExit=(_e,d)=>{if(d.type==='GPU')post({type:'event',id:'main',kind:'gpu_exit',values:{reason:d.reason,code:d.exitCode}});};electron.app.on('child-process-gone',childExit);
 return {registerWindow,close(){if(closed)return;clearInterval(pulse);post({type:'close'});closed=true;electron.app.off('child-process-gone',childExit);const owned=child;setTimeout(()=>{try{owned?.kill();}catch{}},1000).unref();windows.clear();},get pid(){return child?.pid;}};
}
module.exports={createUiWatchdog};
