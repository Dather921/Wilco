const {performance}=require('node:perf_hooks');

class WatchdogState{
 constructor({record,now=()=>performance.now(),suspectMs=3000,stalledMs=5000}={}){Object.assign(this,{record,now,suspectMs,stalledMs});this.mainAt=now();this.windows=new Map();this.states=new Map();this.since=new Map();this.tickAt=now();}
 emit(kind,id,data={}){const w=this.windows.get(id)||(id==='main'?[...this.windows.values()].find(w=>w.visible&&w.context?.traceId):null);this.record({time:Date.now(),kind,windowId:id,surface:w?.label||'main',...(w?.context||{}),...data});}
 transition(key,state,id,age){
  const old=this.states.get(key)||'healthy';if(old===state)return;this.states.set(key,state);if(old==='healthy'&&state!=='healthy')this.since.set(key,this.now()-age);const duration=state==='healthy'?this.now()-(this.since.get(key)??this.now()):age;if(state==='healthy')this.since.delete(key);
  this.emit(state==='healthy'?'recovered':key==='main'?'main_'+state:'renderer_'+state,id,{reason:key==='main'?'main_heartbeat':'renderer_heartbeat',durationMs:Math.round(duration),previous:old});
 }
 main(){this.mainAt=this.now();}
 register(id,label,context={}){this.windows.set(id,{label,context,visible:false,at:this.now(),framesAt:this.now()});}
 update(id,{visible,context}={}){const w=this.windows.get(id);if(!w)return;if(visible&&!w.visible)w.at=this.now();w.visible=visible===true;if(context)w.context=context;if(!w.visible)this.transition(id,'healthy',id,0);}
 beat(id,data={}){const w=this.windows.get(id);if(!w)return;w.at=this.now();w.dragRegions=Array.isArray(data.dragRegions)?data.dragRegions.slice(0,4).filter(r=>['x','y','width','height'].every(k=>Number.isFinite(r[k])&&Math.abs(r[k])<20000)):[];w.metrics={};for(const k of ['longCount','longMaxMs','longTotalMs','frameMaxMs','frames'])if(Number.isFinite(data[k])&&data[k]>=0)w.metrics[k]=Math.min(data[k],3600000);if(w.metrics.longMaxMs>=50)this.emit('renderer_longtask',id,w.metrics);if(w.visible&&data.pageVisible&&data.frameAgeMs>=3000&&!w.frameReported){this.emit('frames_delayed',id,{durationMs:Math.round(data.frameAgeMs)});w.frameReported=true;}if(data.frameAgeMs<1000)w.frameReported=false;}
 native(id,data){
  const w=this.windows.get(id);if(!w)return;
  if(data.valid===false){w.native=null;return;}
  if(typeof data.responsive!=='boolean')return;
  if(w.visible&&data.responsive===false&&w.native?.responsive!==false)this.emit('native_unresponsive',id,{durationMs:data.elapsedMs||0});
  if(data.responsive&&w.native?.responsive===false)this.emit('native_recovered',id,{});
  const old=w.native;w.native=data;if(old&&(old.x!==data.x||old.y!==data.y))w.movingAt=this.now();
  const region=w.dragRegions?.some(r=>data.mouseX>=r.x&&data.mouseX<=r.x+r.width&&data.mouseY>=r.y&&data.mouseY<=r.y+r.height);
  const pointerMoved=old&&Math.hypot(data.mouseX-old.mouseX,data.mouseY-old.mouseY)>10;
  const fixed=old&&data.x===old.x&&data.y===old.y;
  if(w.visible&&region&&data.leftDown&&old?.leftDown&&pointerMoved&&fixed&&!w.dragReported){this.emit('drag_no_move',id,{reason:data.responsive?'drag_region_or_input_routing':'native_unresponsive'});w.dragReported=true;}
  if(!data.leftDown||!fixed)w.dragReported=false;
 }
 tick(){
  const now=this.now();if(now-this.tickAt>Math.max(10000,this.stalledMs*2)){this.emit('observer_gap','main',{durationMs:Math.round(now-this.tickAt)});this.mainAt=now;for(const w of this.windows.values())w.at=now;this.tickAt=now;return;}
  this.tickAt=now;const classify=age=>age>=this.stalledMs?'stalled':age>=this.suspectMs?'suspect':'healthy';
  const moving=[...this.windows.values()].some(w=>w.visible&&w.native?.responsive&&w.movingAt!==undefined&&now-w.movingAt<1000);
  if(moving&&now-this.mainAt>=this.suspectMs){if(!this.movePause)this.emit('native_move_pause','main',{durationMs:Math.round(now-this.mainAt)});this.movePause=true;}else{this.movePause=false;this.transition('main',classify(now-this.mainAt),'main',now-this.mainAt);}
  for(const [id,w]of this.windows)if(w.visible&&!moving)this.transition(id,classify(now-w.at),id,now-w.at);
 }
 remove(id){this.windows.delete(id);this.states.delete(id);this.since.delete(id);}
}

async function runUtility(){
 const fs=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
 let config,model,timer,probe,lastSample=0,probeBuffer='',writing=false,queue=[],closing=false;const ports=new Map(),pending=new Map();
 const drain=async()=>{if(writing||!queue.length||!config)return;writing=true;const rows=queue.splice(0,128);try{const file=path.join(config.dataDir,'ui-watchdog.jsonl');await fs.mkdir(config.dataDir,{recursive:true});if(await fs.stat(file).then(s=>s.size>4*1024*1024,()=>false)){await fs.rm(file+'.previous',{force:true});await fs.rename(file,file+'.previous');}await fs.appendFile(file,rows.map(r=>JSON.stringify(r)+'\n').join(''),{mode:0o600});}catch{}finally{writing=false;if(queue.length)void drain();}};
 const record=entry=>{if(queue.length<256)queue.push(entry);void drain();try{process.parentPort.postMessage({type:'event',entry});}catch{}};
 const stop=()=>{if(closing)return;closing=true;clearInterval(timer);for(const p of ports.values())p.close();probe?.kill();void drain();setTimeout(()=>process.exit(0),300).unref();};
 process.parentPort.on('message',event=>{
  const m=event.data;
  if(m.type==='init'){
   config=m;model=new WatchdogState({record,suspectMs:m.suspectMs||3000,stalledMs:m.stalledMs||5000});
   if(process.platform==='win32'&&m.probePath){
    probe=spawn(m.probePath,[],{windowsHide:true,stdio:['pipe','pipe','ignore']});probe.on('error',()=>record({time:Date.now(),kind:'probe_unavailable'}));probe.stdin.on('error',()=>{});
    probe.stdout.on('data',chunk=>{probeBuffer+=chunk.toString();if(probeBuffer.length>65536){probeBuffer='';return;}let at;while((at=probeBuffer.indexOf('\n'))>=0){const line=probeBuffer.slice(0,at);probeBuffer=probeBuffer.slice(at+1);try{const value=JSON.parse(line);if(pending.has(value.id)){pending.delete(value.id);model.native(value.id,value);}}catch{}}});
    probe.on('exit',()=>{probe=null;record({time:Date.now(),kind:'probe_exited'});});
   }
   timer=setInterval(()=>{
    if(!model)return;model.tick();if(Date.now()-lastSample>10000){lastSample=Date.now();model.emit('main_sample','main',{durationMs:Math.round(model.now()-model.mainAt)});for(const [id,w]of model.windows)if(w.visible)model.emit('heartbeat_sample',id,{durationMs:Math.round(model.now()-w.at),state:model.states.get(id)||'healthy'});}
    for(const [id,w]of model.windows){
     if(!w.visible||!w.handle||!probe?.stdin.writable||pending.has(id))continue;
     pending.set(id,Date.now());probe.stdin.write(JSON.stringify({id,handle:w.handle,pid:m.mainPid})+'\n');
    }
    for(const [id,at]of pending)if(Date.now()-at>2000){pending.delete(id);model.emit('probe_timeout',id,{});}
   },500);record({time:Date.now(),kind:'observer_started',pid:process.pid});process.parentPort.postMessage({type:'ready'});return;
  }
  if(!model)return;
  if(m.type==='main')model.main();
  if(m.type==='window'){
   model.register(m.id,m.label,m.context);model.windows.get(m.id).handle=m.handle;
   const port=event.ports[0];ports.get(m.id)?.close();ports.set(m.id,port);port.on('message',message=>model.beat(m.id,message.data));port.start();
  }
  if(m.type==='state')model.update(m.id,m);
  if(m.type==='remove'){model.remove(m.id);ports.get(m.id)?.close();ports.delete(m.id);pending.delete(m.id);}
  if(m.type==='event')model.emit(m.kind,m.id,m.values);
  if(m.type==='close')stop();
 });
 process.parentPort.on('close',stop);
}
module.exports={WatchdogState};
if(process.parentPort)void runUtility();
