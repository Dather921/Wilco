import {parentPort} from 'node:worker_threads';
import {runPi} from './pi-runner.mjs';
const runs=new Map(),pending=new Map();let next=0;
parentPort.on('message',async message=>{
 if(message.type==='rpc_delta'){const p=pending.get(message.rpcId);if(p?.runId===message.id)p.onDelta?.(message.text);return;}
 if(message.type==='rpc_result'){const p=pending.get(message.rpcId);if(!p||p.runId!==message.id)return;pending.delete(message.rpcId);if(message.error)p.reject(Object.assign(Error(message.error.message),{name:message.error.name}));else p.resolve(message.value);return;}
 if(message.type==='abort'){runs.get(message.id)?.controller.abort();for(const [id,p]of pending)if(p.runId===message.id){p.reject(new DOMException('执行已停止','AbortError'));pending.delete(id);}return;}
 if(message.type!=='run')return;
 if(runs.has(message.id)||runs.size>=4){parentPort.postMessage({type:'error',id:message.id,message:'执行器已达到四个运行实例上限'});return;}
 const controller=new AbortController();runs.set(message.id,{controller});const guard=()=>controller.signal.throwIfAborted();
 const emit=body=>parentPort.postMessage({...body,id:message.id});
 const request=(body,onDelta)=>{const rpcId=++next;return new Promise((resolve,reject)=>{pending.set(rpcId,{runId:message.id,resolve,reject,onDelta});emit({type:'rpc',rpcId,...body});});};
 try{
  const result=await runPi({task:message.task,historyEvents:message.historyEvents,system:message.system,settings:()=>message.settings,signal:controller.signal,guard,
   gateway:{next:(messages,tools,_signal,onDelta)=>request({method:'gateway',messages,tools},onDelta)},
   tools:{execute:(name,args)=>request({method:'tool',name,arguments:args})},acquireExternal:async()=>{const token=await request({method:'resource_acquire'});return ()=>request({method:'resource_release',token});},ask:(kind,question)=>request({method:'ask',kind,question}),
   event:(kind,body)=>emit({type:'event',kind,body}),delta:text=>emit({type:'delta',text}),checkpoint:(messages,count)=>emit({type:'checkpoint',messages,count})});
  guard();emit({type:'result',value:result});
 }catch(e){emit({type:'error',name:e.name,message:e.message});}finally{runs.delete(message.id);for(const [id,p]of pending)if(p.runId===message.id){p.reject(new DOMException('执行已结束','AbortError'));pending.delete(id);}}
});
parentPort.postMessage({type:'ready'});
