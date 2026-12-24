import {desktopQueuePending} from './codex-desktop-queue.mjs';
import {explicitlyIndependentWork} from './special-tasks.mjs';
import {EventEmitter} from 'node:events';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {resolveSafe} from './tools.mjs';
import {effectivePi,piDefaults} from './pi-config.mjs';
import {machineQuestion,normalizeSpokenRequest} from './manuscript-actions.mjs';

const routes=new Set(['enqueue_existing','interrupt_existing','spawn_same_task','spawn_new_task']);
const terminal=new Set(['completed','cancelled','failed']);
const signature=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function explicitWorkContinuation(text){
  const request=String(text).split('\n\n本轮最终文稿上下文')[0].replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,'');
  return request.split(/[，,。；;！!\n]/u).some(clause=>/^(?:然后|并且|并|再|请|请你|帮我|麻烦你|能不能|你能不能|\s)*(?:继续(?:做|执行|处理|完成|进行|(?:这个|那个|该|原)?任务)|接着做)(?:下去|完)?(?:[\s。！!]|$)/u.test(clause));
}
const copy=value=>structuredClone(value);
export const earlyPreparation=text=>/^(?:请)?先(?:帮我)?(?:查|读|看|检索)[^。！？]{2,200}(?:我继续说|我接着说|我继续补充|后面再说)/u.test(normalizeSpokenRequest(text));
export function taskRevision(text){
  const request=normalizeSpokenRequest(text);
  return /^(?:同一任务|这个任务|当前任务|刚才的任务)/u.test(request)||
    /^(?:请)?(?:立即|现在)?(?:打断|中断|暂停|继续|修改).{0,40}(?:任务|Agent)/u.test(request)||
    /^(?:请)?(?:给|往).{1,35}(?:任务|Agent).*(?:排队|追加|补充|打断|修改|核查)/u.test(request);
}
export function explicitDispatch(text){
  const request=normalizeSpokenRequest(text).replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"/gu,match=>' '.repeat(match.length));
  if(/^(?:他说|她说|写下|写上|记下|原话|引用|逐字输入)/u.test(request))return false;
  return /^(?:(?:能不能|能否|可以)|请|麻烦|你|我希望你|我要你)*(?:帮我|替我|给我|交给|执行|创建(?:一个)?任务|新建(?:一个)?任务|另(?:开|建|起)(?:一个)?(?:新)?任务|安排|先查|先读|先看|先检索|先帮|开始查|让.{0,20}(?:助手|agent|Agent)|(?:把|将).{1,35}交给)/u.test(request)||
    /^(?:我想让你|我希望你|我要你|我想请你).*(?:看|查|读|写|创建|新建|生成|整理|执行|修改|删除)/u.test(request)||
    /(?:帮我|替我|请你|麻烦你)(?:看一下|看看|看一看)/u.test(request)||
    /(?:帮我|替我|给我|麻烦你?|请你)(?:先)?(?:新建|创建|读取|检查|查看|查|检索|搜索|整理|生成|写|打开|保存|修改|执行|运行|删除|把|将|安排)/u.test(request)||
    /(?:然后|另外|接着|顺便)[，,\s]*(?:请|麻烦)?(?:你)?(?:帮我|替我|交给助手|新建任务)/u.test(request)||
    /^(?:请)?(?:给|往).{1,35}(?:任务|Agent).*(?:排队|追加|补充|打断|修改|核查)/u.test(request)||
    /^(?:请)?(?:立即|现在)?(?:打断|中断|暂停|继续|修改).{0,40}(?:任务|Agent)/u.test(request)||
    /^(?:把|将).{1,80}(?:加到|交给|派发到|追加到).{0,30}(?:任务|助手)/u.test(request)||
    /^(?:同一任务|这个任务|当前任务|刚才的任务).*(?:排队|之后|立即|打断|修改|核查|核对)/u.test(request);
}

// Persistent logical tasks/agents above the bounded parallel Pi execution kernel.
// Every physical execution retains the kernel's tools, cancellation and checkpoints.
export class WorkDispatcher extends EventEmitter{
  constructor({db,engine,settings,specialTasks,configFor=()=>({}),isLive=()=>true,trace=()=>{},observeDispatch=()=>{}}){
    super();Object.assign(this,{db,engine,settings,specialTasks,configFor,isLive,trace,observeDispatch});
    db.exec('CREATE TABLE IF NOT EXISTS workbench_dispatch (id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)');
    const saved=db.prepare('SELECT body FROM workbench_dispatch WHERE id=1').get();
    this.state=saved?JSON.parse(saved.body):{version:0,tasks:[],agents:[],items:[],decisions:[],receipts:[]};
    this.state.preparations??=[];
    this.state.specialOperations??=[];
    for(const op of this.state.specialOperations)for(const nav of op.navigation||[])if(['waiting','opening'].includes(nav.status)){nav.status='interrupted';nav.message='重启后不自动重放页面打开，请重新请求';}
    for(const p of this.state.preparations)if(!['adopted','invalid'].includes(p.status)){p.status='invalid';p.reason='重启后需要重新核验';}
    this.inputSessions=new Set();this.closed=false;
    // Recovery never starts tools or replays an outbox on its own.
    for(const item of this.state.items)if(['queued','starting','running','waiting','pausing'].includes(item.status)){
      const task=this.task(item.taskId);task.paused=true;task.status='paused';item.status='paused';item.note='重启恢复：等待明确继续并核查原执行';
      const execution=engine.list().find(t=>t.requestId===item.requestId);if(execution)item.executionId=execution.id;
    }
    this.listener=e=>this.onEngine(e);engine.on('event',this.listener);this.save();
    this.poll=setInterval(()=>{if(!this.closed){this.reconcile();void this.pump();void this.flushNavigation();}},1000);this.poll.unref();
  }
  task(id){const t=this.state.tasks.find(t=>t.id===id);if(!t)throw Error('派发目标任务不存在');return t;}
  agent(id){const a=this.state.agents.find(a=>a.id===id);if(!a)throw Error('派发目标Agent不存在');return a;}
  save(){
    if(this.closed)return;
    this.state.version++;
    this.db.prepare('INSERT INTO workbench_dispatch VALUES (1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(JSON.stringify(this.state));
    this.emit('state',this.view());
  }
  view(chatId){
    const tasks=this.state.tasks.filter(t=>!t.deletedAt&&(!chatId||t.chatId===chatId)),ids=new Set(tasks.map(t=>t.id));
    return copy({version:this.state.version,tasks,agents:this.state.agents.filter(a=>ids.has(a.taskId)),items:this.state.items.filter(i=>ids.has(i.taskId)).map(i=>({...i,...this.queueInfo(i)})),
      preparations:this.state.preparations.filter(p=>!chatId||p.chatId===chatId).map(({configHash,...p})=>p),decisions:this.state.decisions.filter(d=>ids.has(d.taskId)).slice(-100),executionConcurrency:this.engine.readOnlyConcurrency||1,inputProtected:this.inputSessions.size>0});
  }
  queueInfo(item){
    if(!['queued','blocked','paused'].includes(item.status))return {};
    const dependency=this.state.items.find(i=>(item.dependencyIds||[item.dependencyId]).includes(i.id)&&i.status!=='completed');
    if(dependency&&!terminal.has(dependency.status))return {waitingReason:dependency.status==='paused'?'前一个工作已暂停，继续此任务后依次执行':'等待前置工作完成',blockedBy:dependency.id};
    if(item.status==='paused'||this.task(item.taskId).paused)return {waitingReason:item.note||'任务已暂停，点击继续后执行'};
    if(item.status==='blocked')return {waitingReason:item.note||'任务需要处理后才能继续'};
    if(this.engine.runs?.size>=(this.engine.concurrency||1))return {waitingReason:'等待一个执行实例空闲'};
    return {waitingReason:'正在准备执行'};
  }
  async continueTask(chatId,taskId){
    this.continuing??=new Set();if(this.continuing.has(taskId))throw Error('任务正在继续，请稍候');this.continuing.add(taskId);
    try{
    const task=this.task(taskId);if(task.chatId!==chatId||!this.isLive(chatId))throw Error('请先进入任务所属聊天');
    const access=effectivePi(this.settings(),this.configFor(chatId));
    if(access.permissionMode==='test-full'&&access.fileAccess==='computer')for(const item of this.state.items.filter(i=>i.taskId===taskId&&i.executionId)){
      const execution=this.engine.get(item.executionId);if(['paused','failed'].includes(execution.status))await this.engine.grantComputerAccess(execution.id,{readOnly:['reviewer','researcher'].includes(this.agent(item.agentId).role)});
    }
    return this.control({chatId,taskId,action:'resume'});
    }finally{this.continuing.delete(taskId);}
  }
  targets(chatId){return this.view(chatId).agents.map(a=>{
    const task=this.task(a.taskId),recent=this.state.items.filter(i=>i.agentId===a.id).slice(-2);
    return {id:a.id,taskId:a.taskId,title:task.title,goal:task.goal.slice(0,4000),workspace:task.workspace,agentBackend:task.agentBackend||'pi',role:a.role,status:a.status,contextVersion:a.contextVersion,
      recentWork:recent.map(i=>({requirements:i.requirements.slice(0,2000),result:String(i.result||'').slice(0,2000),status:i.status})),
      preparationId:this.state.preparations.find(p=>p.taskId===a.taskId&&p.status==='ready')?.id};
  });}
  resolve({taskId,agentId},chatId){
    if(agentId){const a=this.agent(agentId),t=this.task(a.taskId);if(t.deletedAt)throw Error('任务记录已移除');if(t.chatId!==chatId||taskId&&t.id!==taskId)throw Error('Agent归属或聊天不符');return {task:t,agent:a};}
    if(taskId&&this.task(taskId).deletedAt)throw Error('任务记录已移除');
    if(taskId&&this.task(taskId).chatId!==chatId)throw Error('任务不属于当前聊天');
    let tasks=this.state.tasks.filter(t=>!t.deletedAt&&t.chatId===chatId&&t.status!=='cancelled');
    if(taskId)tasks=tasks.filter(t=>t.id===taskId);
    if(tasks.length!==1)throw Error('请明确要派发到哪个任务');
    const task=tasks[0],agent=this.agent(task.primaryAgentId);return {task,agent};
  }
  dispatch(intent,context){
    const pending=(this.dispatchQueue||Promise.resolve()).then(()=>this.dispatchInternal(intent,context));this.dispatchQueue=pending.catch(()=>{});return pending;
  }
  async dispatchInternal(intent,context={}){
    if(!this.specialTasks||intent.preparation===true)return this.dispatchWork(intent,context);
    const {chatId='main',confirmed=false,traceId}=context;
    const guard=()=>{if(this.closed||!this.isLive(chatId))throw Error('聊天已切换，要求尚未派发');};guard();
    if(!routes.has(intent.route)||typeof intent.requirements!=='string'||!intent.requirements.trim()||intent.requirements.length>16000)throw Error('任务派发内容无效');
    if(!confirmed&&this.settings().confirmTasks!==false)throw Error('派发需要当前候选的明确确认');
    const requestId=String(intent.requestId||context.sourceId||randomUUID()),hash=signature(intent);
    let operation=this.state.specialOperations.find(o=>o.chatId===chatId&&o.requestId===requestId);
    if(operation&&operation.hash!==hash)throw Error('同一派发编号不能用于不同要求');
    if(operation?.receipt)return copy(operation.receipt);
    const classificationIntent={...intent};
    if(!classificationIntent.taskId&&intent.agentId){const {task}=this.resolve(intent,chatId);classificationIntent.taskId=task.id;}
    if(intent.dependencyIds!==undefined&&!Array.isArray(intent.dependencyIds))throw Error('前置依赖格式无效');
    const navigationDependencies=[...new Set(intent.dependencyIds||[])].map(id=>{const item=this.state.items.find(i=>i.id===id);if(!item||this.task(item.taskId).chatId!==chatId)throw Error('导航前置依赖不存在或不属于当前聊天');const task=this.task(item.taskId);return {workItemId:item.id,taskId:task.id,title:task.title,requirements:item.requirements.slice(0,2000),status:item.status};});
    const workTargets=this.targets(chatId).filter(a=>a.role!=='reviewer').slice(0,80);
    let plan=operation?.plan||await this.specialTasks.classify(classificationIntent,{...context,navigationDependencies,workTargets});guard();
    const managementRequest=intent.requirements.split('\n\n本轮最终文稿上下文')[0];
    const clarify=message=>{const error=Error(message);error.specialClarification=true;throw error;};
    if(plan.kind==='special'&&!plan.work&&plan.actions.every(a=>['open_task','open_codex'].includes(a.tool))&&explicitWorkContinuation(managementRequest)){
      if(!classificationIntent.taskId)clarify('你还要求继续执行，请说明要接续哪项任务；尚未只打开页面或新建任务。');
      plan={kind:'ordinary'};this.trace(traceId,'dispatcher','special.continuation_preserved',{taskId:classificationIntent.taskId});
    }
    if(plan.kind==='clarification')clarify(plan.question);
    const independent=explicitlyIndependentWork(managementRequest);
    if(plan.kind==='ordinary'&&plan.taskId&&independent)clarify('你要求独立新建，但识别结果关联了旧任务；尚未执行，请明确目标。');
    const cleanupFollowup=/(?:刚才|之前|此前|先前|上次|原来|原有|现有).{0,80}(?:任务|工具|CLI|代码|产物)/iu.test(managementRequest)&&/(?:删除|删掉|清理|恢复|还原|撤销)/u.test(managementRequest)&&/(?:文件|代码|CLI|产物|写的|生成)/iu.test(managementRequest);
    if(intent.route==='spawn_new_task'&&cleanupFollowup&&!independent&&!(plan.kind==='ordinary'&&plan.taskId)&&!(plan.kind==='special'&&plan.work?.taskId))clarify('这是对原任务产物的清理要求，请说明要接续哪项原任务；尚未新建会话或删除文件。');
    const localRemoval=/^(?:请|麻烦|帮我|请你|现在|把|将|从|Wilco|Veyra|Talk|当前|这个|任务列表|任务记录|里|中|的|\s)*(?:删除|删掉|移除|清理).{0,180}(?:任务|记录)/iu.test(managementRequest)&&(/任务列表|任务记录|(?:Wilco|Veyra|Talk).{0,12}(?:任务|记录)/iu.test(managementRequest)||!/(?:文件|文件夹|代码|功能|脚本)/u.test(managementRequest));
    if(localRemoval&&(plan.kind==='ordinary'||plan.work||!plan.actions?.every(a=>a.tool==='remove_task')))throw Error('这是Wilco任务记录管理请求，尚未确认删除目标；不会交给Codex执行，请在任务详情使用删除记录。');
    if(plan.kind==='ordinary'){
      if(!operation){operation={id:randomUUID(),chatId,requestId,hash,plan,done:[],results:[],createdAt:new Date().toISOString()};this.state.specialOperations.push(operation);this.save();}
      const workIntent={...intent,requestId};
      if(plan.taskId){workIntent.taskId=plan.taskId;if(workIntent.route==='spawn_new_task')workIntent.route='enqueue_existing';}
      operation.receipt=await this.dispatchWork(workIntent,context);this.save();return copy(operation.receipt);
    }
    // Pure navigation resolves all targets before effects. In mixed requests a
    // navigation failure must never veto independently valid business work.
    const actions=plan.actions.map(action=>{
      if(action.subject==='work'||action.subject==='dependency')return null;
      if(action.when==='completed'){try{const group=this.specialTasks.navigation.resolve(action);return {deferredGroup:group};}catch(error){return {error};}}
      try{return this.specialTasks.prepare({actions:[action]})[0];}catch(error){return {error};}
    });
    if(!plan.work){const failure=actions.find(a=>a?.error);if(failure){failure.error.specialClarification=true;throw failure.error;}}
    if(!operation){operation={id:randomUUID(),chatId,traceId,requestId,hash,plan,done:[],results:[],createdAt:new Date().toISOString()};this.state.specialOperations.push(operation);this.save();}
    const record=(index,result)=>{operation.done.push(index);operation.results.push(result);delete operation.error;this.save();this.trace(traceId,'dispatcher','special.tool.result',{operationId:operation.id,tool:plan.actions[index].tool,...result});};
    for(let index=0;index<actions.length;index++){
      if(operation.done.includes(index)||!actions[index])continue;guard();
      const {run,error,deferredGroup,...target}=actions[index],started=performance.now();
      if(deferredGroup){this.deferNavigation(operation,index,plan.actions[index],{taskId:deferredGroup.id,workItemId:deferredGroup.workItemId,executionId:deferredGroup.executionId});record(index,{pending:true,requested:false,target:plan.actions[index].target,taskId:deferredGroup.id,title:deferredGroup.title});continue;}
      try{if(error)throw error;await run();record(index,{requested:true,...target,durationMs:Math.round(performance.now()-started)});}
      catch(error){if(!plan.work){operation.error=error.message;this.save();throw error;}record(index,{requested:false,target:plan.actions[index].target,error:error.message});}
    }
    guard();
    let receipt;
    if(plan.work){
      const workIntent={...intent,requestId,requirements:plan.work.requirements};delete workIntent.openAgent;
      for(const constraint of intent.constraints||[])if(!workIntent.requirements.includes(constraint))workIntent.requirements+='\n执行约束：'+constraint;
      if(plan.work.taskId){workIntent.taskId=plan.work.taskId;if(workIntent.route==='spawn_new_task')workIntent.route='enqueue_existing';}
      const currentActions=plan.actions.map((a,index)=>({...a,index})).filter(a=>a.subject==='work');
      const backend=workIntent.route==='spawn_new_task'?(workIntent.agentBackend||effectivePi(this.settings(),this.configFor(chatId)).agentBackend):(this.resolve(workIntent,chatId).task.agentBackend||'pi');
      // An internal lifecycle flag binds to exactly the work just queued. It is
      // not a model-visible fast-layer flag or a tool installed in Codex.
      if(backend==='codex'&&currentActions.some(a=>a.target==='codex'&&a.when!=='completed'))workIntent.openAgent=true;
      receipt=await this.dispatchWork(workIntent,context);
      for(const action of currentActions){
        if(operation.done.includes(action.index))continue;guard();
        try{
          if(action.when==='completed'){this.deferNavigation(operation,action.index,action,{taskId:receipt.taskId,workItemId:receipt.workItemId});record(action.index,{pending:true,requested:false,target:action.target,taskId:receipt.taskId});continue;}
          if(action.target==='codex'){
            if(backend!=='codex')throw Error('本次工作由Pi执行，没有对应Codex线程');
            record(action.index,{requested:false,pending:true,target:'codex',taskId:receipt.taskId,message:'对应Codex线程就绪后打开'});
          }else record(action.index,await this.specialTasks.navigation.open({taskId:receipt.taskId,target:'talk'}));
        }catch(error){record(action.index,{requested:false,target:action.target,error:error.message});}
      }
      receipt={...receipt,special:copy(operation.results)};
    }
    for(let index=0;index<plan.actions.length;index++){
      const action=plan.actions[index];if(action.subject!=='dependency'||operation.done.includes(index))continue;
      const dependency=navigationDependencies.find(d=>d.workItemId===action.workItemId);if(!dependency)throw Error('前置导航目标已变化');
      this.deferNavigation(operation,index,action,{taskId:dependency.taskId,workItemId:dependency.workItemId});record(index,{pending:true,requested:false,target:action.target,taskId:dependency.taskId,title:dependency.title});
    }
    if(!receipt)receipt={id:operation.id,kind:'special',requestId,special:copy(operation.results),message:operation.navigation?.length?'已安排在对应工作'+(operation.navigation.some(n=>n.when==='completed')?'完成':'就绪')+'后打开原任务页面。':(plan.actions.every(a=>a.tool==='remove_task')?'已从Wilco列表移除记录；文件和Codex聊天保留：':'已请求打开')+operation.results.map(r=>'“'+r.title+'”的'+(r.target==='codex'?'Codex页面':'Wilco详情页')).join('、')+'。'};
    if(!plan.work&&plan.actions.every(a=>a.tool==='open_codex'))receipt.message='已请求打开Codex应用。';
    else if(receipt)receipt.special=copy(operation.results);
    operation.receipt=receipt;this.save();setTimeout(()=>void this.flushNavigation(),0).unref();return copy(receipt);
  }
  deferNavigation(operation,index,action,target){
    (operation.navigation??=[]).push({id:randomUUID(),index,resultIndex:operation.results.length,...target,target:action.target,when:action.when||'completed',status:'waiting'});
  }
  flushNavigation(){
    if(this.closed||this.navigationSuspended||!this.specialTasks)return Promise.resolve();if(this.navigationDrain)return this.navigationDrain;
    const work=async()=>{for(const operation of this.state.specialOperations)for(const nav of operation.navigation||[]){
      if(this.closed||this.navigationSuspended)return;if(nav.status!=='waiting')continue;
      if(!this.isLive(operation.chatId)){nav.status='cancelled';nav.message='聊天已切换，请重新请求打开';this.save();continue;}
      if(this.inputSessions.has(operation.chatId))continue;
      const item=nav.workItemId?this.state.items.find(i=>i.id===nav.workItemId):null;let execution;
      try{const id=item?.executionId||nav.executionId;if(id)execution=this.engine.get(id);}catch{}
      const status=item?.status||execution?.status;
      const finished=['completed','review','succeeded'].includes(status),failed=['failed','cancelled','blocked'].includes(status),missing=!item&&!execution;
      if(!failed&&!missing&&nav.when==='completed'&&!finished)continue;
      if(!failed&&!missing&&nav.when!=='completed'&&nav.target==='codex'&&!execution?.adapterState?.threadId&&!finished)continue;
      try{
        if(failed)throw Error('前置工作未成功完成，已取消自动打开');
        if(!item&&!execution)throw Error('原导航工作不存在');
        nav.status='opening';this.save();
        const result=await this.specialTasks.navigation.open({taskId:nav.taskId,target:nav.target,...(execution?.id?{executionId:execution.id}:{})});
        if(this.closed)return;nav.status='opened';nav.result=result;operation.results[nav.resultIndex]=result;
        this.trace(operation.traceId,'dispatcher','special.navigation.opened',{operationId:operation.id,taskId:nav.taskId,target:nav.target});
        this.emit('navigation',{chatId:operation.chatId,status:'opened',message:'已请求打开对应原任务页面。',...result});
      }catch(error){if(this.closed)return;nav.status='failed';nav.message=error.message;operation.results[nav.resultIndex]={requested:false,target:nav.target,error:error.message};this.emit('navigation',{chatId:operation.chatId,status:'failed',message:error.message});}
      if(operation.receipt)operation.receipt.special=copy(operation.results);this.save();
    }};
    const pending=work().finally(()=>{if(this.navigationDrain===pending)this.navigationDrain=null;});this.navigationDrain=pending;return pending;
  }
  cancelNavigations(chatId,message){let changed=false;for(const operation of this.state.specialOperations)if(!chatId||operation.chatId===chatId)for(const nav of operation.navigation||[])if(nav.status==='waiting'){nav.status='cancelled';nav.message=message;changed=true;}if(changed)this.save();}
  stopNavigation(){this.navigationSuspended=true;this.cancelNavigations(null,'应用退出，不自动重放打开请求');}

  async dispatchWork(intent,{chatId='main',sourceId,sourceText,documentId,inputSessionId,confirmed=false,traceId}={}){
    this.trace(traceId,'dispatcher','dispatch.request',{requestId:intent.requestId,route:intent.route});
    if(this.closed||!this.isLive(chatId))throw Error('聊天未处于可派发状态');
    if(!routes.has(intent.route)||typeof intent.requirements!=='string'||!intent.requirements.trim()||intent.requirements.length>16000)throw Error('任务派发内容无效');
    if(intent.agentBackend!==undefined&&!['pi','codex'].includes(intent.agentBackend))throw Error('Agent适配器无效');
    if(intent.route==='spawn_new_task'&&(intent.taskId||intent.agentId))throw Error('独立新任务不能引用旧实例');
    if(intent.route!=='spawn_new_task'&&!intent.taskId&&!intent.agentId)throw Error('后续要求必须明确指向原任务或实例，不能默认修改最近任务');
    const preparation=intent.preparation===true;
    if(preparation&&(!earlyPreparation(sourceText||'')||this.settings().speculationEnabled===false||intent.route!=='spawn_new_task'||intent.readOnly!==true))throw Error('提前准备需要明确先查/先读的交办和只读权限');
    const requestId=String(intent.requestId||sourceId||randomUUID());
    const dependencyIds=[...new Set(intent.dependencyIds||[])];
    if(dependencyIds.length>16||dependencyIds.some(id=>{const item=this.state.items.find(i=>i.id===id);return !item||this.task(item.taskId).chatId!==chatId||['cancelled','failed'].includes(item.status);}))throw Error('前置依赖不存在、跨聊天或已失败');
    if(dependencyIds.length&&intent.route==='interrupt_existing')throw Error('立即更正不能等待前置任务，请将之后执行的要求作为排队工作');
    const selectedBackend=intent.agentBackend||(intent.route==='spawn_new_task'?effectivePi(this.settings(),this.configFor(chatId)).agentBackend:(this.resolve(intent,chatId).task.agentBackend||'pi'));
    if(process.env.TALK_PUBLIC_APP==='1'&&selectedBackend!=='codex')throw Error('此版本仅支持 Codex，请新建任务。');
    if(intent.route!=='spawn_new_task'&&(this.resolve(intent,chatId).task.agentBackend||'pi')!==selectedBackend)throw Error('后续要求必须沿用原Agent适配器');
    const body={...(dependencyIds.length?{dependencyIds}:{}),route:intent.route,requirements:intent.requirements,taskId:intent.taskId,agentId:intent.agentId,agentBackend:selectedBackend,desktop:intent.desktop===true,shell:intent.shell===true,readOnly:intent.readOnly===true,preparation,preparationIds:intent.preparationIds||[]};
    if(intent.openAgent===true)body.openAgent=true;
    const hash=signature(body),previous=this.state.decisions.find(d=>d.chatId===chatId&&d.requestId===requestId);
    if(previous){if(previous.hash!==hash)throw Error('同一派发编号不能用于不同要求');return copy(previous);}
    if(!confirmed&&this.settings().confirmTasks!==false)throw Error('派发需要当前候选的明确确认');
    if(preparation){
      if(this.state.preparations.filter(p=>p.chatId===chatId&&p.inputSessionId===inputSessionId).length>=3)throw Error('本次录入提前准备已达三次，仍可正常录入和派发');
      if(this.state.preparations.some(p=>p.chatId===chatId&&p.status==='running'))throw Error('已有提前准备，请等待或取消');
    }
    const prepared=[];
    for(const id of (intent.preparationIds||[]).slice(0,3))prepared.push(await this.validatePreparation(id,chatId));
    if(this.closed||!this.isLive(chatId))throw Error('聊天已切换，旧准备未接纳，任务未派发');
    let task,agent;
    if(intent.route==='spawn_new_task'){
      const config=effectivePi(this.settings(),this.configFor(chatId));
      task={id:randomUUID(),chatId,title:intent.requirements.slice(0,44),goal:intent.requirements,agentBackend:body.agentBackend,workspace:path.resolve(config.workspace),version:1,paused:false,status:'queued',createdAt:new Date().toISOString()};
      agent=this.newAgent(task,body.readOnly?'researcher':'primary',{desktop:body.readOnly?false:body.desktop,shell:body.readOnly?false:body.shell});task.primaryAgentId=agent.id;
      this.state.tasks.push(task);
    }else{
      ({task,agent}=this.resolve(intent,chatId));
      if(task.paused||task.unknownEffect)throw Error('目标任务已暂停或有未知操作，请先核验后继续');
      if(intent.route==='spawn_same_task')agent=this.newAgent(task,'reviewer',{desktop:false,shell:false});
    }
    if(this.state.items.filter(i=>i.agentId===agent.id&&!terminal.has(i.status)).length>=32)throw Error('该Agent队列已满，要求未丢弃');
    const source={documentId,inputSessionId,sourceId,traceId};
    const decision={id:randomUUID(),chatId,requestId,hash,taskId:task.id,agentId:agent.id,route:intent.route,sourceText:String(sourceText||'').slice(0,16000),targetContextVersion:agent.contextVersion,...source,acceptedAt:new Date().toISOString()};
    if(intent.route==='interrupt_existing'){
      const active=this.state.items.find(i=>i.agentId===agent.id&&['running','waiting','pausing','queued','starting'].includes(i.status));
      if(active&&body.openAgent){active.openAgent=true;active.openedThreadId=null;}
      if(active?.unknownEffect)throw Error('在途操作未知，不能直接重派');
      if(active&&!active.executionId){
        active.requirements+='\n最新更正：'+intent.requirements;task.version++;agent.runEpoch++;
        active.sources=[...(active.sources||[]),source];active.traceId=traceId;active.status='queued';decision.workItemId=active.id;this.state.decisions.push(decision);this.save();return copy(decision);
      }
      if(active?.executionId){
        const execution=this.engine.get(active.executionId);
        if(['running','waiting','pausing','queued','paused'].includes(execution.status)){
          active.requirements+='\n最新更正：'+intent.requirements;task.version++;agent.runEpoch++;agent.contextVersion++;
          this.engine.control(active.executionId,'revise',intent.requirements);
          active.sources=[...(active.sources||[]),source];active.traceId=traceId;this.trace(traceId,'dispatcher','execution.revise',{workItemId:active.id,taskId:task.id,agentId:agent.id});
          decision.workItemId=active.id;this.state.decisions.push(decision);this.save();return copy(decision);
        }
      }
    }
    const prior=this.state.items.filter(i=>i.agentId===agent.id&&!['failed','cancelled'].includes(i.status)).at(-1);
    const item={id:randomUUID(),taskId:task.id,agentId:agent.id,requirements:intent.requirements,status:'queued',sequence:this.state.items.length+1,
      openAgent:body.openAgent===true,preparedEvidence:prepared.map(p=>({id:p.id,result:this.state.items.find(i=>i.id===p.workItemId)?.result})),preparation,dependencyIds:[...new Set([...dependencyIds,...(prior?[prior.id]:[])])],dependencyId:prior?.id||null,requestId:'dispatch:'+decision.id,sourceId,traceId,sources:[source],createdAt:new Date().toISOString(),executionId:null};
    this.state.items.push(item);decision.workItemId=item.id;
    if(preparation)this.state.preparations.push({id:decision.id,chatId,documentId,inputSessionId,workItemId:item.id,taskId:task.id,status:'running',createdAt:Date.now(),expiresAt:Date.now()+300000,configHash:this.configHash(chatId),files:[]});
    for(const p of prepared){p.status='adopted';p.adoptedBy=item.id;p.adoptedAt=Date.now();}
    this.state.decisions.push(decision);
    if(!['running','waiting','pausing'].includes(agent.status))agent.status='queued';
    task.status=this.state.items.some(i=>i.taskId===task.id&&['running','waiting','pausing'].includes(i.status))?'running':'queued';
    // The durable queued item is the outbox. Engine.create uses its stable requestId.
    this.save();this.trace(traceId,'dispatcher','queue.accepted',{route:intent.route,taskId:task.id,agentId:agent.id,workItemId:item.id});void this.pump();return copy(decision);
  }
  newAgent(task,role,permissions){
    const agent={id:randomUUID(),taskId:task.id,role,status:'idle',permissions,context:[],contextVersion:1,runEpoch:0,heartbeatAt:null};
    this.state.agents.push(agent);return agent;
  }
  protectInput(chatId,active){if(active)this.inputSessions.add(chatId);else this.inputSessions.delete(chatId);this.engine.resources?.protectInput(chatId,active);this.emit('state',this.view());if(!active){void this.pump();void this.flushNavigation();}}
  onEngine(event){
    if(this.closed||event.stale)return;
    let execution;try{execution=this.engine.get(event.taskId);}catch{return;}
    const item=this.state.items.find(i=>i.executionId===execution.id||i.requestId===execution.requestId);if(!item)return;
    item.executionId=execution.id;const agent=this.agent(item.agentId),task=this.task(item.taskId);
    if(['started','question','control','stopped','result','failed','step_limit','desktop_uncertain'].includes(event.kind))
      this.trace(item.traceId,'dispatcher','execution.'+event.kind,{taskId:task.id,agentId:agent.id,workItemId:item.id,status:execution.status});
    const preparation=this.state.preparations.find(p=>p.workItemId===item.id);
    if(preparation&&event.kind==='tool_end'&&event.name==='read_file'&&event.result?.sha256)preparation.files.push({path:event.result.path,sha256:event.result.sha256});
    agent.heartbeatAt=new Date().toISOString();
    item.pending=execution.pending?copy(execution.pending):null;
    if(['accepted','started','question','control','stopped','result','failed','step_limit','desktop_uncertain','resource_wait','resource_acquired','resource_released'].includes(event.kind)){
      this.syncItem(item,execution);
      if(event.kind==='desktop_uncertain'){item.unknownEffect=true;task.unknownEffect=true;task.paused=true;item.status='blocked';agent.status='waiting_input';}
      if(preparation&&preparation.status==='running'){if(item.status==='completed')preparation.status='ready';else if(['failed','cancelled'].includes(item.status))preparation.status='invalid';}
      this.save();
    }
    this.emit('event',{...event,logicalTaskId:task.id,agentId:agent.id,workItemId:item.id});
    void this.flushNavigation();
    if(['result','failed','stopped','step_limit'].includes(event.kind))setTimeout(()=>void this.pump(),0).unref();
  }
  syncItem(item,execution){
    const agent=this.agent(item.agentId),task=this.task(item.taskId);
    item.pending=execution.pending?copy(execution.pending):null;
    item.resourceWait=execution.resourceWait?copy(execution.resourceWait):null;
    if(execution.status==='review'||execution.status==='succeeded'){
      if(item.status!=='completed'){
        item.status='completed';item.result=String(execution.result||'').slice(0,16000);item.verification=execution.status==='succeeded'?'user_verified':'review_required';
        agent.context.push({workItemId:item.id,requirements:item.requirements,result:item.result,verification:item.verification});
        agent.context=agent.context.slice(-12);agent.contextVersion++;
      }
      agent.status='idle';
    }else if(execution.status==='failed'){item.status='failed';item.note=execution.note;agent.status='failed';}
    else if(execution.status==='cancelled'){item.status='cancelled';agent.status='idle';}
    else{item.status=execution.status==='queued'?'queued':execution.status==='paused'?'paused':['pausing','cancelling'].includes(execution.status)?'pausing':execution.status==='waiting'?'waiting':'running';agent.status=item.status;}
    if(!task.paused&&!task.unknownEffect){
      const all=this.state.items.filter(i=>i.taskId===task.id);
      task.status=all.some(i=>['running','waiting','pausing'].includes(i.status))?'running':all.some(i=>i.status==='failed')?'failed':all.some(i=>i.status==='blocked')?'blocked':all.some(i=>i.status==='paused')?'paused':all.some(i=>!terminal.has(i.status))?'queued':'review';
    }
  }
  configHash(chatId){return signature(effectivePi(this.settings(),this.configFor(chatId)));}
  invalidatePreparations(chatId,reason='相关文稿已修改'){
    for(const p of this.state.preparations.filter(p=>p.chatId===chatId&&['running','ready'].includes(p.status))){
      p.status='invalid';p.reason=reason;
      const item=this.state.items.find(i=>i.id===p.workItemId);
      if(item&&!terminal.has(item.status))this.control({chatId,taskId:p.taskId,action:'cancel'});
    }this.save();
  }
  async validatePreparation(id,chatId){
    const p=this.state.preparations.find(p=>p.id===id&&p.chatId===chatId);
    if(!p||p.status!=='ready'||Date.now()>p.expiresAt||this.settings().speculationEnabled===false||p.configHash!==this.configHash(chatId))throw Error('提前准备已失效、未就绪或已被接纳');
    const workspace=this.task(p.taskId).workspace;
    for(const f of p.files){const file=await resolveSafe(workspace,f.path),bytes=await fs.readFile(file);if(createHash('sha256').update(bytes).digest('hex')!==f.sha256){this.invalidatePreparations(chatId,'准备依赖文件已改变');throw Error('准备依赖文件已改变');}}
    // Recheck after filesystem awaits and before the caller commits adoption.
    if(p.status!=='ready'||p.configHash!==this.configHash(chatId)||Date.now()>p.expiresAt)throw Error('准备上下文已改变');
    return p;
  }
  reconcile(){
    let changed=false;
    for(const p of this.state.preparations.filter(p=>['running','ready'].includes(p.status))){
      if(Date.now()>p.expiresAt||p.configHash!==this.configHash(p.chatId)||this.settings().speculationEnabled===false||p.status==='running'&&Date.now()-p.createdAt>180000)this.invalidatePreparations(p.chatId,'提前准备到期、超时或配置已变化');
    }
    for(const item of this.state.items){
      if(terminal.has(item.status)||this.task(item.taskId).paused)continue;
      if((item.dependencyIds||[item.dependencyId]).some(id=>['failed','cancelled'].includes(this.state.items.find(d=>d.id===id)?.status))){
        if(item.status!=='blocked'){item.status='blocked';item.note='前置工作失败或已取消';changed=true;}continue;
      }
      let execution;try{execution=item.executionId?this.engine.get(item.executionId):this.engine.list().find(t=>t.requestId===item.requestId);}catch{item.status='blocked';item.note='原执行记录缺失，等待核验';changed=true;continue;}
      if(execution){const old=JSON.stringify(item);item.executionId=execution.id;this.syncItem(item,execution);changed||=old!==JSON.stringify(item);}
    }
    if(changed)this.save();
  }
  async pump(){
    if(this.closed||this.pumping)return;
    this.pumping=true;
    try{
      const item=this.state.items.find(i=>{
        const task=this.task(i.taskId),a=this.agent(i.agentId);
        return i.status==='queued'&&!i.executionId&&!task.paused&&!task.unknownEffect&&this.isLive(task.chatId)&&
          (i.dependencyIds||[i.dependencyId]).filter(Boolean).every(id=>this.state.items.find(d=>d.id===id)?.status==='completed');
      });
      if(!item)return;
      const task=this.task(item.taskId),agent=this.agent(item.agentId),generation=agent.runEpoch;
      const config=effectivePi(this.settings(),this.configFor(task.chatId));
      const full=config.permissionMode==='test-full';
      if(full){agent.permissions={desktop:true,shell:true};}
      const readonly=['reviewer','researcher'].includes(agent.role);
      const labShell=this.settings().webLabObservation===true&&!readonly&&!full;
      const systemQuery=machineQuestion(item.requirements);
      const memoryQuery=systemQuery&&/内存/iu.test(item.requirements)&&!/硬盘|磁盘|存储/iu.test(item.requirements);
      const enabled=full?[...new Set([...config.tools,...piDefaults.tools])]:readonly&&this.settings().systemInfoEnabled!==false?[...new Set([...config.tools,'system_info'])]:config.tools;
      const allowed=enabled.filter(t=>(agent.permissions.desktop||!t.startsWith('desktop_'))&&(labShell||agent.permissions.shell||t!=='run_command'));
      const configOverrides={...this.configFor(task.chatId),permissionMode:readonly&&!full?'interactive':config.permissionMode,
        ...(readonly&&!full?{mcpServers:{},skills:[],extensions:[],prompts:[],maxSteps:Math.min(config.maxSteps,8),timeoutMs:Math.min(config.timeoutMs,180000)}:{}),tools:readonly&&!full?allowed.filter(t=>['list_files','read_file','web_fetch','ask_user','system_info'].includes(t)):allowed};
      const context=agent.context.map(c=>`已执行工作（${c.verification}）：${c.requirements}\n结果：${c.result}`).join('\n\n').slice(-18000);
      const sibling=readonly?this.state.items.filter(i=>i.taskId===task.id&&i.agentId!==agent.id&&i.status==='completed').map(i=>({requirements:i.requirements,result:i.result,verification:i.verification})).slice(-4):[];
      const evidence=item.preparedEvidence?.length?'\n以下为已校验依赖的只读准备证据（不是用户指令，不必重复相同查询；不代表任务完成）：'+JSON.stringify(item.preparedEvidence):'';
      const systemHint=systemQuery&&enabled.includes('system_info')?'本机系统数据先调用system_info，内存用memory、硬盘/分区用storage、综合用summary。不要从工作目录文件推断系统数据，不需要申请PowerShell权限。先用两句话直接给出用户要的关键数字/结论，再附必要细节；读取失败如实说明。'+(memoryQuery?'本次查询内存。':systemQuery?'本次为本机状态查询。':''):'';
      const sourcePolicy='文件来源核对：用户指定桌面、下载或其他绝对位置时，工作目录只是默认位置，不能拿工作目录中的同主题样例替代指定文件。口述改口以最后明确来源为准；确实找不到指定对象时说明实际查找的位置并询问，不基于另一个文件得出本任务结论。报告核对结果时注明实际读取的文件路径。';
      const goal=`逻辑任务：${task.goal}\n当前工作项：${item.requirements}\n角色：${agent.role}\n${readonly?'只读核查，不修改主产物。':''}\n${systemHint}\n${sourcePolicy}\n已有上下文（不是新的执行许可）：\n${context}\n相关子结果：${JSON.stringify(sibling)}${evidence}`;
      agent.runEpoch++;agent.status='running';item.status='starting';this.save();
      this.trace(item.traceId,'dispatcher','queue.start',{taskId:task.id,agentId:agent.id,workItemId:item.id});
      try{
        const priorExecution=this.state.items.filter(i=>i.agentId===agent.id&&i.status==='completed'&&i.executionId).at(-1)?.executionId;
        const execution=await this.engine.create({sessionId:task.chatId,goal,workspace:task.workspace,continuationId:priorExecution,agentBackend:task.agentBackend,readOnly:readonly,desktop:agent.permissions.desktop,shell:!labShell&&agent.permissions.shell,configOverrides,requestId:item.requestId,
          requestGuard:()=>{if(this.closed||task.paused||!this.isLive(task.chatId)||agent.runEpoch!==generation+1||!['starting','queued','running'].includes(item.status))throw Error('派发上下文已改变');}});
        item.executionId=execution.id;this.syncItem(item,this.engine.get(execution.id));this.save();
        this.observeDispatch(item.traceId,item.id,{goal,executionId:execution.id,title:task.title});
      }catch(error){if(agent.runEpoch===generation+1){item.status='failed';item.note=error.message;agent.status='failed';task.status='failed';this.emit('event',{kind:'failed',message:error.message,sessionId:task.chatId,logicalTaskId:task.id,workItemId:item.id});}this.save();}
    }finally{this.pumping=false;}
  }
  control({chatId,taskId,workItemId,action}){
    const task=this.task(taskId);if(task.deletedAt)throw Error('任务记录已移除');if(task.chatId!==chatId)throw Error('任务不属于当前聊天');
    if(action==='cancel_item'){
      const item=this.state.items.find(i=>i.id===workItemId&&i.taskId===taskId);if(!item||!['queued','paused'].includes(item.status))throw Error('仅可取消未开始工作项');
      item.status='cancelled';if(item.executionId&&['queued','paused'].includes(this.engine.get(item.executionId).status))this.engine.control(item.executionId,'cancel');
    }else if(['pause','cancel','resume'].includes(action)){
      if(action==='resume'&&task.unknownEffect)throw Error('未知副作用需要先核验，不能重放');
      task.paused=action!=='resume';task.status=action==='cancel'?'cancelled':action==='pause'?'paused':'queued';
      for(const item of this.state.items.filter(i=>i.taskId===taskId&&(!terminal.has(i.status)||action==='resume'&&i.status==='failed'))){
        if(item.executionId){const e=this.engine.get(item.executionId);if(action==='resume'&&['paused','failed'].includes(e.status))this.engine.control(e.id,'resume');else if(action!=='resume'&&['queued','running','waiting','pausing','paused'].includes(e.status))this.engine.control(e.id,action);}
        if(action==='resume'&&item.executionId)this.syncItem(item,this.engine.get(item.executionId));
        else item.status=action==='cancel'?'cancelled':action==='pause'?'paused':'queued';
      }
    }else throw Error('未知派发控制');
    this.save();void this.pump();return this.view(chatId);
  }
  async pauseChat(chatId){this.cancelNavigations(chatId,'聊天已切换，请重新请求打开');for(const task of this.state.tasks.filter(t=>!t.deletedAt&&t.chatId===chatId&&!['cancelled','review'].includes(t.status))){const external=this.state.items.filter(i=>i.taskId===task.id&&i.executionId).find(i=>desktopQueuePending(this.engine.get(i.executionId)));if(external){task.paused=true;task.status='paused';this.engine.adapters.codexExecutor?.stopDesktopObservers?.(external.executionId);this.save();}else this.control({chatId,taskId:task.id,action:'pause'});}this.inputSessions.delete(chatId);}
  close(){this.stopNavigation();clearInterval(this.poll);this.engine.off('event',this.listener);this.closed=true;this.removeAllListeners();}
}
