// Read-only projection of durable work items and pre-workbench executions.
export function taskHistory(engine,dispatcher,sessions) {
  const executions=engine.list(),byId=new Map(executions.map(task=>[task.id,task])),byRequest=new Map(executions.map(task=>[task.requestId,task]));
  const linked=new Set(),chats=new Map(sessions.list().map(chat=>[chat.id,chat.title]));
  const tasks=new Map(dispatcher.state.tasks.map(task=>[task.id,task]));
  const visibleItems=dispatcher.state.items.filter(item=>!tasks.get(item.taskId)?.deletedAt);
  const records=visibleItems.map(item=>{
    const logical=tasks.get(item.taskId),execution=byId.get(item.executionId)||byRequest.get(item.requestId);
    if(execution)linked.add(execution.id);
    return {id:'work_'+item.id,workItemId:item.id,logicalTaskId:item.taskId,executionId:execution?.id||null,
      sessionId:logical?.chatId||'main',title:item.requirements.slice(0,100),request:item.requirements,
      status:execution?.status||item.status,result:execution?.result||item.result||'',note:execution?.note||item.note||'',
      pending:execution?.pending||item.pending||null,phase:execution?.phase||null,createdAt:item.createdAt,
      updatedAt:execution?.updatedAt||item.createdAt,source:'voice',agentId:item.agentId,
      sources:item.sources||[],
      route:dispatcher.state.decisions.find(decision=>decision.workItemId===item.id)?.route||null};
  });
  for(const execution of executions)if(!execution.deletedAt&&!linked.has(execution.id)&&!dispatcher.state.items.some(i=>i.executionId===execution.id&&tasks.get(i.taskId)?.deletedAt))records.push({id:'exec_'+execution.id,executionId:execution.id,sessionId:execution.sessionId||'main',
    title:execution.title||execution.goal.slice(0,100),request:execution.goal,status:execution.status,result:execution.result||'',note:execution.note||'',
    pending:execution.pending||null,phase:execution.phase||null,createdAt:execution.createdAt,updatedAt:execution.updatedAt,source:'workspace'});
  return records.map(record=>({...record,chatTitle:chats.get(record.sessionId)||record.sessionId})).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||a.id.localeCompare(b.id));
}

export function taskGroups(records) {
  const groups=new Map();
  for(const record of records){const key=record.logicalTaskId?'logical_'+record.logicalTaskId:record.id;
    if(!groups.has(key))groups.set(key,[]);groups.get(key).push(record);}
  return [...groups].map(([id,items])=>{
    items.sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
    const active=items.filter(item=>['waiting','running','starting','pausing','queued','cancelling'].includes(item.status));
    const latest=active.find(item=>item.pending)||active.find(item=>['running','starting','pausing','cancelling'].includes(item.status))||active[0]||items.at(-1);
    return {...latest,id,title:items[0].title,createdAt:items[0].createdAt,updatedAt:items.at(-1).updatedAt,
      result:latest.result||'',previousResult:latest.result?'':[...items].reverse().find(item=>item.result)?.result||'',
      sources:items.flatMap(item=>item.sources||[]).filter((source,i,all)=>source.documentId&&all.findIndex(other=>other.documentId===source.documentId)===i),
      executions:items,attempts:items.length};
  }).sort((a,b)=>(b.updatedAt||b.createdAt).localeCompare(a.updatedAt||a.createdAt)||a.id.localeCompare(b.id));
}

export function historyPage(records,query) {
  const text=(query.get('q')||'').trim().toLocaleLowerCase().slice(0,200),status=query.get('status')||'all';
  const active=new Set(['queued','starting','running','waiting','pausing','cancelling']);
  const done=new Set(['review','succeeded','completed','cancelled']);
  const filtered=records.filter(record=>(!text||[record.title,record.request,record.result,record.chatTitle].some(value=>value?.toLocaleLowerCase().includes(text)))&&
    (status==='all'||status==='active'&&active.has(record.status)||status==='done'&&done.has(record.status)||status==='attention'&&['failed','paused','blocked','waiting'].includes(record.status)||status===record.status));
  const offset=Math.max(0,Math.min(Number(query.get('offset'))||0,records.length)),limit=50;
  return {total:filtered.length,next:offset+limit<filtered.length?offset+limit:null,
    items:filtered.slice(offset,offset+limit).map(({request,result,pending,note,...record})=>({...record,excerpt:(result||note||request).slice(0,180),needsAnswer:Boolean(pending)}))};
}
