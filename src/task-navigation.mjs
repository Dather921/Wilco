import {taskHistory,taskGroups} from './task-history.mjs';

export function taskRecordName(group){
  const request=String(group.request||group.title).split('\n\n本轮最终文稿上下文')[0].trim();
  if(/^(?:请|帮我|请你|麻烦|现在|把|将|\s)*(?:删除|删掉|移除|清理)/u.test(request))return group.title;
  const named=/(?:名字叫|命名为|名为|名称(?:是|为))\s*[“「"『]([^”」"』]{1,80})[”」"』]/u.exec(request);
  if(named)return named[1];
  if(/^(?:完成(?:之)?后)?再?在\s*Codex\s*(?:里|中)?打开(?:这个|该)?任务(?:让我查看|给我看)?[。！!]*$/iu.test(request))return '在Codex里打开任务';
  return group.title;
}

// In-process capability shared by dispatch and UI buttons. No model, HTTP hop,
// command execution, execution slot, or task creation lives in this service.
export function createTaskNavigation({engine,dispatcher,sessions,options}){
  const groups=()=>taskGroups(taskHistory(engine,dispatcher,sessions));
  function resolve({query,taskId}={}){
    const all=groups();
    if(taskId){
      const group=all.find(g=>g.id===taskId||g.logicalTaskId===taskId||g.executions.some(e=>e.id===taskId||e.executionId===taskId));
      if(!group)throw Error('没有找到这项任务，请确认任务名称。');
      return group;
    }
    const name=String(query||'').trim().toLocaleLowerCase();
    if(!name)throw Error('请说明要打开哪一项任务。');
    const exact=all.filter(g=>g.title.toLocaleLowerCase()===name||taskRecordName(g).toLocaleLowerCase()===name);
    const matches=exact.length?exact:all.filter(g=>g.title.toLocaleLowerCase().includes(name));
    if(matches.length!==1)throw Error(matches.length?'找到多项任务，请说明完整名称：'+matches.slice(0,5).map(g=>g.title).join('；'):'没有找到“'+query+'”，请确认任务名称。');
    return matches[0];
  }
  function prepare(args){
    if(!args||Object.keys(args).some(k=>!['query','taskId','target','executionId'].includes(k))||!['talk','codex'].includes(args.target))throw Error('导航参数无效');
    const group=resolve(args);
    let execution;
    if(args.executionId){
      if(!group.executions.some(e=>e.executionId===args.executionId))throw Error('执行记录不属于这项任务');
      execution=engine.get(args.executionId);
    }else{
      execution=group.executionId?engine.get(group.executionId):null;
    }
    if(args.target==='talk'){
      if(!options.openTaskPage)throw Error('打开任务页面需要桌面版');
      return {taskId:group.id,title:group.title,target:'talk',run:()=>options.openTaskPage({id:group.id})};
    }
    if(execution?.agentBackend!=='codex'||!execution?.adapterState?.threadId)throw Error('此任务没有可打开的Codex线程');
    if(!options.openAgentThread)throw Error('打开Codex需要桌面版');
    const threadId=execution.adapterState.threadId;
    return {taskId:group.id,title:group.title,target:'codex',threadId,run:()=>options.openAgentThread({backend:'codex',threadId})};
  }
  function prepareRemoval(args){
    const group=resolve(args);
    if(group.sessionId!==sessions.activeId)throw Error('请进入任务所属上下文后删除记录');
    const logical=dispatcher.state.tasks.find(t=>'logical_'+t.id===group.id);
    const items=dispatcher.state.items.filter(i=>i.taskId===logical?.id);
    const executions=group.executions.filter(e=>e.executionId).map(e=>engine.get(e.executionId));
    const busy=new Set(['running','queued','starting','waiting','pausing','cancelling']);
    if(items.some(i=>busy.has(i.status))||executions.some(e=>busy.has(e.status)||engine.runs?.has(e.id)))throw Error('任务仍在执行，请先暂停或取消再删除记录');
    const run=()=>{
      if(group.sessionId!==sessions.activeId)throw Error('上下文已切换，未删除');
      if(items.some(i=>busy.has(i.status))||executions.some(e=>busy.has(e.status)||engine.runs?.has(e.id)))throw Error('任务仍在执行，请先暂停或取消再删除记录');
      const at=new Date().toISOString(),db=engine.store.db,previous=logical?{deletedAt:logical.deletedAt,paused:logical.paused}:null;
      db.exec('BEGIN IMMEDIATE');
      try{
        for(const execution of executions)db.prepare("UPDATE tasks SET body=json_set(body,'$.deletedAt',?) WHERE id=?").run(at,execution.id);
        if(logical){logical.deletedAt=at;logical.paused=true;dispatcher.save();}
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');if(logical){if(previous.deletedAt===undefined)delete logical.deletedAt;else logical.deletedAt=previous.deletedAt;logical.paused=previous.paused;}throw error;}
      for(const execution of executions)execution.deletedAt=at;
      for(const op of dispatcher.state.specialOperations||[])for(const nav of op.navigation||[])if(nav.taskId===logical?.id&&nav.status==='waiting')nav.status='cancelled';
      dispatcher.save();engine.emit('tasks',engine.list());
    };
    return {taskId:group.id,title:group.title,target:'talk',removed:true,run};
  }
  async function open(args){const {run,...receipt}=prepare(args);await run();return {requested:true,...receipt};}
  function prepareCodexApp(){if(!options.openCodexApp)throw Error('打开Codex应用需要桌面版');return {title:'Codex',target:'codex',application:'codex',run:()=>options.openCodexApp()};}
  return {groups,resolve,prepare,open,prepareRemoval,prepareCodexApp};
}
