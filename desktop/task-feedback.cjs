const {t}=require('../web/i18n.js');
const path=require('node:path'),fs=require('node:fs');

class TaskFeedbackWindow {
  constructor({electron,backend,mainWindow,health,onboarding=false,autoCollapseMs=8000}){
    Object.assign(this,{electron,backend,mainWindow,health,onboarding,autoCollapseMs});this.generation=0;this.mode='compact';this.handlers=[];this.activeSeen=new Set();
    this.file=backend.dataDir?path.join(backend.dataDir,'task-bubble.json'):null;
    try{this.saved=JSON.parse(fs.readFileSync(this.file,'utf8'));}catch{this.saved={};}
    const handle=(name,fn)=>{electron.ipcMain.handle(name,(event,...args)=>{if(event.sender!==this.window?.webContents)throw Error('Unknown feedback sender');return fn(...args);});this.handlers.push(name);};
    handle('task-feedback-open',id=>this.openTarget(id));handle('task-feedback-home',()=>this.openHome());handle('task-feedback-layout',mode=>this.setMode(mode));handle('task-feedback-hide',()=>this.hide(true));
    handle('task-feedback-move',(dx,dy)=>{if(!Number.isFinite(dx)||!Number.isFinite(dy)||Math.abs(dx)>2000||Math.abs(dy)>2000)return;const b=this.window.getBounds(),a=this.electron.screen.getDisplayMatching(b).workArea;this.window.setPosition(Math.max(a.x,Math.min(b.x+dx,a.x+a.width-b.width)),Math.max(a.y,Math.min(b.y+dy,a.y+a.height-b.height)));});
    handle('task-feedback-audio-state',data=>{if(data?.state==='progress'){backend.backgroundSpeech?.acknowledge(data.responseId,'progress',data.samples);return;}if(['complete','failed'].includes(data?.state)){backend.backgroundSpeech?.acknowledge(data.responseId,data.state);if(data.responseId===this.playingResponse){this.playingResponse=null;this.scheduleCollapse();}}});
    handle('task-feedback-audio-metric',data=>backend.recordTaskPlayback?.(data));
    handle('task-feedback-select',id=>{if(!this.history().some(i=>i.id===id))throw Error('任务不可用');this.selectedId=id;this.pinned=true;this.mode='expanded';this.explicitlyHidden=false;return this.update();});
    handle('task-feedback-control',async(id,action,text)=>{
      const item=this.history().find(i=>i.id===id);if(!item)throw Error('任务不可用');const chatId=backend.sessions.activeId;
      if(action==='open_agent')await backend.openAgent(item);
      else if(action==='resume')await backend.dispatcher.continueTask(chatId,item.taskId);
      else if(['answer','approve','deny'].includes(action)){
        if(!item.executionId)throw Error('执行实例不可用');const execution=backend.engine.get(item.executionId),pending=execution.pending;
        if(!pending||text?.questionId!==pending.id)throw Error('问题已更新，请回答当前问题');
        const value=typeof text?.value==='string'?text.value.trim():'';
        if(action==='answer'&&!value)throw Error('请填写回答');
        if(action!=='answer'&&pending.kind!=='approval')throw Error('当前问题不是操作审批');
        backend.engine.answer(item.executionId,pending.id,value,action==='approve'||action==='answer'&&value==='批准');
      }
      else if(['pause','cancel'].includes(action))backend.dispatcher.control({chatId,taskId:item.taskId,action});else throw Error('操作无效');
      await this.update();return {done:true};
    });
    this.refresh=()=>void this.update().catch(error=>backend.workbenchTraces?.event(this.items()[0]?.traceId,'ui','bubble.failed',{code:error.name}));backend.dispatcher?.on?.('state',this.refresh);backend.engine?.on?.('tasks',this.refresh);
    queueMicrotask(this.refresh);
  }
  items(){const latest=new Map();for(const item of this.history())if(['queued','starting','running','waiting','pausing'].includes(item.status))latest.set(item.taskId,item);return [...latest.values()];}
  history(){return (this.backend.dispatcher?.state.items||[]).filter(i=>{try{return !this.backend.dispatcher.task(i.taskId).deletedAt&&this.backend.dispatcher.task(i.taskId).chatId===this.backend.sessions.activeId;}catch{return false;}});}
  activate(){
    this.onboarding=false;
    this.refresh();
  }
  async openHistory(){
    if(this.disposed)throw Error('悬浮任务窗口已退出');
    this.explicitlyHidden=false;this.pinned=true;this.mode='expanded';clearTimeout(this.collapseTimer);
    await this.update();const win=this.window;if(!win||win.isDestroyed())throw Error('悬浮任务窗口暂不可用，请重试');
    if(win.isMinimized?.())win.restore();win.setIgnoreMouseEvents(false);win.show();win.moveTop();win.focus();
  }
  scheduleCollapse(){
    clearTimeout(this.collapseTimer);this.collapseTimer=setTimeout(()=>{if(this.disposed||this.pinned||this.explicitlyHidden||this.playingResponse||this.items().length)return;this.latest=null;this.setMode('compact');},this.autoCollapseMs);this.collapseTimer.unref?.();
  }
  async prepare(){
    if(this.disposed)return;
    if(this.loading)return this.loading;if(this.window&&!this.window.isDestroyed())return;
    const area=this.electron.screen.getPrimaryDisplay().workArea,w=Math.min(Math.max(this.saved.width||0,430),area.width),h=Math.min(Math.max(this.saved.height||0,400),area.height);
    const win=this.window=new this.electron.BrowserWindow({width:w,height:h,minWidth:340,minHeight:260,maxWidth:780,maxHeight:850,
      x:Math.max(area.x,Math.min(this.saved.x??area.x+area.width-w-18,area.x+area.width-w)),y:Math.max(area.y,Math.min(this.saved.y??area.y+area.height-h-18,area.y+area.height-h)),
      show:false,frame:false,transparent:true,alwaysOnTop:true,skipTaskbar:true,focusable:true,resizable:true,
      webPreferences:{preload:path.join(__dirname,'task-feedback-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
    this.appliedSignature=null;this.appliedMode='expanded';
    win.on('closed',()=>{if(this.window===win){this.window=null;this.loading=null;this.appliedSignature=null;}});
    win.webContents.on('render-process-gone',()=>{if(this.disposed)return;if(!win.isDestroyed())win.destroy();this.refresh();});
    this.health?.registerWindow(win,'task-panel',{context:()=>({traceId:this.latest?.traceId||this.backend.dispatcher?.state.items.find(i=>i.id===this.selectedId||i.id===this.latest?.sourceId)?.traceId})});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(event,url)=>{if(!url.startsWith(this.backend.origin+'/'))event.preventDefault();});
    win.on('close',event=>{if(!this.disposed){event.preventDefault();this.setMode('compact');}});
    const save=()=>{clearTimeout(this.saveTimer);this.saveTimer=setTimeout(()=>{if(this.appliedMode==='expanded'&&!win.isDestroyed()){this.saved=win.getBounds();if(this.file)try{fs.writeFileSync(this.file,JSON.stringify(this.saved));}catch{}}},150);this.saveTimer.unref?.();};
    win.on('move',save);win.on('resize',save);
    win.webContents.on('context-menu',()=>this.electron.Menu.buildFromTemplate([
      {label:t('打开任务主页'),click:()=>this.openHome()},
      {label:t('收起到小球'),enabled:this.mode!=='compact',click:()=>this.setMode('compact')},
      {label:t('隐藏悬浮球'),click:()=>this.hide(true)}
    ]).popup({window:win}));
    this.loading=win.loadURL(this.backend.origin+'/task-feedback.html').catch(error=>{if(!win.isDestroyed())win.destroy();throw error;}).finally(()=>{if(this.window===win||!this.window)this.loading=null;});await this.loading;
  }
  async update(){
    if(this.onboarding||this.disposed||this.explicitlyHidden)return;
    await this.prepare();if(this.disposed||this.explicitlyHidden)return;
    const items=this.items(),fresh=this.latest&&Date.now()-(this.latest.at||0)<12000;
    const activeIds=new Set(items.map(i=>i.id)),newTask=items.some(i=>!this.activeSeen.has(i.id));this.activeSeen=activeIds;
    if(newTask)clearTimeout(this.collapseTimer);
    if(this.mode==='expanded'&&!items.length&&!fresh&&!this.pinned&&!this.playingResponse)this.mode='compact';
    const mode=this.suppressed&&!this.pinned?'compact':this.mode;
    this.applyMode(mode);
    const tasks=this.history().slice(-80).reverse().map(i=>{let task,execution;try{task=this.backend.dispatcher.task(i.taskId);execution=i.executionId?this.backend.engine.get(i.executionId):null;}catch{}
      const status=({review:'completed',succeeded:'completed',cancelling:'pausing'})[execution?.status]||execution?.status||i.status;
      const active=['queued','starting','running','waiting','pausing'].includes(status),activity=execution?.activity;
      const activityPhase=activity&&activity.version===execution?.version&&(!active||!activity.terminal)?activity.phase:null;
      const phase=active?(activityPhase||(!activity?.terminal?execution?.phase?.label:null)):null;
      const reason=execution?.resourceWait?.message||i.resourceWait?.message||this.backend.dispatcher.queueInfo?.({...i,status}).waitingReason;
      return {id:i.id,title:task?.title||i.requirements,status,phase:reason||phase||({queued:'排队中',paused:'已暂停',blocked:'需要处理',completed:'已返回结果',failed:'未完成',cancelled:'已取消',starting:'准备中',running:'处理中',waiting:'需要你回答'})[status]||status,
        requirements:i.requirements,result:i.result||execution?.result||'',note:i.note||execution?.note||'',question:execution?.pending?.question||i.pending?.question||'',agentBackend:execution?.agentBackend,threadId:execution?.adapterState?.threadId,desktopControlled:['submitting','queued','running'].includes(execution?.adapterState?.desktopQueue?.status),kind:execution?.pending?.kind,questionId:execution?.pending?.id,executionId:i.executionId,taskId:i.taskId};});
    const approval=tasks.find(t=>t.kind==='approval'&&t.status==='waiting'&&t.questionId&&!this.seenQuestions?.has(t.questionId));
    if(approval){(this.seenQuestions??=new Set()).add(approval.questionId);while(this.seenQuestions.size>256)this.seenQuestions.delete(this.seenQuestions.values().next().value);this.selectedId=approval.id;this.mode='expanded';if(!this.suppressed)this.applyMode('expanded');}
    if(!tasks.some(t=>t.id===this.selectedId))this.selectedId=fresh&&tasks.some(t=>t.id===this.latest.sourceId)?this.latest.sourceId:tasks[0]?.id;
    this.window.webContents.send('task-feedback',{mode:approval&&!this.suppressed?'expanded':mode,suppressed:this.suppressed===true,tasks,activeIds:items.map(i=>i.id),activeCount:items.length,selectedId:this.selectedId,feedback:fresh?this.latest:null});this.window.setAlwaysOnTop(true,'screen-saver');if(this.window.isMinimized?.())this.window.restore();if(!this.window.isVisible())this.window.showInactive();
  }
  async show(feedback){
    if(this.disposed||!this.backend.dispatcher?.state.items.some(i=>i.id===feedback.sourceId))return;
    this.latest={...feedback,at:Date.now()};if(!this.pinned){this.selectedId=feedback.sourceId;this.mode='expanded';}clearTimeout(this.expiry);this.expiry=setTimeout(this.refresh,12100);this.expiry.unref?.();await this.update();this.scheduleCollapse();
  }
  async audio(event){
    if(this.disposed)return;
    this.audioQueue=(this.audioQueue||Promise.resolve()).catch(()=>{}).then(()=>this.deliverAudio(event));return this.audioQueue;
  }
  async deliverAudio(event){
    if(this.disposed)return;
    await this.prepare();if(this.disposed)return;
    if(event.type==='editor_audio_start'){
      this.playingResponse=event.responseId;clearTimeout(this.collapseTimer);if(!this.pinned)this.mode='expanded';
      const item=this.backend.dispatcher?.state.items.find(i=>i.id===event.workItemId||i.taskId===event.taskId);
      if(event.approval&&item){this.selectedId=item.id;this.mode='expanded';}
      if(item){this.latest={kind:'result',sourceId:item.id,text:event.speechText||event.taskTitle,at:Date.now()};clearTimeout(this.expiry);this.expiry=setTimeout(this.refresh,12100);this.expiry.unref?.();await this.update();}
    }
    if(event.type==='editor_audio_cancel'){this.playingResponse=null;this.scheduleCollapse();}
    if(!this.disposed)this.window.webContents.send('task-audio',{...event,diagnostics:this.backend.workbenchTraces?.detailed===true});
  }
  setSuppressed(value){if(this.suppressed===value)return;this.suppressed=value;this.refresh();}
  setMode(mode){
    this.mode=['compact','peek'].includes(mode)?mode:'expanded';this.pinned=this.mode==='expanded';this.refresh();
  }
  applyMode(mode){
    const compactWidth=58;
    const signature=mode;
    if(signature===this.appliedSignature)return;
    this.appliedSignature=signature;
    this.appliedMode=mode;
    const b=this.window.getBounds(),a=this.electron.screen.getDisplayMatching(b).workArea,compact=mode==='compact',peek=mode==='peek',w=compact?Math.min(a.width,compactWidth):peek?Math.min(a.width,320):Math.min(a.width,Math.max(this.saved.width||0,430)),h=compact?58:peek?Math.min(a.height,300):Math.min(a.height,Math.max(this.saved.height||0,400));
    this.window.setMinimumSize(compact?58:peek?200:340,compact?58:peek?160:260);this.window.setResizable(!compact&&!peek);this.window.setBounds({x:Math.max(a.x,Math.min(b.x+b.width-w,a.x+a.width-w)),y:Math.max(a.y,Math.min(b.y+b.height-h,a.y+a.height-h)),width:w,height:h});
  }
  openHome(){this.setMode('compact');if(this.mainWindow.isMinimized?.())this.mainWindow.restore();this.mainWindow.show();this.mainWindow.focus();this.mainWindow.webContents?.send('task-history-open',{page:'tasks'});}
  openTarget(id){
    const item=this.backend.dispatcher?.state.items.find(i=>i.id===(id||this.latest?.sourceId||this.items()[0]?.id));
    const documentId=this.latest?.documentId;this.setMode('compact');if(this.mainWindow.isMinimized?.())this.mainWindow.restore();this.mainWindow.show();this.mainWindow.focus();this.mainWindow.webContents?.send('task-history-open',{page:item?'tasks':'recordings',id:item?'work_'+item.id:documentId});
  }
  hide(explicit=false){if(explicit){this.pinned=false;this.explicitlyHidden=true;this.mode='compact';this.latest=null;}this.window?.hide();}
  dispose(){if(this.disposed)return;this.disposed=true;clearTimeout(this.expiry);clearTimeout(this.saveTimer);clearTimeout(this.collapseTimer);this.backend.dispatcher?.off?.('state',this.refresh);this.backend.engine?.off?.('tasks',this.refresh);for(const name of this.handlers)this.electron.ipcMain.removeHandler(name);this.window?.destroy();}
}
module.exports={TaskFeedbackWindow};
