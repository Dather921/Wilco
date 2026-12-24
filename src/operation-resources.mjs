import fs from 'node:fs/promises';
import path from 'node:path';

const overlaps=(a,b)=>a.key===b.key||a.key.startsWith('file:')&&b.key.startsWith('file:')&&(a.key.startsWith(b.key+path.sep)||b.key.startsWith(a.key+path.sep));
const conflicts=(a,b)=>a.some(x=>b.some(y=>overlaps(x,y)&&(x.mode==='write'||y.mode==='write')));
const read=key=>({key,mode:'read'}),write=key=>({key,mode:'write'});
export async function canonicalFileKey(target){
  let existing=path.resolve(target),tail=[];
  for(;;){try{existing=await fs.realpath(existing);break;}catch(e){if(e.code!=='ENOENT')throw e;const parent=path.dirname(existing);if(parent===existing)throw e;tail.unshift(path.basename(existing));existing=parent;}}
  const name=path.join(existing,...tail);return 'file:'+(process.platform==='win32'?name.toLowerCase():name);
}

// Fair among conflicting requests; unrelated resources may pass a waiting request.
export class OperationResources{
  constructor({idleMs=1200,now=()=>Date.now()}={}){this.active=new Set();this.queue=[];this.inputSessions=new Set();this.idleMs=idleMs;this.now=now;this.lastInput=-Infinity;}
  humanInput(){this.lastInput=this.now();this.pump();}
  protectInput(id,active){if(active)this.inputSessions.add(id);else this.inputSessions.delete(id);this.pump();}
  foregroundBusy(){return this.inputSessions.size>0||this.now()-this.lastInput<this.idleMs;}
  acquire(keys,{signal,guard=()=>{},onWait=()=>{},onAcquire=()=>{}}={}){
    signal?.throwIfAborted();guard();
    return new Promise((resolve,reject)=>{
      const entry={keys,signal,guard,onWait,onAcquire,resolve,reject};
      entry.abort=()=>{this.queue=this.queue.filter(x=>x!==entry);signal?.removeEventListener('abort',entry.abort);reject(signal.reason||new DOMException('已取消','AbortError'));this.pump();};
      signal?.addEventListener('abort',entry.abort,{once:true});this.queue.push(entry);this.pump();
    });
  }
  pump(){
    clearTimeout(this.timer);const blocked=[];
    for(const entry of [...this.queue]){
      const foreground=entry.keys.some(k=>k.key==='foreground');
      const human=foreground&&this.foregroundBusy();
      if(human||[...this.active].some(x=>conflicts(entry.keys,x.keys))||blocked.some(x=>conflicts(entry.keys,x.keys))){
        if(!human)blocked.push(entry);if(!entry.waiting){entry.waiting=true;entry.onWait(human?'等待你操作结束':'等待其他任务释放操作资源');}continue;
      }
      this.queue=this.queue.filter(x=>x!==entry);entry.signal?.removeEventListener('abort',entry.abort);
      try{entry.signal?.throwIfAborted();entry.guard();entry.onAcquire();}catch(e){entry.reject(e);continue;}
      this.active.add(entry);let released=false;entry.resolve(()=>{if(released)return;released=true;this.active.delete(entry);this.pump();});
    }
    if(this.queue.some(e=>e.keys.some(k=>k.key==='foreground'))&&!this.inputSessions.size&&this.now()-this.lastInput<this.idleMs)this.timer=setTimeout(()=>this.pump(),Math.max(1,this.idleMs-(this.now()-this.lastInput)));
  }
  async keysFor(name,args,task,background=false){
    if(['ask_user','system_info','web_fetch','load_skill'].includes(name))return [];
    if(['list_files','read_file','write_file'].includes(name))return [read('effects'),(name==='write_file'?write:read)(await canonicalFileKey(path.resolve(task.workspace,args.path||'.')))];
    if(name==='desktop_observe'&&args.view==='environment')return [];
    if(name.startsWith('desktop_'))return [read('effects'),...(background?[write('window:'+background)]:name==='desktop_action'||name==='desktop_observe'&&(!args.view||args.view==='screen')?[write('foreground')]:[read('window:'+String(args.window||'*'))])];
    // Arbitrary shell/MCP/extensions have unknown effects, including UI/file access.
    return [write('effects'),write('foreground')];
  }
  async run(name,args,ctx,operation){
    const keys=await this.keysFor(name,args,ctx.task,ctx.background);
    if(name==='desktop_action')keys.push(write('window:'+String(ctx.targetWindow||'*')));
    const release=await this.acquire(keys,{...ctx,onWait:message=>ctx.event?.('resource_wait',{message,tool:name}),onAcquire:()=>ctx.event?.('resource_acquired',{tool:name})});
    try{ctx.guard();return await operation();}finally{release();ctx.event?.('resource_released',{tool:name});}
  }
}
