import {readUiHealth} from './ui-health-log.mjs';
import {executionMetrics} from './execution-metrics.mjs';
import {Drafts,polishDraftText} from './drafts.mjs';
import {EditorStore,VoiceEditor} from './voice-editor.mjs';
import {editorTools,generateEditorToolResult} from './editor-tools.mjs';
import {TaskSpeechQueue,taskSpeechText} from './task-speech.mjs';
import {bridgeApprovalVoice} from './approval-voice.mjs';
import {bridgeEditorSpeech} from './editor-speech.mjs';
import {probeAssistant} from './assistant-setup.mjs';
import {editorConfig} from './editor-config.mjs';
import {WorkDispatcher} from './work-dispatcher.mjs';
import {SpecialTasks} from './special-tasks.mjs';
import {createTaskNavigation} from './task-navigation.mjs';
import {taskHistory,historyPage} from './task-history.mjs';
import {createLibrary,recordingById} from './library.mjs';
import {backup} from 'node:sqlite';
import {fallbackFeedback} from './notification-policy.mjs';
import {Sessions} from './sessions.mjs';
import {validatePi,publicPi,retainSecrets,effectivePi,resourceDiagnostics,piSkillPolicy} from './pi-config.mjs';
import {connectMcp} from './pi-resources.mjs';
import {notificationFor,feedbackMessage} from './feedback.mjs';
import { Conversation } from './conversation.mjs';
import { VoiceTraces } from './voice-trace.mjs';
import {WorkbenchTraces} from './workbench-trace.mjs';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { Store } from './store.mjs';
import { Gateway } from './gateway.mjs';
import { Tools } from './tools.mjs';
import { Engine, executionSystemPrompt } from './engine.mjs';
import { privateDir, loadSettings, publicSettings, saveSettings, redact } from './settings.mjs';
import { bridgeSpeech } from './speech.mjs';
import packageInfo from '../package.json' with {type:'json'};
import {taskArtifacts,verifiedArtifact} from './artifacts.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export async function createServer(options = {}) {
  const dataDir = options.dataDir || path.join(privateDir, 'data');
  options.onStartupStage?.('database-start');
  const store = new Store(path.join(dataDir, 'tasks.sqlite'));
  // Keep a durable pre-migration database before checkpoint rows leave task JSON.
  const checkpointBackup=path.join(dataDir,'tasks.before-0.9-checkpoints.sqlite');
  if(store.db.prepare("SELECT 1 FROM tasks WHERE json_type(body,'$.piMessages')='array' LIMIT 1").get()&&await fs.access(checkpointBackup).then(()=>false,()=>true)){
    const temporary=checkpointBackup+'.'+process.pid+'.tmp';await backup(store.db,temporary);await fs.rename(temporary,checkpointBackup);
  }
  options.onStartupStage?.('database-ready');
  const token = randomBytes(32).toString('hex');
  const settings = options.settings || loadSettings;
  const sessions=new Sessions(dataDir);let voiceClient,approvalBridge;const activeTasks=()=>engine.list().filter(t=>t.sessionId===sessions.activeId);
  options.onStartupStage?.('sessions-ready');
  const traces=new VoiceTraces(path.join(dataDir,'voice-traces'),settings);
  const workbenchTraces=new WorkbenchTraces(store.db,{detailed:options.detailedTrace===true,sanitize:body=>JSON.parse(redact(JSON.stringify(body),settings()))});
  const speechDiagnostic=workbenchTraces.detailed?(feedback,step,data,pcm,rate)=>{
    if(!feedback?.traceId)return;
    const audioId=pcm?workbenchTraces.audio(feedback.traceId,data.requestId||data.responseId||feedback.id,pcm,rate):undefined;
    workbenchTraces.detail(feedback.traceId,data.responseId||feedback.id,step,{taskId:feedback.taskId,workItemId:feedback.workItemId,...data,...(audioId?{audioId}:{})});
  }:undefined;
  const backgroundSpeech=options.onTaskAudio?new TaskSpeechQueue({settings,send:event=>options.onTaskAudio(event),
    isCurrent:feedback=>{if(feedback.kind!=='question')return true;try{const item=dispatcher.state.items.find(i=>i.id===feedback.workItemId),task=engine.get(item.executionId);return task.status==='waiting'&&task.pending?.id===feedback.questionId;}catch{return false;}},
    summarize:feedback=>taskSpeechText(feedback,new Gateway(()=>({...editorConfig(settings()),maxTokens:320,timeoutMs:15000,jsonMode:true})),{speechLanguage:settings().speechLanguage,record:data=>speechDiagnostic?.(feedback,'speech.summary',data)}),diagnostic:speechDiagnostic,
    record:(feedback,state)=>workbenchTraces.event(feedback.traceId,'tts','task.speech',{taskId:feedback.taskId,responseId:feedback.id,state,...(state==='identity'?{voice:feedback.voice,profile:feedback.profile,backend:feedback.backend}:{})})}):null;
  const gateway = options.gateway || new Gateway(settings);
  if (!store.db.prepare("SELECT name FROM sqlite_master WHERE name='voice_documents'").get() &&
      store.db.prepare('SELECT count(*) AS n FROM tasks').get().n > 0)
    await backup(store.db,path.join(dataDir,'tasks.before-voice-editor-'+Date.now()+'.sqlite'));
  const editorStore = new EditorStore(store.db), editors = new Map(); let editorClient,editorBridge,dispatcher;
  const editorFor = id => {
    if (!editors.has(id)) editors.set(id,new VoiceEditor({chatId:id,store:editorStore,
      trace:(traceId,lane,name,data)=>workbenchTraces.event(traceId,lane,name,data),
      traceDetail:(traceId,itemId,step,data)=>workbenchTraces.detail(traceId,itemId,step,JSON.parse(redact(JSON.stringify(data),settings()))),
      stopPhrase:settings().stopPhrase||'好就这样',
      timeoutMs:settings().editorTimeoutMs||180000,finishOnly:true,modelDriven:true,roundBased:true,
      dispatch:(intent,context)=>dispatcher.dispatch(intent,context),targets:()=>dispatcher?.targets(id)||[],autoDispatch:()=>settings().confirmTasks===false,
      generate:async(input,signal)=>{
        const config=editorConfig(settings(),sessions.get(id).overrides),key=JSON.stringify(config);
        const started=performance.now();
        workbenchTraces.event(input.traceId,'model','request.start',{itemId:input.itemId,characters:input.utterance.length,backend:config.model});
        let value;
        try {
          const allowed=effectivePi(settings(),sessions.get(id).overrides).tools;
          value=await generateEditorToolResult(input,options.editorGateway||new Gateway(()=>({...settings(),...config})),signal,{
            speechLanguage:settings().speechLanguage,
            policy:{desktop:allowed.includes('desktop_action'),shell:allowed.includes('run_command')},
            onEvent:(name,data)=>workbenchTraces.event(input.traceId,'model',name,{itemId:input.itemId,...data}),
            onDetail:(step,data)=>workbenchTraces.detail(input.traceId,input.itemId,step,JSON.parse(redact(JSON.stringify(data),settings())))});
          workbenchTraces.event(input.traceId,'model','request.end',{itemId:input.itemId,kind:value.kind,durationMs:Math.round(performance.now()-started)});
        } catch(error) {
          workbenchTraces.event(input.traceId,'model','request.failed',{itemId:input.itemId,code:signal.aborted?'aborted':'model_error',durationMs:Math.round(performance.now()-started)});
          throw error;
        }
        if(sessions.activeId!==id||sessions.switching||key!==JSON.stringify(editorConfig(settings(),sessions.get(id).overrides)))
          throw Error('聊天或模型配置已改变，旧编辑未应用');
        return value;
      }}));
    const editor=editors.get(id);
    if(!editor.preparationBound){
      editor.preparationBound=true;let previous=new Map(editor.state.blocks.map(b=>[b.id,b.text]));
      editor.on('feedback',feedback=>{if(!sessions.switching&&sessions.activeId===id)options.onEditorFeedback?.({...feedback,sessionId:id});});
      editor.on('state',doc=>{const next=new Map(doc.blocks.map(b=>[b.id,b.text]));if([...previous].some(([key,value])=>next.get(key)!==value))dispatcher?.invalidatePreparations(id);previous=next;});
    }
    return editor;
  };
  if(store.load().some(t=>!t.sessionId))await backup(store.db,path.join(dataDir,'tasks.before-sessions-'+Date.now()+'.sqlite'));
  const engine = new Engine({ store, gateway, tools: options.tools || new Tools(options.desktop), settings,executor:options.executor,codexExecutor:options.codexExecutor,adapters:options.adapters,concurrency:4 });
  dispatcher=new WorkDispatcher({db:store.db,engine,settings,trace:(id,lane,name,data)=>workbenchTraces.event(id,lane,name,data),observeDispatch:options.webLab?(id,item,data)=>workbenchTraces.detail(id,item,'pi.dispatch',data):undefined,configFor:id=>sessions.get(id).overrides,isLive:id=>!sessions.switching&&sessions.activeId===id});
  const navigation=createTaskNavigation({engine,dispatcher,sessions,options});
  if(options.specialTasks!==false)dispatcher.specialTasks=new SpecialTasks({navigation,trace:dispatcher.trace,
    gateway:options.specialTaskGateway||new Gateway(()=>({...editorConfig(settings(),sessions.get(sessions.activeId).overrides),maxTokens:1400,timeoutMs:12000,enableThinking:false,jsonMode:true}))});
  engine.readOnlyCompat=task=>dispatcher.state.items.some(item=>item.executionId===task.id&&['researcher','reviewer'].includes(dispatcher.agent(item.agentId).role));
  const library=createLibrary({store,engine,dispatcher,sessions,editorFor,options,workbenchTraces,navigation});
  options.onStartupStage?.('engine-ready');if(engine.executor){options.onStartupStage?.('executor-preparing');void engine.executor.warm().then(()=>options.onStartupStage?.('executor-prepared')).catch(()=>options.onStartupStage?.('executor-prepare-failed'));}
  if(engine.tools.desktop)engine.tools.desktop.healthReady=Promise.resolve().then(()=>engine.tools.desktop.health?.()).then(()=>options.onStartupStage?.('driver-health-ready')).catch(()=>{});
  // Warm the semi-static index without holding up window creation or acquiring focus.
  if(engine.tools.desktop)engine.tools.desktop.environmentReady=Promise.resolve().then(()=>engine.tools.desktop.machineEnvironment?.()).then(value=>{if(value)options.onStartupStage?.(value.status==='unavailable'?'environment-unavailable':'environment-ready');}).catch(()=>{});
  const clients = new Set();
  const broadcast = value => {value={generation:sessions.generation,...value};if(value.sessionId&&value.sessionId!==sessions.activeId)return; const s = `data: ${JSON.stringify(value)}\n\n`; for (const res of clients) res.write(s); };
  engine.on('event', broadcast);
  dispatcher.on('state',()=>broadcast({kind:'dispatch',sessionId:sessions.activeId,state:dispatcher.view(sessions.activeId)}));
  dispatcher.on('navigation',event=>{if(sessions.switching||sessions.activeId!==event.chatId)return;const editor=editorFor(event.chatId);editor.feedback(event.status==='opened'?event.message:'页面打开未完成：'+event.message,'notice');editor.publish();});
  dispatcher.on('event',event=>{
    if(!['result','failed','question','step_limit','stopped'].includes(event.kind))return;
    const task=dispatcher.task(event.logicalTaskId),editor=editorFor(task.chatId);
    const text=event.kind==='failed'?'任务执行失败。'+String(event.message||'请打开工作空间查看详情。'):event.kind==='step_limit'?String(event.message||'达到本轮模型调用上限，任务已暂停。')+'可在任务面板查看或继续。':String(event.message||'后台状态已更新');
    editor.feedback(text,event.kind==='result'?'result':event.kind==='question'?'question':'notice',event.workItemId);editor.publish();
    const item=dispatcher.state.items.find(item=>item.id===event.workItemId);
    if(backgroundSpeech&&item&&['result','question','failed'].includes(event.kind))backgroundSpeech.enqueue({id:'task-'+event.workItemId+'-'+event.kind+'-'+(event.questionId||engine.get(item.executionId).version),taskId:task.id,workItemId:event.workItemId,taskTitle:task.title,traceId:item.traceId,kind:event.kind==='question'?'question':'result',questionId:event.questionId,approval:engine.get(item.executionId).pending?.kind==='approval',text});
  });
  engine.on('tasks',()=>backgroundSpeech?.invalidate());
  const openingThreads=new Set();
  const openAgent=async item=>{
    const execution=engine.get(item.executionId||engine.list().find(t=>t.requestId===item.requestId)?.id);
    const threadId=execution.adapterState?.threadId;
    if(execution.agentBackend!=='codex'||!threadId)throw Error('Codex线程尚未就绪');
    if(!options.openAgentThread)throw Error('打开Agent窗口需要桌面版');
    const result=await options.openAgentThread({threadId,backend:'codex'});
    workbenchTraces.event(item.traceId,'dispatcher','special.tool.opened',{tool:'open_task',target:'codex',taskId:item.taskId,threadId});
    item.openedThreadId=threadId;dispatcher.save();return result;
  };
  engine.on('event',event=>{
    if(event.kind!=='adapter_state'||!event.threadId)return;
    const task=engine.get(event.taskId),item=dispatcher.state.items.find(i=>i.executionId===task.id||i.requestId===task.requestId);
    if(!item?.openAgent||item.openedThreadId===event.threadId||openingThreads.has(item.id)||sessions.switching||task.sessionId!==sessions.activeId)return;
    openingThreads.add(item.id);void openAgent(item).catch(error=>{item.openAgent=false;item.note=error.message;dispatcher.save();editorFor(task.sessionId).feedback(error.message,'notice',item.id);}).finally(()=>openingThreads.delete(item.id));
  });
  engine.on('event',e=>{if(!['result','question','failed'].includes(e.kind)||voiceClient?.readyState===1&&engine.get(e.taskId).sessionId===sessions.activeId&&!sessions.switching)return;const task=engine.get(e.taskId);const notice=notificationFor(task,e.kind,task.feedbackOrigin);const message=sessions.conversation(task.sessionId).upsert({...feedbackMessage(notice,task),text:fallbackFeedback(notice,task),sessionId:task.sessionId});broadcast({kind:'conversation',sessionId:task.sessionId,message});});
  let taskBroadcast;
  engine.on('tasks', () => {if(taskBroadcast)return;taskBroadcast=setTimeout(()=>{taskBroadcast=null;broadcast({kind:'tasks',sessionId:sessions.activeId,generation:sessions.generation,tasks:activeTasks()});},40);taskBroadcast.unref();});
  let origin;
  const auth = req => req.headers['x-vwa-token'] === token || String(req.headers.cookie || '').split(';').some(x => x.trim() === 'vwa_session=' + token);
  const reply = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  const body = async req => { let value = ''; for await (const c of req) { value += c; if (value.length > 1000000) throw new Error('请求过大'); } return JSON.parse(value || '{}'); };
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, origin);
      if (req.headers.origin && req.headers.origin !== origin) return reply(res, 403, { error: 'Origin rejected' });
      if(options.webLab){
        if(req.headers.host!==new URL(origin).host)return reply(res,403,{error:'仅支持本机地址'});
        if(url.pathname==='/lab'&&req.method==='GET'&&['none','same-origin'].includes(req.headers['sec-fetch-site'])&&req.headers['sec-fetch-mode']==='navigate'&&req.headers['sec-fetch-dest']==='document')
          res.setHeader('Set-Cookie','vwa_session='+token+'; Path=/; HttpOnly; SameSite=Strict');
        else if(!auth(req))return reply(res,401,{error:'请直接在地址栏打开本机试验台'});
        if(!['GET','HEAD'].includes(req.method)&&!(url.pathname==='/api/workbench-traces'&&req.method==='POST'))return reply(res,405,{error:'试验台仅支持语音录入和观察'});
        if(url.pathname==='/editor.html'&&url.searchParams.get('lab')==='1')
          res.setHeader('Content-Security-Policy',res.getHeader('Content-Security-Policy').replace("frame-ancestors 'none'","frame-ancestors 'self'"));
      }
      if (!options.webLab && !auth(req)) return reply(res, 401, { error: '请从桌面应用启动；此接口需要本机会话认证' });

      const requestedSession=req.headers['x-talk-session']||sessions.activeId;const requestedGeneration=Number(req.headers['x-talk-generation']||sessions.generation);
      const sessionRoutes=['/api/sessions','/api/health'];if(url.pathname.startsWith('/api/')&&!sessionRoutes.includes(url.pathname))sessions.assertLive(requestedSession,requestedGeneration);
      const readBody=async()=>{const payload=await body(req);sessions.assertLive(requestedSession,requestedGeneration);return payload;};
      const scopedTask=id=>{const task=engine.get(id);if(task.sessionId!==requestedSession)throw new Error('任务不属于当前聊天');return task;};
      if(await library({url,req,res,reply,readBody}))return;
      if (url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`data: ${JSON.stringify({kind:'tasks',sessionId:sessions.activeId,generation:sessions.generation,tasks:activeTasks()})}\n\n`); clients.add(res);
        req.on('close', () => clients.delete(res)); return;
      }
      if(url.pathname==='/api/sessions'){
        if(req.method==='POST'){const b=await readBody();if(b.action==='create')return reply(res,201,sessions.create(b.title));
          if(b.action==='switch'){const result=await sessions.switchTo(b.id,async old=>{options.localSpeaker?.invalidate();voiceClient?.close(1000,'session switch');editorClient?.close(1000,'session switch');editors.get(old)?.interrupt();await dispatcher.pauseChat(old);await engine.pauseSession(old);});engine.activateSession(b.id);broadcast({kind:'session',...sessions.current()});return reply(res,200,sessions.current());}
          if(b.action==='update'){if(b.patch?.overrides!==undefined){b.patch.overrides=validatePi(retainSecrets(b.patch.overrides,effectivePi(settings(),sessions.get(b.id).overrides)),{partial:true});effectivePi(settings(),b.patch.overrides);}if(b.patch?.archived&&b.id===sessions.activeId)throw new Error('先切换到其他聊天再归档');sessions.update(b.id,b.patch||{});return reply(res,200,sessions.current());}throw new Error('未知聊天操作');}
        return reply(res,200,sessions.current());
      }
      if(url.pathname==='/api/editor'){
        const editor=editorFor(requestedSession);
        if(req.method==='POST'){
          const b=await readBody();let result;
          if(b.action==='edit')result=editor.manual(b);
          else if(b.action==='undo')result=editor.undo(b.version);
          else if(b.action==='clear')result=editor.clear(b.version);
          else if(b.action==='dispatch_confirm'){await editor.confirmDispatch(b.id);result=editor.view();}
          else if(b.action==='dispatch_cancel'){editor.cancelDispatch(b.id);result=editor.view();}
          else throw Error('不支持的文稿操作');
          return reply(res,200,result);
        }
        return reply(res,200,{document:editor.view(),session:sessions.current(),settings:publicSettings(settings())});
      }
      if(url.pathname==='/api/dispatch'){
        if(req.method==='POST'){const b=await readBody();return reply(res,200,dispatcher.control({...b,chatId:requestedSession}));}
        return reply(res,200,dispatcher.view(requestedSession));
      }
      if(url.pathname==='/api/draft'){
        const drafts=new Drafts(sessions.conversation(requestedSession));
        if(req.method==='POST'){
          const b=await readBody();let result;
          if(b.action==='polish'){
            const config=effectivePi(settings(),sessions.get(requestedSession).overrides);
            const controller=new AbortController();const disconnected=()=>{if(!res.writableEnded)controller.abort();};res.on('close',disconnected);
            try{result=await drafts.polish(b,async text=>{
              const generated=await polishDraftText(text,options.draftGateway||new Gateway(()=>({...settings(),...config,timeoutMs:45000})),AbortSignal.any([controller.signal,AbortSignal.timeout(45000)]));
              sessions.assertLive(requestedSession,requestedGeneration);return generated;
            });}finally{res.off('close',disconnected);}
          }else if(b.action==='submit')result=await drafts.submit(b,payload=>{
            const overrides=sessions.get(requestedSession).overrides;
            const config=effectivePi(settings(),overrides);
            if(config.permissionMode!=='test-full'&&b.desktop!==true)throw Error('输入到应用需要先开启桌面许可');
            return engine.create({...payload,desktop:b.desktop===true,shell:b.shell===true,sessionId:requestedSession,configOverrides:overrides,configVersion:sessions.get(requestedSession).revision,requestGuard:()=>sessions.assertLive(requestedSession,requestedGeneration)});
          });else result=drafts.update(b);
          broadcast({kind:'draft',sessionId:requestedSession,draft:result});return reply(res,200,result);
        }
        return reply(res,200,drafts.view());
      }
      if(url.pathname==='/api/pi-config'){
        const chat=sessions.get(requestedSession);if(req.method==='POST'){const b=await readBody();if(b.scope==='chat'){const next=validatePi(retainSecrets(b.config,effectivePi(settings(),chat.overrides)),{partial:true});effectivePi(settings(),next);chat.overrides=next;chat.revision++;sessions.save();}else saveSettings({pi:retainSecrets(b.config,effectivePi(settings()))});}
        return reply(res,200,{global:publicPi(effectivePi(settings())),overrides:publicPi(chat.overrides),effective:publicPi(effectivePi(settings(),chat.overrides)),revision:chat.revision,supported:['model','baseUrl','apiKey','workspace','tools','compaction','maxSteps','timeoutMs','contextWindow','maxTokens','mcpServers','skills','extensions','prompts','permissionMode','notificationIntervalMs','notificationTimeoutMs'],unsupported:['Pi终端主题/快捷键','MCP OAuth交互登录（使用环境变量或HTTP认证头）']});
      }
      if(url.pathname==='/api/pi-models'){
        const current=effectivePi(settings(),sessions.get(requestedSession).overrides);
        const config=req.method==='POST'?validatePi(retainSecrets((await readBody()).config,current)):current;
        return reply(res,200,{models:await new Gateway(()=>({...settings(),...config})).models()});
      }
      if(url.pathname==='/api/pi-diagnostics')return reply(res,200,await resourceDiagnostics(effectivePi(settings(),sessions.get(requestedSession).overrides)));
      if(url.pathname==='/api/mcp-test'&&req.method==='POST'){const b=await readBody(),config=effectivePi(settings(),sessions.get(requestedSession).overrides),entry=config.mcpServers[b.name];if(!entry)throw new Error('MCP未配置');const c=await connectMcp(b.name,entry);try{return reply(res,200,{state:'connected',tools:c.tools.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema}))});}finally{await c.close();}}
      if (url.pathname === '/api/health') return reply(res, 200, { ok: true, version: packageInfo.version,detailedTrace:workbenchTraces.detailed, engine: process.env.TALK_PUBLIC_APP==='1'?'codex':'pi-coding-agent@1.2.0', desktop: Boolean(options.desktop), activeTask: engine.active?.id || null });
      if (url.pathname === '/api/machine-context' && req.method==='GET') {
        const snapshot=await engine.tools.desktop?.machineEnvironment?.({query:(url.searchParams.get('query')||'').slice(0,240),refresh:url.searchParams.get('refresh')==='1'});
        return reply(res,200,snapshot||{status:'unavailable',observedAt:null,apps:[],sources:[],note:'当前运行环境未接入本机概况。'});
      }
      if(url.pathname==='/api/assistant/lesson'&&req.method==='POST'&&process.env.TALK_PUBLIC_APP==='1'){
        const {draft='',utterance}=await readBody();
        if(!settings().editorApiKey||typeof draft!=='string'||draft.length>500||
            typeof utterance!=='string'||!utterance.trim()||utterance.length>500){
          throw Error('请先设置文本模型，再练习改写短句。');
        }
        // Practice only returns an edit preview. It has no conversation or dispatcher.
        const gateway=new Gateway(()=>({...editorConfig(settings()),timeoutMs:25000}));
        try{
          const instruction=settings().speechLanguage==='en'
            ? 'Clean up dictated text. Remove fillers, stutters, accidental repetitions and false starts. Preserve facts, names, times, negations, and intentional repetitions. Apply spoken corrections to the draft. Never include editing instructions in the text. If a requested deletion is already done, keep the draft. Return the complete paragraph using edit_document only.'
            : '你是口述编辑。去掉无意义语气词、结巴、口头重复和改口前的错误内容，保留原意、时间、地点、专名、否定和有意强调。根据后续口述修改原稿，删除、替换、改时间等操作指令本身不入稿。要求删除的内容若已删掉，保留现稿。只用 edit_document 返回完整成稿。';
          const input={blocks:[{id:'example',version:1,text:draft||utterance}],mode:draft?'revise':'clean'};
          if(draft)input.utterance=utterance;
          const response=await gateway.next([
            {role:'system',content:instruction},
            {role:'user',content:JSON.stringify(input)}
          ],editorTools.filter(tool=>tool.function.name==='edit_document'),AbortSignal.timeout(25000),undefined,{toolChoice:'required'});
          const call=response.tool_calls?.[0]?.function;
          if(response.tool_calls?.length===1&&call?.name==='edit_document'){
            const patches=JSON.parse(call.arguments).patches;
            const patch=Array.isArray(patches)&&patches.length===1?patches[0]:null;
            if(patch?.id==='example'&&patch.version===1&&typeof patch.text==='string'&&patch.text.trim()&&patch.text.length<=500){
              return reply(res,200,{text:patch.text.trim()});
            }
          }
        }catch{
          throw Error('改写失败，请在任务助手中测试模型连接。');
        }
        throw Error('模型没有返回有效改写，试着说清要改的时间。');
      }
      if (url.pathname==='/api/assistant/probe'&&req.method==='POST'&&process.env.TALK_PUBLIC_APP==='1'){
        return reply(res,200,await probeAssistant(await readBody(),settings()));
      }
      if (url.pathname === '/api/settings') {
        if (req.method === 'POST') {
          const patch=await readBody(),previous=settings();
          if(engine.active&&patch.speechUrl!==undefined&&patch.speechUrl!==previous.speechUrl)return reply(res,409,{error:'先暂停当前任务，再修改前台服务连接'});
          if(patch.wakePhrase!==undefined && patch.keywordEnabled!==false){
            options.validateWake?.(String(patch.wakePhrase).trim());
          }
          const saved=saveSettings(patch);
          if(Object.keys(patch).length===1 && patch.uiLanguage!==undefined){
            options.onSettingsChange?.();
            return reply(res,200,saved);
          }
          if(previous.stopPhrase!==saved.stopPhrase){
            for(const editor of editors.values())editor.stopPhrase=saved.stopPhrase;
          }
          if (previous.microphoneId !== saved.microphoneId || previous.microphoneLabel !== saved.microphoneLabel || saved.speakerIsolation !== previous.speakerIsolation) {
            options.localSpeaker?.invalidate();
          }
          // A changed microphone/service/speaker policy must not leave an old raw
          // audio stream running under the new visible preferences.
          editorClient?.close(1000,'settings changed; reopen retained manuscript');
          dispatcher.invalidatePreparations(requestedSession,'设置已变化，请重新准备');
          options.onSettingsChange?.(); return reply(res, 200, saved);
        }
        return reply(res, 200, publicSettings(settings()));
      }
      if(url.pathname==='/api/conversation')return reply(res,200,sessions.conversation(requestedSession).view());
      if(options.webLab&&req.method==='GET'){
        if(url.pathname==='/api/lab/status')return reply(res,200,options.webLab.status());
        if(url.pathname==='/api/lab/pi'){
          const config=effectivePi(settings(),sessions.get(requestedSession).overrides);
          const resources=await resourceDiagnostics({...config,skills:[],prompts:config.prompts.filter(r=>r.enabled),extensions:[]});
          const paths=config.skills.filter(r=>r.enabled).map(r=>r.path);
          if(paths.length){
            const {loadSkills}=await import('@earendil-works/pi-coding-agent');
            for(const skill of loadSkills({cwd:config.workspace,agentDir:path.join(privateDir,'pi-agent'),skillPaths:paths,includeDefaults:false}).skills)
              resources.push({kind:'skills',name:skill.name,description:skill.description,path:skill.filePath,preview:(await fs.readFile(skill.filePath,'utf8')).slice(0,16000)});
          }
          const data={model:config.model,tools:config.tools,system:executionSystemPrompt({workspace:config.workspace,permissions:{fileAccess:config.fileAccess}})+'\n'+piSkillPolicy,resources};
          return reply(res,200,JSON.parse(redact(JSON.stringify(data),settings())));
        }
        if(url.pathname==='/api/lab/trace'){
          const value=workbenchTraces.read(url.searchParams.get('id'),requestedSession);
          const steps=new Set(['speech','document','model.input','model.output','model.transport','model.validation','pi.dispatch']);
          const details=value.details.filter(row=>steps.has(row.step));
          const originals=value.details.filter(row=>row.step==='asr.event'&&row.body.type==='conversation.item.input_audio_transcription.completed'&&typeof row.body.transcript==='string')
            .map(row=>({time:row.time,text:row.body.transcript}));
          const requests=new Map(value.events.filter(e=>e.name==='request.end').map(e=>[e.data.itemId,e.data.durationMs]));
          const editorQueue=value.events.filter(e=>e.name==='queue.dequeue'&&e.lane==='editor').map(e=>[e.data.itemId,e.data.durationMs]);
          const models=value.events.filter(e=>e.name==='request.start'&&e.lane==='model').map(e=>[e.data.itemId,e.data.backend]);
          const latency=value.events.filter(e=>e.name==='tools.first_delta').map(e=>[e.data.itemId+':'+e.data.attempt,e.data.durationMs]);
          const stepEvents=value.events.filter(e=>e.data.itemId&&['review.takes_over','request.failed','document.failed'].includes(e.name))
            .map(e=>({itemId:e.data.itemId,name:e.name,code:e.data.code}));
          const documentId=value.events.findLast(e=>e.name==='session.begin')?.data.documentId;
          const active=editorFor(requestedSession).view();
          const archived=documentId&&active.id!==documentId?recordingById(store.db,documentId):null;
          const document=documentId&&(active.id===documentId?active:archived?.chat_id===requestedSession?JSON.parse(archived.body):null);
          const dispatch=details.filter(row=>row.step==='pi.dispatch').map(({body})=>({
            ...body,events:['pi_prompt_observed','resource_diagnostics','skill_loaded','result','failed'].flatMap(kind=>store.page(body.executionId,{kind,limit:20}).events).sort((a,b)=>a.seq-b.seq)
          }));
          const live=document?{text:document.blocks.map(b=>b.text).filter(Boolean).join('\n\n'),status:document.status,question:document.question?.text}:null;
          return reply(res,200,{session:value.session,details,originals,dispatch,durations:[...requests],latency,editorQueue,models,stepEvents,documentId,
            live:JSON.parse(redact(JSON.stringify(live),settings())),
            issue:value.events.findLast(e=>e.name==='request.failed'?e.data.code!=='aborted':['connection.failed','detail.truncated'].includes(e.name))?.name});
        }
      }
      if(url.pathname==='/api/workbench-traces'){
        if(req.method==='POST'){
          const command=await readBody();
          if(command.action==='clear'){workbenchTraces.clear(requestedSession);return reply(res,200,{cleared:true});}
          if(command.action==='start')return reply(res,200,{id:workbenchTraces.start(requestedSession,options.webLab?'lab-recording':'browser')});
          throw Error('无效的Trace操作');
        }
        return reply(res,200,workbenchTraces.list(requestedSession));
      }
      const workbenchTraceRoute=url.pathname.match(/^\/api\/workbench-traces\/([a-f0-9-]{36})$/);
      if(workbenchTraceRoute){const value=workbenchTraces.read(workbenchTraceRoute[1],requestedSession);value.health=await readUiHealth(path.join(dataDir,'ui-watchdog.jsonl'),workbenchTraceRoute[1]);return reply(res,200,value);}
      const traceAudioRoute=url.pathname.match(/^\/api\/workbench-traces\/([a-f0-9-]{36})\/audio\/([a-f0-9-]{36})$/);
      if(traceAudioRoute&&req.method==='GET'){const wav=workbenchTraces.wav(traceAudioRoute[1],traceAudioRoute[2],requestedSession);res.writeHead(200,{'Content-Type':'audio/wav','Cache-Control':'no-store','Content-Length':wav.length});return res.end(wav);}
      if(url.pathname==='/api/voice-traces')return reply(res,200,traces.list().filter(t=>(traces.read(t.id)[0]?.data.sessionId||'main')===requestedSession));
      const traceRoute=url.pathname.match(/^\/api\/voice-traces\/([a-f0-9-]{36})$/);
      if(traceRoute && req.method==='GET'){
        const local=traces.read(traceRoute[1]);
        if((local[0]?.data.sessionId||'main')!==requestedSession)throw new Error('Trace不属于当前聊天');
        return reply(res,200,{local,remote:null});
      }
      if (url.pathname === '/api/models') return reply(res, 200, { models: await gateway.models() });
      if (url.pathname === '/api/tasks') {
        if (req.method === 'POST') return reply(res, 201, await engine.create({...await readBody(),sessionId:requestedSession,configOverrides:sessions.get(requestedSession).overrides,configVersion:sessions.get(requestedSession).revision,requestGuard:()=>sessions.assertLive(requestedSession,requestedGeneration)}));
        return reply(res,200,activeTasks());
      }
      if(url.pathname==='/api/task-history'&&req.method==='GET')return reply(res,200,historyPage(taskHistory(engine,dispatcher,sessions),url.searchParams));
      if(url.pathname==='/api/recordings'&&req.method==='GET'){
        const current=store.db.prepare('SELECT chat_id,body FROM voice_documents').all();
        const archived=store.db.prepare('SELECT chat_id,body,saved_at FROM voice_document_sessions ORDER BY saved_at DESC LIMIT 100').all();
        const recordings=[...current,...archived].map(row=>{const document=JSON.parse(row.body);return {id:document.id,chatId:row.chat_id,status:document.status,savedAt:row.saved_at||null,segments:document.transcripts||[],legacy:!document.transcripts?.length,text:document.blocks.map(block=>block.text).filter(Boolean).join('\n\n'),feedback:document.feedback||[],pending:document.pending||[],candidates:document.candidates||[]};});
        return reply(res,200,recordings.filter((record,index)=>recordings.findIndex(candidate=>candidate.id===record.id)===index));
      }
      const historyRoute=url.pathname.match(/^\/api\/task-history\/((?:work|exec)_[a-f0-9-]{36})$/);
      if(historyRoute&&req.method==='GET'){
        const record=taskHistory(engine,dispatcher,sessions).find(item=>item.id===historyRoute[1]);
        if(!record)return reply(res,404,{error:'这项历史任务不存在'});
        const timeline=record.executionId?store.db.prepare("SELECT seq,time,kind,body FROM events WHERE task_id=? AND kind IN ('accepted','started','tool_start','tool_end','question','result','failed','control','stopped','step_limit') ORDER BY seq DESC LIMIT 80").all(record.executionId).reverse().map(row=>{
          const event=JSON.parse(row.body);return {seq:row.seq,time:row.time,kind:row.kind,name:event.name,message:String(event.question||event.message||'').slice(0,500)};
        }):[];
        return reply(res,200,{record,timeline});
      }
      if (url.pathname === '/api/stop' && req.method === 'POST') { engine.stopAll(); return reply(res, 200, { accepted: true }); }
      const metricsRoute=url.pathname.match(/^\/api\/tasks\/([a-f0-9-]+)\/metrics$/);
      if(metricsRoute){const task=scopedTask(metricsRoute[1]);const rows=store.db.prepare('SELECT body FROM events WHERE task_id=? ORDER BY seq LIMIT 10001').all(task.id);return reply(res,200,executionMetrics(task,rows.slice(0,10000).map(r=>JSON.parse(r.body)),{truncated:rows.length>10000}));}
      const artifactRoute=url.pathname.match(/^\/api\/tasks\/([a-f0-9-]+)\/artifacts(?:\/(\d+)(?:\/(reveal))?)?$/);
      if(artifactRoute){const [,id,seq,reveal]=artifactRoute,task=scopedTask(id);if(!seq)return reply(res,200,{artifacts:taskArtifacts(store,id).map(a=>({...a,location:path.resolve(task.workspace,a.path)}))});if(reveal&&req.method!=='POST')return reply(res,405,{error:'需用户操作'});if(reveal)await readBody();const artifact=await verifiedArtifact(store,task,Number(seq));sessions.assertLive(requestedSession,requestedGeneration);if(reveal){if(!options.revealFile)throw Error('请使用桌面版定位文件');await options.revealFile(artifact.file);return reply(res,200,{ok:true});}res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,'Cache-Control':'no-store'});return res.end(artifact.bytes);}
      const taskRoute = url.pathname.match(/^\/api\/tasks\/([a-f0-9-]+)(?:\/(control|answer|events))?$/);
      if (taskRoute) {
        const [, id, action] = taskRoute;scopedTask(id);
        if (action === 'control' && req.method === 'POST') { const b = await readBody(); if(b.version!==undefined&&b.version!==engine.get(id).version)throw Error('任务已更新，请查看最新状态后操作'); return reply(res, 200, engine.control(id, b.action, b.text)); }
        if (action === 'answer' && req.method === 'POST') { const b = await readBody(); engine.answer(id, b.questionId, b.value, b.allowed); return reply(res, 200, { accepted: true }); }
        if(action==='events')return reply(res,200,url.searchParams.has('page')?store.page(id,{before:Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER,limit:50,kind:url.searchParams.get('kind')||undefined}):store.events(id));
        if (!action) return reply(res, 200, engine.view(engine.get(id)));
      }
      if (url.pathname === '/api/open-workspace' && req.method === 'POST') {
        const b = await readBody(); const directory = b.taskId ? scopedTask(b.taskId).workspace : effectivePi(settings(),sessions.get(requestedSession).overrides).workspace;
        await fs.mkdir(directory, { recursive: true }); await options.openWorkspace?.(directory); return reply(res, 200, { ok: true });
      }
      if (url.pathname.startsWith('/api/screenshots/')) {
        const name = url.pathname.slice('/api/screenshots/'.length);
        if (!/^[a-f0-9-]+\.png$/.test(name)) return reply(res, 400, { error: 'Invalid image ID' });
        if(!engine.list().filter(t=>t.sessionId===requestedSession).some(t=>store.hasScreenshot(t.id,name)))throw new Error('截图不属于当前聊天');
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        return res.end(await fs.readFile(path.join(dataDir, 'screenshots', name)));
      }
      const assets = { '/task-composer.js':['task-composer.js','text/javascript'], '/machine-context.js':['machine-context.js','text/javascript'], '/draft-ui.js':['draft-ui.js','text/javascript'], '/interaction-state.js':['interaction-state.js','text/javascript'], '/rich-text.js':['rich-text.js','text/javascript'], '/execution-view.js':['execution-view.js','text/javascript'], '/workspace.js':['workspace.js','text/javascript'], '/pi-settings.js':['pi-settings.js','text/javascript'], '/audio-player.js':['audio-player.js','text/javascript'], '/message-state.js':['message-state.js','text/javascript'], '/audio-devices.js':['audio-devices.js','text/javascript'], '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/voice.js': ['voice.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/flat.css':['flat.css','text/css'], '/workbench.css':['workbench.css','text/css'], '/skeuomorphic.css':['skeuomorphic.css','text/css'], '/intercom.svg':['intercom.svg','image/svg+xml'], '/talk-mark.svg':['talk-mark.svg','image/svg+xml'] };
      Object.assign(assets,{
        '/library.css':['library.css','text/css'],'/settings-layout.js':['settings-layout.js','text/javascript'],'/task-history.js':['task-history.js','text/javascript'],'/task-history.css':['task-history.css','text/css'],
        '/task-feedback.html':['task-feedback.html','text/html'],'/task-feedback.js':['task-feedback.js','text/javascript'],'/task-feedback.css':['task-feedback.css','text/css'],
        '/editor-surface.js':['editor-surface.js','text/javascript'],
        '/i18n.js':['i18n.js','text/javascript'],
        '/renderer-health.js':['renderer-health.js','text/javascript'],
        '/speech-diagnostics.js':['speech-diagnostics.js','text/javascript'],'/speech-diagnostics.css':['speech-diagnostics.css','text/css'],
        // The standalone source distribution uses the editor as its local test page.
        ...(options.webLab?{'/lab':['editor.html','text/html']}:{}),
        '/editor.html':['editor.html','text/html'],'/editor.js':['editor.js','text/javascript'],'/editor-notices.js':['editor-notices.js','text/javascript'],
        '/traces.html':['traces.html','text/html'],'/traces.js':['traces.js','text/javascript'],'/traces.css':['traces.css','text/css'],
        '/editor.css':['editor.css','text/css'],'/speaker-enrollment.js':['speaker-enrollment.js','text/javascript'],'/pcm-capture.js':['pcm-capture.js','text/javascript'],'/approval-capture.js':['approval-capture.js','text/javascript'],
        '/pcm-worklet.js':['pcm-worklet.js','text/javascript'],
        '/practice.js':['practice.js','text/javascript'],
        '/setup.css':['setup.css','text/css']
      });
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        if(process.env.TALK_PUBLIC_APP==='1'&&/^(?:traces\.|lab\.|speech-diagnostics\.|settings-layout\.|pi-settings\.|skeuomorphic\.)/.test(file))return reply(res,404,{error:'页面不存在'});
        let content = await fs.readFile(path.join(root, 'web', file));
        if(file==='editor.html'&&url.searchParams.get('practice')==='1'){
          // Static view only. The parent owns the isolated lesson and microphone.
          res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; frame-ancestors 'self'");
          content=content.toString('utf8').replace('<script type="module" src="/editor.js"></script>','');
        }
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
        if(type==='text/html' && settings().uiLanguage==='en'){
          return res.end(content.toString('utf8').replace('<html lang="zh-CN">','<html lang="en">'));
        }
        return res.end(content);
      }
      reply(res, 404, { error: 'Not found' });
    } catch (e) { if (!res.headersSent) reply(res, 400, {error:redact(e.message,{...settings(),pi:{...settings().pi,...sessions.get(sessions.activeId).overrides}})}); else res.end(); }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 250000 });
  server.on('upgrade', (req, socket, head) => {
    if(options.webLab&&req.headers.host!==new URL(origin).host)return socket.destroy();
    const voiceUrl=new URL(req.url,origin);const sid=voiceUrl.searchParams.get('session')||sessions.activeId,generation=Number(voiceUrl.searchParams.get('generation')||sessions.generation);try{sessions.assertLive(sid,generation);}catch{return socket.destroy();}
    if (options.webLab&&voiceUrl.pathname!=='/api/editor/voice')return socket.destroy();
    if (!['/api/voice','/api/editor/voice','/api/approval/voice'].includes(voiceUrl.pathname) || !auth(req) || req.headers.origin !== origin) return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => {
      if(voiceUrl.pathname==='/api/approval/voice'){
        if(editorBridge?.capturing||backgroundSpeech?.paused){ws.close(1008,'正在口述，请稍后回答审批');return;}
        approvalBridge?.close('replaced');backgroundSpeech?.setPaused(true);
        approvalBridge=bridgeApprovalVoice(ws,{localSpeaker:options.localSpeaker,engine,executionId:voiceUrl.searchParams.get('executionId'),questionId:voiceUrl.searchParams.get('questionId'),chatId:sid,settings,
          isLive:()=>!sessions.switching&&sessions.activeId===sid&&sessions.generation===generation,
          onClose:()=>backgroundSpeech?.setPaused(false),record:(name,data)=>{const item=dispatcher.state.items.find(i=>i.executionId===data.executionId);workbenchTraces.event(item?.traceId,'asr',name,data);}});return;
      }
      approvalBridge?.close('dictation_priority');
      if(voiceUrl.pathname==='/api/editor/voice'){
        if(editorClient?.readyState===1){ws.close(1008,'已有连续输入窗口');return;}
        voiceClient?.close(1000,'editor opened');editorClient=ws;
        ws.on('close',()=>{if(editorClient===ws)editorClient=null;});
        const traceId=voiceUrl.searchParams.get('traceId');
        let linkedTrace=workbenchTraces.belongs(traceId,sid)?traceId:options.webLab?null:workbenchTraces.start(sid,'websocket');
        editorBridge=bridgeEditorSpeech(ws,{localSpeaker:options.localSpeaker,editor:editorFor(sid),dispatcher,backgroundSpeech,trace:{get id(){return linkedTrace;},get detailed(){return workbenchTraces.detailed;},detail:(item,step,body)=>workbenchTraces.detail(linkedTrace,item,step,body),audio:(stream,pcm,rate)=>workbenchTraces.audio(linkedTrace,stream,pcm,rate),bind:id=>{if(!workbenchTraces.belongs(id,sid))throw Error('录入Trace不属于当前聊天');linkedTrace=id;},event:(lane,name,data)=>workbenchTraces.event(linkedTrace,lane,name,data),end:status=>workbenchTraces.end(linkedTrace,status)},settings:()=>({...settings(),...effectivePi(settings(),sessions.get(sid).overrides)}),onStop:()=>options.onEditorStop?.(),onSettled:()=>options.onEditorSettled?.(),
          isLive:()=>!sessions.switching&&sessions.activeId===sid&&sessions.generation===generation});
        return;
      }
      if(editorClient?.readyState===1){ws.close(1008,'连续输入窗口正在使用语音，请先关闭');return;}
      if (voiceClient?.readyState === 1) { ws.close(1008, 'Only one voice client is supported'); return; }
      if (options.localSpeaker?.status().enabled || options.localSpeaker?.status().enrolling) {
        ws.close(1008,'只听我说已开启，请使用连续口述入口');return;
      }
      voiceClient=ws;
      const live=()=>sessions.assertLive(sid,generation);
      const scoped=Object.create(engine);
      scoped.get=id=>{const task=engine.get(id);if(task.sessionId!==sid)throw new Error('任务不属于当前聊天');return task;};
      scoped.list=()=>engine.list().filter(t=>t.sessionId===sid);
      scoped.create=input=>{live();const guard=input.requestGuard,configKey=JSON.stringify(effectivePi(settings(),sessions.get(sid).overrides));return engine.create({...input,sessionId:sid,configOverrides:sessions.get(sid).overrides,configVersion:sessions.get(sid).revision,requestGuard:()=>{live();if(configKey!==JSON.stringify(effectivePi(settings(),sessions.get(sid).overrides)))throw Error('执行配置已更新，请重新提交');guard?.();}});};
      scoped.control=(id,...args)=>{live();scoped.get(id);return engine.control(id,...args);};scoped.answer=(id,...args)=>{live();scoped.get(id);return engine.answer(id,...args);};
      const listeners=new Map();scoped.on=(_name,fn)=>{const wrapped=e=>{if(e.sessionId===sid&&!sessions.switching&&sessions.activeId===sid)fn(e);};listeners.set(fn,wrapped);engine.on('event',wrapped);};scoped.off=(_name,fn)=>{engine.off('event',listeners.get(fn)||fn);listeners.delete(fn);};
      bridgeSpeech(ws,{engine:scoped,settings:()=>({...settings(),...effectivePi(settings(),sessions.get(sid).overrides),permissionSource:Object.hasOwn(sessions.get(sid).overrides,'permissionMode')?'chat':'global'}),trace:traces.create(),conversation:sessions.conversation(sid),sessionId:sid,generation,isLive:()=>!sessions.switching&&sessions.activeId===sid&&sessions.generation===generation});
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? 3210, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const heartbeat = setInterval(() => { for (const res of clients) res.write(': heartbeat\n\n'); }, 15000);
  heartbeat.unref();
  return { server, engine, store, origin, token, dataDir,sessions,editors,dispatcher,workbenchTraces,backgroundSpeech,openAgent,
    recordTaskPlayback(data){
      if(!workbenchTraces.detailed||!data||typeof data.responseId!=='string'||JSON.stringify(data).length>8000)return;
      const item=dispatcher.state.items.find(i=>data.responseId.startsWith('task-'+i.id+'-'));if(!item)return;
      workbenchTraces.detail(item.traceId,data.responseId,'playback',data);
    },
    speechBusy(){return !!(voiceClient?.readyState===1 || editorBridge?.capturing || backgroundSpeech?.paused);},
    finishEditor(){return editorBridge?.finish();},
    releaseEditor(){editorBridge?.close();editorBridge=null;editorClient?.terminate();editorClient=null;},
    releaseVoice(){voiceClient?.close(1000,'editor opened');},
    async close() { dispatcher.stopNavigation();approvalBridge?.close('shutdown');backgroundSpeech?.close();await engine.shutdown();dispatcher.close(); clearTimeout(taskBroadcast);clearInterval(heartbeat); voiceClient?.close();editorClient?.close();for(const editor of editors.values()){editor.interrupt();editor.dispose();} await traces.close();for (const res of clients) res.end(); wss.close(); await new Promise(r => server.close(r)); workbenchTraces.close();store.close(); } };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await createServer();
  await fs.writeFile(path.join(privateDir, 'dev-session.json'), JSON.stringify({ origin: app.origin, token: app.token }), { mode: 0o600 });
  console.log(`Backend ready at ${app.origin}; use desktop app for authenticated UI. Dev session stored privately.`);
}
