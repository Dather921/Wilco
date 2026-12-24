const fs=require('node:fs/promises'),path=require('node:path'),{monitorEventLoopDelay}=require('node:perf_hooks');
function runtimeHealth({window,app,ipcMain,dataDir,electron,probePath,onEvent}){
 const watchdog=electron?require('./ui-health.cjs').createUiWatchdog({electron,dataDir,probePath,onEvent}):null;watchdog?.registerWindow(window,'workspace');
 const file=path.join(dataDir,'runtime-performance.jsonl'),delay=monitorEventLoopDelay({resolution:20});delay.enable();let queue=[],writing=false,closed=false;
 async function drain(){if(writing||!queue.length)return;writing=true;const rows=queue.splice(0,100);try{const size=await fs.stat(file).then(s=>s.size).catch(()=>0);if(size>2*1024*1024){await fs.rm(file+'.previous',{force:true});await fs.rename(file,file+'.previous');}await fs.appendFile(file,rows.join(''),{mode:0o600});}catch{}finally{writing=false;if(queue.length)void drain();}}
 const record=(kind,value)=>{if(queue.length>=100)return;queue.push(JSON.stringify({time:Date.now(),kind,...value})+'\n');void drain();};
 const sample=()=>{record('main',{p95Ms:Math.round(delay.percentile(95)/1e6),maxMs:Math.round(delay.max/1e6),rssMB:Math.round(process.memoryUsage().rss/1048576)});delay.reset();};
 const timer=setInterval(sample,30000);timer.unref();
 for(const kind of ['unresponsive','responsive'])window.on(kind,()=>record(kind,{}));
 window.webContents.on('render-process-gone',(_event,details)=>record('renderer-exit',{reason:details.reason,exitCode:details.exitCode}));
 const childGone=(_event,details)=>record('child-exit',{type:details.type,reason:details.reason,exitCode:details.exitCode});app.on('child-process-gone',childGone);
 const renderer=(event,value)=>{if(closed||event.sender!==window.webContents)return;const safe={};for(const key of ['count','maxMs','totalMs'])if(Number.isFinite(value?.[key])&&value[key]>=0)safe[key]=Math.min(value[key],3600000);record('renderer-longtasks',safe);};ipcMain.on('performance-sample',renderer);
 record('start',{version:app.getVersion()});
 return {registerWindow:(...args)=>watchdog?.registerWindow(...args),close(){watchdog?.close();closed=true;clearInterval(timer);sample();delay.disable();app.off('child-process-gone',childGone);ipcMain.removeListener('performance-sample',renderer);}};
}
module.exports={runtimeHealth};
