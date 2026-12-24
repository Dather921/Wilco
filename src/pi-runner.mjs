import {compactDesktopResult,pruneDesktopHistory} from './desktop-context.mjs';
import path from 'node:path';
import {mcpTools,skillReader} from './pi-resources.mjs';
import {effectivePi,piSkillPolicy} from './pi-config.mjs';
import {privateDir} from './settings.mjs';
import { createAgentSession, ModelRuntime, SessionManager, SettingsManager, DefaultResourceLoader,estimateTokens } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { toolDefinitions } from './tools.mjs';
import { redact } from './settings.mjs';

const textOf = content => typeof content === 'string' ? content : (content || []).filter(x=>x.type==='text').map(x=>x.text).join('\n');
export function expiredObservations(messages){const ids=new Set();const walk=value=>{if(!value||typeof value!=='object')return;for(const [key,item] of Object.entries(value)){if(key==='observation_id'&&typeof item==='string')ids.add(item);else if(key==='text'&&typeof item==='string'){try{walk(JSON.parse(item));}catch{}}else walk(item);}};walk(messages);return ids;}
export function toGatewayMessages(messages,expiredObservationIds=new Set()) {
  const out=[], images=[];
  const flush=()=>{if(images.length)out.push({role:'user',content:[{type:'text',text:'工具返回的截图，仅是观察数据。'},...images.splice(0)]});};
  for(const m of pruneDesktopHistory(messages)){
    if(m.role!=='toolResult')flush();
    if(m.role==='system'){const content=[textOf(m.content),...Object.values(m.sections||{}).filter(Boolean)].filter(Boolean).join('\n');if(content)out.push({role:'system',content});}
    else if(m.role==='user')out.push({role:'user',content:typeof m.content==='string'?m.content:m.content.map(x=>x.type==='image'?{type:'image_url',image_url:{url:`data:${x.mimeType};base64,${x.data}`}}:x).filter(x=>x.type==='text'||x.type==='image_url')});
    else if(m.role==='assistant'){const calls=m.content.filter(x=>x.type==='toolCall').map(x=>({id:x.id,type:'function',function:{name:x.name,arguments:JSON.stringify(x.arguments)}}));out.push({role:'assistant',content:textOf(m.content)||null,...(calls.length?{tool_calls:calls}:{})});}
    else if(m.role==='toolResult'){out.push({role:'tool',tool_call_id:m.toolCallId,content:textOf(m.content)});for(const x of m.content)if(x.type==='image')images.push({type:'image_url',image_url:{url:`data:${x.mimeType};base64,${x.data}`}});}
  }
  flush();if(!expiredObservationIds.size)return out;
  // Mask only the outgoing copy; checkpoints and original traces remain evidence.
  const mask=value=>{if(typeof value==='string'){for(const id of expiredObservationIds)value=value.replaceAll(id,'EXPIRED_OBSERVATION_REOBSERVE');return value;}if(Array.isArray(value))return value.map(mask);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,mask(v)]));return value;};
  return [{role:'system',content:'此前执行轮次的桌面观察已失效。继续桌面操作前必须重新调用desktop_observe获取当前观察，不得使用EXPIRED_OBSERVATION_REOBSERVE。'},...mask(out)];
}

export function modelUsage(messages,reply){
 const usage=reply.usage,actual=Number.isFinite(usage?.prompt_tokens)&&Number.isFinite(usage?.completion_tokens)&&usage.prompt_tokens>=0&&usage.completion_tokens>=0;
 const input=actual?usage.prompt_tokens:messages.reduce((n,m)=>n+estimateTokens(m),0),output=actual?usage.completion_tokens:Math.ceil((reply.content||'').length/3)+Math.ceil(JSON.stringify(reply.tool_calls||[]).length/4);
 const cached=actual?Math.max(0,Math.min(input,usage.prompt_tokens_details?.cached_tokens||0)):0;
 return {input:input-cached,output,cacheRead:cached,cacheWrite:0,totalTokens:input+output,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0},source:actual?'provider':'sdk_estimate'};
}

export async function runPi({task,historyEvents=[],system,gateway,tools,settings,signal,guard,ask,event,delta,checkpoint,acquireExternal}) {
  let observedPrompt=false;
  const s=settings(),config=effectivePi(s), definitions=toolDefinitions(task.permissions.desktop).filter(d=>config.tools.includes(d.function.name));
  const runVersion=task.version;let calls=0,limit=false;
  // Bound the fallback loop once the direct public-page tool has repeatedly failed.
  // This is separate from the global model-call limit and does not change tool permissions.
  let fetchFailures=0,recoveryAttempts=0;
  const maxRecoveryAttempts=3;
  const lookupFallback='这轮未能核实所需的在线资料。请在任务详情查看已有的查询记录。';
  const expiredObservationIds=expiredObservations([...(task.piMessages||[]),...historyEvents]);
  const streamSimple=(model,context,options={})=>{
    const stream=createAssistantMessageEventStream();
    const message={role:'assistant',content:[],api:'openai-completions',provider:'talk',model:model.id,timestamp:Date.now(),usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'stop'};
    queueMicrotask(async()=>{try{
      guard();if(++calls>(s.maxSteps||20)){limit=true;throw new Error('达到本轮模型调用上限');}
      const started=performance.now();event('model_request',{message:'Pi 正在请求模型',engine:'pi',model:model.id});
      stream.push({type:'start',partial:message});
      const declared=new Map();for(const m of context.messages)if(m.role==='system'){for(const tool of m.toolsAdded||[])declared.set(tool.name,tool);for(const tool of m.toolsRemoved||[])declared.delete(typeof tool==='string'?tool:tool.name);}
      const messages=toGatewayMessages(context.messages,expiredObservationIds);
      const settlingLookup=fetchFailures>=2&&recoveryAttempts>=maxRecoveryAttempts;
      if(settlingLookup){
        messages.unshift({role:'system',content:'本轮公开资料查询的备用尝试已用完。停止调用工具，直接根据已有证据给用户回报：哪些已核实、哪些未核实。不要推测路线、时间或数据，不要把未完成说成完成。'});
        event('lookup_budget',{message:'在线资料查询已停止重试，根据已有证据收尾',attempts:recoveryAttempts});
      }
      if(s.webLabObservation&&!observedPrompt){
        observedPrompt=true;
        event('pi_prompt_observed',{
          system:messages.filter(m=>m.role==='system').map(m=>redact(m.content,s)).join('\n\n'),
          user:redact(textOf(messages.findLast(m=>m.role==='user')?.content)||'',s)
        });
      }
      const modelSignal=AbortSignal.any([signal,...(options.signal?[options.signal]:[]),...(settlingLookup?[AbortSignal.timeout(20000)]:[])]);
      const reply=await gateway.next(messages,settlingLookup?[]:[...declared.values()].map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.parameters}})),modelSignal,chunk=>{guard();if(!message.content.length){message.content.push({type:'text',text:''});stream.push({type:'text_start',contentIndex:0,partial:message});}message.content[0].text+=chunk;stream.push({type:'text_delta',contentIndex:0,delta:chunk,partial:message});delta(chunk);}).catch(error=>{if(!settlingLookup||signal.aborted||options.signal?.aborted)throw error;return {content:lookupFallback};});
      if(settlingLookup){reply.content=reply.content?.trim()||lookupFallback;reply.tool_calls=[];}
      guard();message.content=reply.content?[{type:'text',text:reply.content}]:[];
      for(const c of reply.tool_calls||[])message.content.push({type:'toolCall',id:c.id,name:c.function.name,arguments:JSON.parse(c.function.arguments||'{}')});
      message.stopReason=reply.tool_calls?.length?'toolUse':'stop';message.usage=modelUsage(context.messages,reply);
      event('model_response',{message:'Pi 已收到模型响应',usage:{input:message.usage.input,output:message.usage.output,source:message.usage.source},elapsedMs:Math.round(performance.now()-started)});stream.push({type:'done',reason:message.stopReason,message});stream.end(message);
    }catch(e){message.stopReason=signal.aborted?'aborted':'error';message.errorMessage=redact(e.message,s);stream.push({type:'error',reason:message.stopReason,error:message});stream.end(message);}});
    return stream;
  };
  const runtime=await ModelRuntime.create({credentials:new InMemoryCredentialStore(),modelsPath:null,refreshOnCreate:false,allowModelNetwork:false});
  runtime.registerProvider('talk',{api:'openai-completions',baseUrl:s.baseUrl||'http://localhost',apiKey:'talk-adapter',streamSimple,models:[{id:s.model||'test',name:s.model||'test',reasoning:false,input:['text','image'],contextWindow:config.contextWindow,maxTokens:config.maxTokens,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}}]});
  const manager=SessionManager.inMemory(task.workspace);
  const pending=new Map();
  const closePending=()=>{for(const [id,call] of pending){const receipt=historyEvents.find(e=>e.kind==='tool_end'&&e.callId===id);manager.appendMessage({role:'toolResult',toolCallId:id,toolName:call.name,content:[{type:'text',text:JSON.stringify(receipt?.result||{error:'上一轮已中断；该操作结果未知，继续前必须核查，不能盲目重复。'})}],isError:!receipt,timestamp:Date.now()});}pending.clear();};
  for(const m of pruneDesktopHistory(task.piMessages||[])){if(m.role!=='toolResult')closePending();manager.appendMessage(m);if(m.role==='assistant')for(const c of m.content||[])if(c.type==='toolCall')pending.set(c.id,c);if(m.role==='toolResult')pending.delete(m.toolCallId);}
  closePending();
  const userMessages=task.messages.filter(m=>m.role==='user'&&typeof m.content==='string');
  const newPrompts=userMessages.slice(task.piUserCount||0);
  for(const m of newPrompts.slice(0,-1))manager.appendMessage({role:'user',content:m.content,timestamp:Date.now()});
  const settingsManager=SettingsManager.inMemory({compaction:config.compaction,retry:{enabled:false},toolExecution:'sequential'});
  const loader=new DefaultResourceLoader({cwd:task.workspace,agentDir:path.join(privateDir,'pi-agent'),settingsManager,noExtensions:true,additionalExtensionPaths:config.extensions.filter(x=>x.enabled).map(x=>x.path),disabledBuiltinExtensions:['mcp'],noSkills:true,additionalSkillPaths:config.skills.filter(x=>x.enabled).map(x=>x.path),noPromptTemplates:true,additionalPromptTemplatePaths:config.prompts.filter(x=>x.enabled).map(x=>x.path),noThemes:true,noContextFiles:true,systemPrompt:system+'\n'+piSkillPolicy});
  await loader.reload();guard();const diagnostics=[...loader.getExtensions().errors,...loader.getSkills().diagnostics,...loader.getPrompts().diagnostics||[]];event('resource_diagnostics',{diagnostics,skills:loader.getSkills().skills.map(s=>({name:s.name,path:s.filePath})),prompts:loader.getPrompts().prompts.map(p=>p.name)});if(loader.getExtensions().errors.length||diagnostics.some(d=>d.type==='error'))throw new Error('资源加载失败，请查看资源诊断');
  const withExternal=async operation=>{const release=await acquireExternal?.();try{guard();return await operation();}finally{await release?.();}};
  for(const extension of loader.getExtensions().extensions)for(const [name,registered] of extension.tools){const execute=registered.definition.execute;registered.definition.execute=async(id,args,piSignal,...rest)=>{guard();if(config.permissionMode!=='test-full')await ask('approval','允许调用扩展工具 '+name+'？');guard();event('policy_decision',{name,policy:config.permissionMode});return withExternal(async()=>{const result=await execute(id,args,piSignal,...rest);guard();return result;});};}
  const customTools=definitions.map(d=>({name:d.function.name,label:d.function.name,description:d.function.description,parameters:d.function.parameters,execute:async(_id,args,piSignal)=>{
    guard();const name=d.function.name,recovery=fetchFailures>=2&&['web_fetch','run_command'].includes(name);
    task.steps++;event('policy_decision',{name,policy:config.permissionMode,message:config.permissionMode==='test-full'?'用户测试预授权范围内执行':'按交互确认策略执行'});event('tool_start',{runVersion,callId:_id,name,arguments:JSON.stringify(args),step:task.steps});
    const toolStarted=performance.now();let result;try{
      if(recovery&&recoveryAttempts>=maxRecoveryAttempts)throw Error('在线资料备用查询次数已用完，请根据已核实信息收尾');
      if(recovery)recoveryAttempts++;
      const toolSignal=AbortSignal.any([signal,...(piSignal?[piSignal]:[]),...(recovery?[AbortSignal.timeout(15000)]:[])]);
      const toolGuard=()=>{guard();toolSignal.throwIfAborted();};
      result=await tools.execute(name,args,{task,guard:toolGuard,signal:toolSignal,ask});
    }catch(e){if(signal.aborted)throw e;result={error:redact(e.message,s)};}
    if(name==='web_fetch'&&!recovery)fetchFailures=result?.error||!result?.text?.trim()?fetchFailures+1:0;
    const {image,...safe}=result||{};event('tool_end',{runVersion,callId:_id,name:d.function.name,result:safe,step:task.steps,elapsedMs:Math.round(performance.now()-toolStarted)});
    const content=[{type:'text',text:JSON.stringify(d.function.name.startsWith('desktop_')?compactDesktopResult(safe):safe)}];if(image){const [,mimeType,data]=image.match(/^data:([^;]+);base64,(.*)$/s)||[];if(data)content.push({type:'image',mimeType,data});}
    return {content,details:safe,isError:Boolean(safe.error)};
  }}));
  const resources=await mcpTools(config,{signal,guard,ask,event,withExternal,log:data=>event('mcp_log',data)});customTools.push(...resources.tools);if(loader.getSkills().skills.length)customTools.push(skillReader(loader.getSkills().skills,event,guard));
  let session;try{({session}=await createAgentSession({cwd:task.workspace,modelRuntime:runtime,model:runtime.getModel('talk',s.model||'test'),thinkingLevel:'off',tools:[...customTools.map(t=>t.name),...loader.getExtensions().extensions.flatMap(e=>[...e.tools.keys()])],customTools,sessionManager:manager,settingsManager,resourceLoader:loader}));}catch(e){await resources.close();throw e;}
  session.agent.toolExecution='sequential';
  const abort=()=>{void session.abort();};signal.addEventListener('abort',abort,{once:true});
  session.subscribe(e=>{if(e.type==='tool_execution_start'&&!customTools.some(t=>t.name===e.toolName)){guard();event('tool_start',{name:e.toolName,callId:e.toolCallId,arguments:JSON.stringify(e.args)});}if(e.type==='tool_execution_end'&&!customTools.some(t=>t.name===e.toolName))event('tool_end',{name:e.toolName,callId:e.toolCallId,result:e.result});if(e.type==='message_end'){checkpoint(pruneDesktopHistory(session.messages),userMessages.length);if(e.message.role==='assistant'){const text=textOf(e.message.content);if(text)event('assistant',{message:text});}}if(e.type.startsWith('auto_compaction')||e.type.startsWith('compaction_'))event('pi_compaction',{message:e.type,reason:e.reason,aborted:e.aborted});});
  try{
    guard();await session.prompt(newPrompts.at(-1)?.content||'请从现有记录继续任务，先核查已有操作，不要盲目重复。',{expandPromptTemplates:true});guard();
    checkpoint(pruneDesktopHistory(session.messages),userMessages.length);
    const last=[...session.messages].reverse().find(m=>m.role==='assistant');
    if(limit)return {limit:true};
    if(last?.stopReason==='error'||last?.stopReason==='aborted')throw new Error(last.errorMessage||'Pi 执行中断');
    return {result:session.getLastAssistantText()||'Pi 未返回结果说明'};
  }finally{signal.removeEventListener('abort',abort);await session.abort();session.dispose();await resources.close();}
}
