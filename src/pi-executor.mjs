import {Worker} from 'node:worker_threads';
import {randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';

// The task kernel and all application tools stay in the owner thread.
export class PiExecutor {
 constructor(){this.runs=new Map();this.closed=false;}
 warm(){
  if(this.closed)return Promise.reject(Error('执行器已关闭'));if(this.failure)return Promise.reject(this.failure);if(this.preparing)return this.preparing;
  const entry=fileURLToPath(new URL('./pi-worker-entry.mjs',import.meta.url)).replace(/\.asar([\\/])/i,'.asar.unpacked$1');
  this.preparing=new Promise((resolve,reject)=>{
   const worker=this.worker=new Worker(pathToFileURL(entry));this.rejectReady=reject;
   worker.on('message',message=>{if(message.type==='ready'){this.ready=true;resolve();return;}void this.receive(message);});
   const failed=error=>{this.failure=error;this.ready=false;reject(error);for(const run of this.runs.values())run.reject(error);this.runs.clear();};
   worker.on('error',failed);worker.on('exit',code=>{if(!this.closed)failed(Error('执行器进程退出，任务没有自动重放（'+code+'）'));});
  });return this.preparing;
 }
 async load(signal){signal.throwIfAborted();let abort;try{await Promise.race([this.warm(),new Promise((_,reject)=>{abort=()=>reject(signal.reason||new DOMException('已停止','AbortError'));signal.addEventListener('abort',abort,{once:true});})]);signal.throwIfAborted();return {runPi:args=>this.run(args)};}finally{signal.removeEventListener('abort',abort);}}
 async run(args){
  await this.warm();args.guard();const id=randomUUID();
  return new Promise((resolve,reject)=>{
   const abort=()=>this.worker?.postMessage({type:'abort',id});
   const leases=new Map();
   const finish=(fn,value)=>{args.signal.removeEventListener('abort',abort);for(const release of leases.values())release();leases.clear();this.runs.delete(id);fn(value);};
   this.runs.set(id,{args,leases,resolve:v=>finish(resolve,v),reject:e=>finish(reject,e)});args.signal.addEventListener('abort',abort,{once:true});
   try{this.worker.postMessage({type:'run',id,task:args.task,historyEvents:args.historyEvents,system:args.system,settings:args.settings()});if(args.signal.aborted)abort();}catch(error){this.runs.get(id)?.reject(error);}
  });
 }
 async receive(message){
  const run=this.runs.get(message.id);if(!run)return;const a=run.args;
  if(message.type==='result'){try{if(run.failure)throw run.failure;a.guard();run.resolve(message.value);}catch(e){run.reject(e);}return;}
  if(message.type==='error'){const error=Object.assign(Error(message.message),{name:message.name||'Error'});run.reject(run.failure||error);return;}
  if(message.type==='event'||message.type==='checkpoint'||message.type==='delta'){
   try{a.guard();}catch{return;}try{if(message.type==='event'){if(Number.isInteger(message.body?.step))a.task.steps=message.body.step;a.event(message.kind,message.body);}else if(message.type==='checkpoint')a.checkpoint(message.messages,message.count);else a.delta(message.text);}catch(error){run.failure=error;this.worker?.postMessage({type:'abort',id:message.id});}return;
  }
  if(message.type!=='rpc')return;
  try{
   let value;
   if(message.method==='resource_release'){run.leases.get(message.token)?.();run.leases.delete(message.token);this.worker?.postMessage({type:'rpc_result',id:message.id,rpcId:message.rpcId,value:true});return;}
   a.guard();
   if(message.method==='tool')value=await a.tools.execute(message.name,message.arguments,{task:a.task,guard:a.guard,signal:a.signal,ask:a.ask});
   else if(message.method==='resource_acquire'){const release=await a.acquireExternal();if(a.signal.aborted||!this.runs.has(message.id)){release();a.guard();throw Error('执行已结束');}const token=randomUUID();run.leases.set(token,release);value=token;}
   else if(message.method==='ask')value=await a.ask(message.kind,message.question);
   else if(message.method==='gateway')value=await a.gateway.next(message.messages,message.tools,a.signal,text=>this.worker?.postMessage({type:'rpc_delta',id:message.id,rpcId:message.rpcId,text}));
   else throw Error('未知执行器请求');
   a.guard();this.worker?.postMessage({type:'rpc_result',id:message.id,rpcId:message.rpcId,value});
  }catch(e){this.worker?.postMessage({type:'rpc_result',id:message.id,rpcId:message.rpcId,error:{name:e.name,message:e.message}});}
 }
 async close(){if(this.closed)return;this.closed=true;for(const run of this.runs.values())run.reject(Error('执行器已关闭'));this.runs.clear();await this.worker?.terminate();}
}
