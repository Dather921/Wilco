import packageInfo from '../package.json' with {type:'json'};
import {createHash} from 'node:crypto';
import {windowsCodexCli} from './codex-install.cjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {runDesktopQueue,desktopQueuePending} from './codex-desktop-queue.mjs';
import {CodexRpc} from './codex-rpc.mjs';
import {effectivePi,piSkillPolicy} from './pi-config.mjs';
import {toolDefinitions} from './tools.mjs';
import {mcpTools,skillReader} from './pi-resources.mjs';
import {validateToolArguments} from '@earendil-works/pi-ai';

const signature=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const abortError=()=>new DOMException('Codex执行已停止','AbortError');
export async function resolveCodexExecutable(configured=''){
  const command=configured.trim() || process.env.CODEX_CLI_PATH?.trim() || 'codex';
  if(process.platform==='win32' && /^codex(?:\.exe)?$/iu.test(command))return windowsCodexCli();
  return command;
}

export function codexTaskPolicy(task,config){
  // Missing historical snapshot fields retain the pre-selector inherited policy.
  const mode=task.readOnly?'read-only':Object.hasOwn(task.configSnapshot||{},'codexTaskMode')?config.codexTaskMode:'inherit';
  if(mode==='full-access')return {mode,approvalPolicy:'never',sandbox:'danger-full-access',sandboxPolicy:{type:'dangerFullAccess'}};
  if(mode==='workspace-write'||mode==='auto-review')return {mode,approvalsReviewer:mode==='auto-review'?'auto_review':'user',approvalPolicy:'on-request',sandbox:'workspace-write',sandboxPolicy:{type:'workspaceWrite',writableRoots:[task.workspace],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}};
  if(mode==='read-only')return {mode,approvalPolicy:'never',sandbox:'read-only',sandboxPolicy:{type:'readOnly',networkAccess:false}};
  return {mode};
}

export class CodexExecutor {
  constructor({command,args=['app-server','--stdio']}={}){Object.assign(this,{command,args});this.active=new Set();this.desktopObservers=new Map();}
  async warm(){if(this.closed)throw Error('Codex适配器已关闭');}
  async run(a){
    await this.warm();a.guard();a.signal.throwIfAborted();
    const started=performance.now(),config=effectivePi(a.settings()),task=a.task;
    const legacy=task.adapterState?.threadId&&!task.adapterState.mode;
    const native=(legacy?'managed':config.codexMode)!=='managed';
    const policy=codexTaskPolicy(task,config);
    if(!native&&config.extensions.some(x=>x.enabled))throw Error('托管模式暂不执行Pi专用扩展，请选择Pi或关闭此任务的扩展');
    const controller=new AbortController(),signal=AbortSignal.any([a.signal,controller.signal]);
    const guard=()=>{a.guard();signal.throwIfAborted();};
    const emit=(kind,body={})=>{guard();a.event(kind,{...body,backend:'codex'});};
    if(task.workspace){
      const directory=await fs.stat(task.workspace).catch(()=>null);
      if(!directory?.isDirectory())throw Error('无法打开此任务的工作目录。请检查原文件夹是否存在并且可以访问。');
    }
    const command=await resolveCodexExecutable(this.command||config.codexExecutable);
    guard();
    const rpc=new CodexRpc(command,this.args,{cwd:task.workspace});this.active.add(rpc);
    let delegated=false;let threadId,turnId,done=false,lastReply='',toolCount=0,limit=false,resources;
    const calls=new Map();
    let resolve,reject;const completion=new Promise((r,j)=>{resolve=r;reject=j;});completion.catch(()=>{});
    const timer=setTimeout(()=>controller.abort(new DOMException('Codex任务本轮超时，可从检查点继续','TimeoutError')),config.timeoutMs);
    let questionQueue=Promise.resolve();
    const ask=(kind,question)=>{
      const pending=questionQueue.then(()=>{guard();return a.ask(kind,question,signal,native?{forcePrompt:true,returnDenial:true}:undefined);});
      questionQueue=pending.catch(()=>{});return pending;
    };
    const abort=()=>{if(done)return;reject(signal.reason||abortError());if(!delegated&&threadId&&turnId)void rpc.request('turn/interrupt',{threadId,turnId}).catch(()=>{});};
    signal.addEventListener('abort',abort,{once:true});
    rpc.on('failure',error=>{if(!done)reject(error);});
    rpc.on('diagnostic',data=>{if(!signal.aborted&&!done)a.event('adapter_diagnostic',{...data,backend:'codex'});});
    const definitions=native?[]:toolDefinitions(task.permissions.desktop).filter(t=>config.tools.includes(t.function.name));
    const hostTools=new Map(definitions.map(d=>[d.function.name,{name:d.function.name,description:d.function.description,parameters:d.function.parameters,execute:async(id,args)=>{
      guard();task.steps++;emit('tool_start',{callId:id,name:d.function.name,arguments:JSON.stringify(args),step:task.steps});
      const start=performance.now();let value;
      try{value=await a.tools.execute(d.function.name,args,{task,guard,signal,ask});}
      catch(error){guard();value={error:error.message};}
      guard();const {image,...receipt}=value||{};emit('tool_end',{callId:id,name:d.function.name,result:receipt,step:task.steps,elapsedMs:Math.round(performance.now()-start)});
      return {content:[{type:'text',text:JSON.stringify(receipt)},...(image?[{type:'image',url:image}]:[])],isError:Boolean(receipt.error)};
    }}]));
    const responseContent=result=>(result.content||[]).filter(c=>c.type==='text'||c.type==='image').map(c=>c.type==='text'?{type:'inputText',text:c.text}:{type:'inputImage',imageUrl:c.url||'data:'+c.mimeType+';base64,'+c.data});
    rpc.on('request',message=>{void (async()=>{
      guard();const p=message.params||{};
      if(p.threadId!==threadId||turnId&&p.turnId&&p.turnId!==turnId)throw Error('Codex工具请求不属于当前执行轮');
      if(message.method==='item/tool/call'){
        if(native)throw Error('当前Codex使用原生工具模式，Wilco动态工具未启用');
        const name=p.tool?.replace(/^talk_/,'');const tool=p.tool===('talk_'+name)&&hostTools.get(name);
        if(!tool)throw Error('Codex请求了未授权的工具');
        if(typeof p.callId!=='string'||!p.callId)throw Error('Codex工具请求缺少调用编号');
        const args=validateToolArguments(tool,{name,arguments:p.arguments});
        const callSignature=signature({name,arguments:args}),existing=calls.get(p.callId);
        if(existing&&existing.signature!==callSignature)throw Error('Codex重复工具编号使用了不同参数');
        if(!existing&&++toolCount>config.maxSteps){limit=true;controller.abort(abortError());return;}
        if(!existing)calls.set(p.callId,{signature:callSignature,promise:tool.execute(p.callId,args,signal)});
        const result=await calls.get(p.callId).promise;guard();rpc.respond(message.id,{success:!result.isError,contentItems:responseContent(result)});return;
      }
      if(message.method==='item/tool/requestUserInput'){
        const answers={};for(const q of p.questions||[]){const text=await ask('question',q.question);guard();answers[q.id]={answers:[String(text)]};}rpc.respond(message.id,{answers});return;
      }
      if(['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(message.method)){
        if(!native){rpc.respond(message.id,{decision:'decline'});return;}
        const detail=p.command||p.reason||p.grantRoot||'Codex请求执行原生操作';
        const allowed=await ask('approval',`Codex 请求批准原生操作：${String(detail).slice(0,1200)}`);
        rpc.respond(message.id,{decision:allowed===true?'accept':'decline'});return;
      }
      if(message.method==='item/permissions/requestApproval'){
        const allowed=native&&await ask('approval',`Codex 请求临时权限：${p.reason||''}\n${JSON.stringify(p.permissions)}`);guard();
        rpc.respond(message.id,{permissions:allowed?p.permissions:{},scope:'turn'});return;
      }
      rpc.reject(message.id,'Wilco未适配此Codex请求：'+message.method);
    })().catch(error=>{if(!done&&!signal.aborted){rpc.reject(message.id,error.message);a.event('adapter_error',{backend:'codex',message:error.message});}});});
    rpc.on('notification',({method,params:p={}})=>{
      if(signal.aborted||done||p.threadId&&p.threadId!==threadId)return;
      try{
        if(method==='turn/started'){turnId=p.turn?.id||turnId;emit('adapter_turn',{turnId,status:'running'});}
        if(method==='item/agentMessage/delta')a.delta(p.delta||'');
        if(method==='item/completed'&&p.item?.type==='agentMessage'){lastReply=p.item.text||lastReply;emit('assistant',{message:lastReply});}
        if(method==='turn/plan/updated')emit('task_plan',{plan:p.plan,explanation:p.explanation});
        if(method==='thread/tokenUsage/updated')emit('adapter_usage',{usage:p.tokenUsage});
        if(native&&['item/started','item/completed'].includes(method)&&p.item?.type!=='agentMessage'){
          const item=p.item;
          if(['commandExecution','fileChange','mcpToolCall','webSearch','dynamicToolCall'].includes(item?.type)){
            const observed={id:item.id,type:item.type,status:item.status,command:item.command,server:item.server,tool:item.tool,exitCode:item.exitCode,output:item.aggregatedOutput?.slice(-16000),changes:item.changes?.map(c=>({path:c.path,kind:c.kind})),error:item.error};
            if(method==='item/started')task.steps++;
            emit('adapter_native_item',{stage:method==='item/started'?'started':'completed',item:observed});
          }
        }
        if(method==='error')emit('adapter_error',{message:p.error?.message||p.message||'Codex错误',willRetry:p.willRetry});
        if(method==='turn/completed'){
          done=true;const turn=p.turn;
          if(turn?.status==='completed')resolve({result:lastReply||'Codex未提供结果说明'});
          else reject(turn?.status==='interrupted'?abortError():Error(turn?.error?.message||'Codex任务失败'));
        }
      }catch(error){reject(error);}
    });
    try{
      const withExternal=async operation=>{const release=await a.acquireExternal?.();try{guard();return await operation();}finally{release?.();}};
      if(!native){
        resources=await mcpTools(config,{signal,guard,ask,event:emit,withExternal,log:()=>emit('adapter_diagnostic',{reason:'mcp_log'})});
        for(const tool of resources.tools)hostTools.set(tool.name,tool);
        if(config.skills.some(s=>s.enabled)){
          const {loadSkills}=await import('@earendil-works/pi-coding-agent');
          const loaded=loadSkills({cwd:task.workspace,agentDir:path.join(task.workspace,'.talk-unused'),skillPaths:config.skills.filter(s=>s.enabled).map(s=>s.path),includeDefaults:false});
          if(loaded.diagnostics.some(d=>d.type==='error'))throw Error('Codex任务的技能加载失败');
          if(loaded.skills.length)hostTools.set('load_skill',skillReader(loaded.skills,emit,guard));
        }
      }
      const toolSchema=[...hostTools.values()].map(t=>({type:'function',name:'talk_'+t.name,description:t.description,inputSchema:t.parameters}));
      const identity={workspace:task.workspace,tools:toolSchema,permission:native?{readOnly:task.readOnly===true}:task.permissions,model:config.codexModel,executable:config.codexExecutable};
      if(native&&Object.hasOwn(task.configSnapshot||{},'codexTaskMode'))identity.codexTaskMode=policy.mode;
      const fingerprint=signature({...identity,mode:native?'native':'managed'});
      const legacyFingerprint=!native?signature(identity):null;
      if(task.adapterState?.fingerprint&&task.adapterState.fingerprint!==fingerprint&&!(legacy&&task.adapterState.fingerprint===legacyFingerprint))throw Error('Codex任务工具模式或配置已变化，不能静默复用原线程');
      await Promise.race([rpc.request('initialize',{clientInfo:{name:'wilco',title:packageInfo.productName,version:packageInfo.version},capabilities:{experimentalApi:true}}),completion]);guard();
      rpc.notify('initialized');
      const common={cwd:task.workspace,...(config.codexModel?{model:config.codexModel}:{})};
      if(!native){
        const inherited=await Promise.race([rpc.request('config/read',{includeLayers:false}),completion]);guard();
        common.approvalPolicy='never';common.sandbox='read-only';
        common.config={mcp_servers:Object.fromEntries(Object.keys(inherited?.config?.mcp_servers||{}).map(k=>[k,{enabled:false}])),notify:[],web_search:'disabled','features.shell_tool':false,'features.plugins':false,'features.apps':false,'features.multi_agent':false,'features.multi_agent_v2':false,'features.code_mode':false,'features.code_mode_only':false};
        common.developerInstructions=[a.system,piSkillPolicy,'实际操作必须用talk_前缀工具。',...await Promise.all(config.prompts.filter(p=>p.enabled).map(p=>fs.readFile(p.path,'utf8')))].join('\n');
      }else {if(policy.mode!=='inherit'){common.sandbox=policy.sandbox;common.approvalPolicy=policy.approvalPolicy;
        if(policy.approvalsReviewer)common.approvalsReviewer=policy.approvalsReviewer;}}
      const prior=task.adapterState?.threadId;
      const newInput=prior?(task.messages||[]).slice(task.adapterState?.userCount||0):task.messages;
      const inputText=(newInput||[]).filter(m=>m.role==='user').map(m=>m.content).join('\n\n')||(prior?'继续原任务；先核查上一轮已有操作与结果，禁止盲目重放。':task.goal);
      const desktop=async()=>{
        if(!native||task.readOnly||!['full-access','inherit'].includes(policy.mode))throw Error('原线程由Codex桌面占用；本次受限权限不能交给桌面执行，请先在Codex结束该线程的占用');
        delegated=true;threadId=prior;this.desktopObservers.set(task.id,controller);
        try{return await runDesktopQueue({rpc,task,threadId:prior,text:inputText,emit,signal});}catch(error){if(/unknown method|method not found/iu.test(error.message))throw Error('当前Codex版本不支持桌面队列接续；原任务保留，没有新开线程或重复发送。');throw error;}finally{this.desktopObservers.delete(task.id);}
      };
      if(prior&&desktopQueuePending(task))return await desktop();
      let response;
      try{response=await Promise.race([rpc.request(prior?'thread/resume':'thread/start',prior?{...common,threadId:prior,excludeTurns:true}:{...common,...(native?{}:{dynamicTools:toolSchema,experimentalRawEvents:false})}),completion]);}catch(error){if(prior&&/already has an active writer/iu.test(error.message))return await desktop();throw error;}guard();
      threadId=response?.thread?.id;if(!threadId)throw Error('Codex没有返回线程ID');
      emit('adapter_state',{threadId,fingerprint,mode:native?'native':'managed',source:'app-server'});
      emit('adapter_ready',{mode:native?'native':'managed',tools:native?null:[...hostTools.keys()],toolOwner:native?'codex':'talk',approvalPolicy:response.approvalPolicy,approvalsReviewer:response.approvalsReviewer,sandbox:response.sandbox,instructionSources:response.instructionSources||[],model:response.model||null,userModel:config.codexModel||'Codex本地配置'});
      emit('executor_ready',{elapsedMs:Math.round(performance.now()-started)});
      const input=prior?(task.messages||[]).slice(task.adapterState?.userCount||0):task.messages;
      const turn=await Promise.race([rpc.request('turn/start',{threadId,input:[{type:'text',text:(input||[]).filter(m=>m.role==='user').map(m=>m.content).join('\n\n')||(prior?'继续原任务；先核查上一轮已有操作与结果，禁止盲目重放。':task.goal)}],...(native?(policy.sandboxPolicy?{sandboxPolicy:policy.sandboxPolicy,approvalPolicy:policy.approvalPolicy,approvalsReviewer:policy.approvalsReviewer}:{}):{sandboxPolicy:{type:'readOnly',networkAccess:false}})}),completion]);guard();
      turnId=turn?.turn?.id||turnId;emit('adapter_state',{threadId,turnId,fingerprint,mode:native?'native':'managed',userCount:task.messages.length,source:'app-server'});
      return await completion;
    }catch(error){if(limit)return {limit:true,limitKind:'tool_calls'};if(a.signal.aborted)throw abortError();throw error;}
    finally{
      clearTimeout(timer);done=true;signal.removeEventListener('abort',abort);
      await rpc.close();this.active.delete(rpc);await resources?.close();
    }
  }
  stopDesktopObservers(taskId){for(const [id,controller] of this.desktopObservers)if(!taskId||id===taskId)controller.abort(new DOMException('Wilco已停止跟踪，原Codex桌面工作仍可继续','AbortError'));}
  async close(){this.closed=true;this.stopDesktopObservers();await Promise.allSettled([...this.active].map(rpc=>rpc.close()));}
}
