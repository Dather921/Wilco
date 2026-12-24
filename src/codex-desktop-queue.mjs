import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

const pending=new Set(['submitting','queued','running']);
export const desktopQueuePending=task=>pending.has(task?.adapterState?.desktopQueue?.status);
// Durable queue submission works without acquiring a second writer. The desktop
// owns tools, permissions and approvals; Talk only submits and observes its input.
export async function runDesktopQueue({rpc,task,threadId,text,emit,signal,pollMs=1000}){
 const old=task.adapterState?.desktopQueue,existing=pending.has(old?.status);
 const state=existing?structuredClone(old):{clientId:'talk-'+task.id+'-'+createHash('sha256').update(text).digest('hex').slice(0,24),status:'submitting',userCount:task.messages.length};
 const save=(patch={})=>{Object.assign(state,patch);emit('adapter_state',{threadId,source:'desktop-queue',desktopQueue:structuredClone(state)});};
 const check=()=>signal.throwIfAborted();
 async function findTurn(){let cursor;for(let page=0;page<20;page++){
  check();const result=await rpc.request('thread/turns/list',{threadId,itemsView:'summary',limit:20,...(cursor?{cursor}:{})});check();
  const found=result.data?.find(t=>t.items?.some(i=>i.type==='userMessage'&&i.clientId===state.clientId));if(found)return found;
  if(!result.nextCursor)return null;cursor=result.nextCursor;
 }throw Error('原线程历史超过观察范围，未重复提交；请在Codex核对原消息');}
 async function queued(){let cursor;for(let page=0;page<20;page++){
  check();const result=await rpc.request('thread/queue/list',{threadId,limit:100,...(cursor?{cursor}:{})});check();const found=result.data?.find(q=>q.clientUserMessageId===state.clientId);if(found)return found;
  if(!result.nextCursor)return null;cursor=result.nextCursor;
 }throw Error('原线程队列超过观察范围，未重复提交');}
 check();let turn=await findTurn();let submission=turn?null:await queued();
 // An acknowledged or uncertain previous submission is never posted again.
 // Recovery reattaches by clientId, including after an ACK was lost.
 if(!turn&&!submission&&!existing){save();check();submission=(await rpc.request('thread/queue/add',{threadId,clientUserMessageId:state.clientId,input:[{type:'text',text}]})).queuedSubmission;check();save({status:'queued',queuedSubmissionId:submission?.id});}
 else if(submission)save({status:'queued',queuedSubmissionId:submission.id});
 else if(existing&&!turn){save();emit('adapter_queue_status',{phase:'等待Codex确认原提交，请勿重复发送'});}
 emit('adapter_ready',{mode:'desktop-queue',toolOwner:'codex-desktop',permissionOwner:'codex-desktop',controlOwner:'codex-desktop'});
 emit('adapter_queue_status',{phase:'等待Codex桌面接续原线程'});
 let lastTurn,seen=new Map();
 while(true){
  check();turn??=await findTurn();check();
  if(turn){
   if(lastTurn!==turn.id){lastTurn=turn.id;save({status:'running',turnId:turn.id});emit('adapter_turn',{turnId:turn.id,status:'running'});}
   for(const item of turn.items||[]){if(item.type!=='agentMessage')continue;const digest=createHash('sha256').update(item.text||'').digest('hex');if(seen.get(item.id)===digest)continue;seen.set(item.id,digest);emit('assistant',{message:item.text});}
   const final=[...(turn.items||[])].reverse().find(i=>i.type==='agentMessage'&&i.phase==='final_answer')||[...(turn.items||[])].reverse().find(i=>i.type==='agentMessage');
   const durableEnd=turn.completedAt!=null||(turn.status==='completed'&&Boolean(final?.text));
   if(durableEnd&&['completed','failed','interrupted'].includes(turn.status)){
    save({status:turn.status,userCount:state.userCount});emit('adapter_state',{threadId,turnId:turn.id,userCount:Math.max(state.userCount,task.messages.length),source:'desktop-queue',desktopQueue:structuredClone(state)});
    if(turn.status!=='completed')throw Error(turn.error?.message||'Codex桌面执行已'+(turn.status==='interrupted'?'中断':'失败'));
    return {result:final?.text||'Codex桌面已完成此轮，请打开原聊天核对结果'};
   }
  }
  turn=null;await delay(pollMs,undefined,{signal});
 }
}
