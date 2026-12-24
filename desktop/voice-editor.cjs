const {t}=require('../web/i18n.js');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {TaskFeedbackWindow}=require('./task-feedback.cjs');

class EditorWindow {
  constructor({electron,backend,mainWindow,driver,speechConnection,health,onboarding=false,onOpen=()=>{},onCapture=()=>{}}) {
    Object.assign(this,{electron,backend,mainWindow,driver,speechConnection,health,onOpen,onCapture});
    this.ring=[];this.sharedActive=false;this.hideGeneration=0;
    this.feedbackWindow=new TaskFeedbackWindow({electron,backend,mainWindow,health,onboarding});
    this.handlers=[];this.binding=null;this.receipts=new Map();this.layout='compact';this.openGeneration=0;
    const handle=(name,fn)=>{electron.ipcMain.handle(name,(event,...args)=>{
      if(event.sender!==this.window?.webContents&&!(name==='editor-open'&&event.sender===mainWindow.webContents))throw Error('Unknown editor sender');
      return fn(...args);
    });this.handlers.push(name);};
    handle('editor-open',async()=>{if(this.feedbackWindow.onboarding)throw Error('请先完成首次设置');const result=await this.open({startCapture:true});mainWindow.hide();return result;});
    handle('editor-ensure',async()=>{
      const started=Date.now();this.record('capture','connection.prepare');
      try {
        const value=await speechConnection.ensure();
        this.record('capture','connection.prepared',{durationMs:Date.now()-started});
        return value;
      } catch(error) {
        this.record('capture','connection.failed',{code:'service_connection',errorCode:error.code,stage:error.stage,reason:error.message,durationMs:Date.now()-started});
        this.backend.workbenchTraces?.end(this.traceId,'failed');
        throw error;
      }
    });
    handle('editor-capture-state',state=>{this.record('capture','device.state',{status:state});this.capturing=state==='connected'||state==='connecting';this.feedbackWindow.setSuppressed(this.capturing);this.onCapture(state);});
    handle('editor-shared-begin',()=>this.beginShared());
    handle('editor-shared-end',()=>{this.sharedActive=false;});
    handle('editor-close',()=>this.hide());
    handle('editor-stopped',generation=>{
      if (generation === this.stopGeneration) this.hideAfterStop();
    });
    handle('editor-hidden',generation=>{if(generation===this.hideGeneration){clearTimeout(this.hideTimer);this.hideTimer=null;}});
    handle('editor-layout',layout=>this.setLayout(layout));
    handle('editor-workspace',()=>{this.hide();mainWindow.show();mainWindow.focus();mainWindow.webContents.send('task-history-open',{});});
    handle('editor-focus',()=>{this.setLayout('expanded');this.window.setFocusable(true);this.window.focus();return {editing:true};});
    handle('editor-target',()=>this.targetView());
    handle('editor-trace',()=>this.traceId);
    handle('editor-insert',version=>this.insert(version));
    handle('editor-copy',version=>{electron.clipboard.writeText(this.document(version).text);return {copied:true};});
    handle('editor-use',version=>{
      const doc=this.document(version);
      mainWindow.webContents.send('editor-use',doc.text);this.hide();mainWindow.show();mainWindow.focus();
      return {placed:true};
    });
  }
  feedPCM(audio,range){
    if(!range)return;
    if(this.audioGeneration!==range.generation){this.audioGeneration=range.generation;this.ring=[];if(this.sharedActive){this.sharedActive=false;this.window?.webContents.send('editor-shared-error','唤醒采音已重置，请重新开始');}}
    const frame={audio,...range};this.ring.push(frame);
    const retainFrom=this.wakePreparing?Math.max(this.wakeCutoff,range.end-240000):range.end-80000;
    while(this.ring.length&&this.ring[0].end<retainFrom)this.ring.shift();
    if(this.sharedActive)this.window?.webContents.send('editor-pcm',frame);
  }
  async wake(keyword){
    if(this.settling)return; // Do not replace an in-flight review with a new recording.
    // Repeated wake never stops a running recording.
    if(this.capturing){
      this.record('desktop','wake.resume',{status:this.window?.isVisible()?'visible':'hidden'});
      if(!this.window||this.window.isDestroyed()){
        this.capturing=false;this.sharedActive=false;this.onCapture('idle');
      }else{
        this.reveal();
        this.window.webContents.send('editor-show',{startCapture:true});
        this.onCapture('connected');return;
      }
    }
    let end=Math.round((Number(keyword?.audioPositionMs)+Number(keyword?.audioDurationMs))*16);
    const last=this.ring.at(-1);
    const receipt=keyword?.receivedSamples;
    if(keyword?.generation!==undefined&&keyword.generation!==this.audioGeneration)throw Error('唤醒采音已更新，请重新唤醒');
    if(Number.isSafeInteger(receipt)&&last&&(receipt<last.end-32000||receipt>last.end))throw Error('唤醒音频未能接续，请重新唤醒');
    this.wakePreroll=false;
    if(!Number.isFinite(end)||!last||end<last.end-32000||end>last.end+1600||Number.isSafeInteger(receipt)&&end<receipt-16000){
      // sherpa resets decoder token timestamps after trailing silence. Its PCM
      // receipt remains absolute; retain the complete wake and following speech
      // rather than pretending the segment timestamp is an absolute cutoff.
      if(keyword?.engine!=='sherpa-onnx'||!Number.isSafeInteger(receipt)||!last||receipt<last.end-32000||receipt>last.end||keyword.generation!==this.audioGeneration)
        throw Error('唤醒音频未能接续，请重新唤醒或使用录入快捷键');
      end=Math.max(this.ring[0].start,receipt-Math.max(32000,Math.min(64000,Number(keyword.audioDurationMs||0)*16+16000)));
      this.wakePreroll=true;
    }
    this.startTrace('wake');
    this.record('desktop','wake.detected',{durationMs:keyword.audioDurationMs,bufferedPrefix:this.wakePreroll,receivedSamples:receipt});
    this.wakeCutoff=end;this.wakeGeneration=this.audioGeneration;this.wakePreparing=true;
    return this.open({startCapture:true,shared:true});
  }
  beginShared(){
    if(this.wakeGeneration!==this.audioGeneration)throw Error('唤醒采音已变化，请重新唤醒');
    const frames=this.ring.filter(f=>f.end>this.wakeCutoff).map(f=>{
      const skip=Math.max(0,this.wakeCutoff-f.start),pcm=Buffer.from(f.audio,'base64');
      return {...f,start:f.start+skip,audio:pcm.subarray(skip*2).toString('base64')};
    });
    if(this.ring.length&&this.ring[0].start>this.wakeCutoff)throw Error('唤醒后的开头音频已超出缓存，请重新开始');
    this.wakePreparing=false;this.sharedActive=true;return {frames,generation:this.audioGeneration,cutoff:this.wakeCutoff,wakePreroll:this.wakePreroll};
  }
  targetView(){return this.binding?{available:true,title:this.binding.value.title,id:this.binding.id}:{available:false,title:t('未绑定外部输入框；可复制或放入聊天')};}
  startTrace(trigger) {
    if(this.traceId)this.backend.workbenchTraces?.end(this.traceId,'interrupted');
    this.traceId=this.backend.workbenchTraces?.start(this.backend.sessions.activeId,trigger);
  }
  record(lane,name,data) {this.backend.workbenchTraces?.event(this.traceId,lane,name,data);}
  document(version){
    const editor=this.backend.editors.get(this.backend.sessions.activeId),doc=editor?.view();
    if(!doc||doc.status!=='finalized'||doc.incomplete||doc.processing||doc.version!==version||!doc.text.trim())
      throw Error('请先完成并核对当前文稿');
    return doc;
  }
  async insert(version){
    const doc=this.document(version),binding=this.binding;
    if(!binding||binding.chatId!==this.backend.sessions.activeId)throw Error('目标未绑定或聊天已变化；请返回目标输入框并使用录入快捷键绑定');
    const key=doc.id+':'+doc.version+':'+binding.value.window+':'+binding.value.id;
    if(this.receipts.has(key))return this.receipts.get(key);
    if(this.delivering)throw Error('正在交付，请勿重复操作');
    this.delivering=true;
    // An unknown outcome remains a receipt and is never blindly reissued.
    const pending={verified:false,dispatchStatus:'unknown',message:'交付结果待核验，未重复写入'};
    this.receipts.set(key,pending);if(this.receipts.size>128)this.receipts.delete(this.receipts.keys().next().value);
    try{
      if(this.backend.engine.active&&this.backend.engine.get(this.backend.engine.active.id).permissions?.desktop)
        throw Object.assign(Error('桌面任务仍在运行，请先暂停后交付'),{dispatchStatus:'not_dispatched'});
      const result=await this.driver.inspectCall({action:'editor_insert',binding:binding.value,text:doc.text});
      const receipt={...result,message:result.verified?'已写入绑定输入框':'输入结果未知，请先核对目标'};
      this.receipts.set(key,receipt);if(result.verified)this.binding=null;
      return receipt;
    }catch(error){
      if(error.dispatchStatus==='not_dispatched')this.receipts.delete(key);
      throw Error(error.message+(error.dispatchStatus==='not_dispatched'?'':'；结果未知，请核对，未自动重试'));
    }finally{this.delivering=false;}
  }
  area(bounds){
    const screen=this.electron.screen;
    return (bounds?screen.getDisplayMatching(bounds):screen.getDisplayNearestPoint(screen.getCursorScreenPoint())).workArea;
  }
  reveal(){
    const win=this.window;if(!win||win.isDestroyed())return;
    if(win.isMinimized?.())win.restore();
    win.setAlwaysOnTop(true,'screen-saver');
    win.showInactive();win.moveTop();
  }
  setLayout(layout){
    this.layout=layout==='expanded'?'expanded':'compact';
    if(!this.window||this.window.isDestroyed())return;
    if(this.layout==='compact')this.window.setFocusable(false);
    const b=this.window.getBounds(),a=this.area(b);
    const width=Math.min(this.layout==='expanded'?620:620,a.width);
    const height=Math.min(this.layout==='expanded'?560:110,a.height);
    this.window.setBounds({x:Math.round(Math.max(a.x,Math.min(b.x+(b.width-width)/2,a.x+a.width-width))),
      y:Math.round(Math.max(a.y,Math.min(b.y+b.height-height,a.y+a.height-height))),width,height});
    return {layout:this.layout};
  }
  stop(keyword) {
    if (!this.capturing) return;
    // SAPI grammar matches are hints, not authority to cut a live dictation.
    // Only the independent ASR final/control parser may finish a spoken round.
    if(keyword){
      this.record('desktop','stop.candidate',{text:keyword.text,confidence:keyword.confidence,source:'windows_grammar',accepted:false});
      this.onCapture('connected');return;
    }
    // Keep the composer available until final review decides whether to ask.
    void this.backend.finishEditor?.();
  }
  stopping() {
    if (this.stopTimer) return;
    this.capturing=false;
    this.record('desktop','stop.native');
    this.sharedActive=false;
    this.onCapture('idle');
    this.settling=true;
    this.stopGeneration=(this.stopGeneration||0)+1;
    const generation=this.stopGeneration;
    this.window?.webContents.send('editor-stopping',generation);
    // The main process also hides the surface when the renderer cannot animate.
    this.stopTimer=setTimeout(()=>this.hideAfterStop(),240);
  }
  hideAfterStop() {
    clearTimeout(this.stopTimer);
    this.stopTimer=null;
    const win=this.window;
    if (!this.settling || !win || win.isDestroyed()) return;
    if(!win.isVisible())return;
    win.hide();
    this.record('desktop','window.hidden',{reason:'voice_stop'});this.feedbackWindow.setSuppressed(false);
  }
  settled(){
    if(!this.settling)return;
    this.hideAfterStop();
    this.settling=false;this.stopGeneration++;
    const win=this.window;
    if(!win||win.isDestroyed())return;
    const generation=++this.hideGeneration;
    clearTimeout(this.hideTimer);
    this.hideTimer=setTimeout(()=>{
      this.hideTimer=null;
      if(this.window===win&&!win.isDestroyed()&&!win.isVisible()){win.destroy();this.window=null;}
    },1200);
    this.hideTimer.unref?.();
    win.webContents.send('editor-hide',generation);
  }
  hide(){
    const win=this.window;
    if(win&&!win.isDestroyed())win.hide();
    this.dismissed=true;this.settling=false;this.stopGeneration=(this.stopGeneration||0)+1;
    this.feedbackWindow.setSuppressed(false);
    this.record('desktop','window.hidden',{reason:'dismiss'});
    clearTimeout(this.stopTimer);this.stopTimer=null;
    this.wakePreparing=false;this.sharedActive=false;this.capturing=false;this.onCapture('idle');this.openGeneration++;
    try{this.backend.releaseEditor?.();}
    catch(error){this.record('desktop','editor.releaseError',{message:error.message});}
    if(!win||win.isDestroyed())return;
    clearTimeout(this.hideTimer);const generation=++this.hideGeneration;
    // Renderer cleanup must acknowledge. A wedged renderer is destroyed so its
    // microphone/playback cannot survive behind an invisible window.
    this.hideTimer=setTimeout(()=>{this.hideTimer=null;if(this.window===win&&!win.isDestroyed()&&!win.isVisible()){win.destroy();this.window=null;}},1200);
    this.hideTimer.unref?.();win.webContents.send('editor-hide',generation);
  }
  prepare(){
    if(this.preparing)return this.preparing;
    if(this.window&&!this.window.isDestroyed())return Promise.resolve();
    const {BrowserWindow}=this.electron,a=this.area();
    this.window=new BrowserWindow({width:620,height:110,x:Math.round(a.x+(a.width-620)/2),y:a.y+a.height-134,
        minWidth:360,minHeight:100,frame:false,show:false,focusable:false,skipTaskbar:true,resizable:false,
        transparent:true,backgroundColor:'#00000000',alwaysOnTop:true,
        webPreferences:{preload:path.join(__dirname,'editor-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
      this.health?.registerWindow(this.window,'voice-editor',{context:()=>({traceId:this.traceId,stage:this.backend.editors.get(this.backend.sessions.activeId)?.state.status||'idle'})});
      this.window.webContents.on('before-input-event',(event,input)=>{if(input.key==='Escape'){event.preventDefault();this.hide();}});
      this.window.webContents.on('context-menu',()=>this.electron.Menu.buildFromTemplate([
        {label:t('关闭悬浮窗'),click:()=>this.hide()},
        {label:t('编辑文稿'),click:()=>{this.window.setFocusable(true);this.window.focus();}},
        {label:t('查看任务'),click:()=>{this.hide();this.mainWindow.show();this.mainWindow.focus();this.mainWindow.webContents.send('task-history-open',{});}},
        {label:t('查看本轮录入'),click:()=>{const doc=this.backend.editors.get(this.backend.sessions.activeId)?.view();this.mainWindow.show();this.mainWindow.focus();this.mainWindow.webContents.send('task-history-open',{page:'recordings',id:doc?.id});}},
        {label:t('退出 Wilco'),click:()=>this.electron.app.quit()}
      ]).popup({window:this.window}));
      this.window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      this.window.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith(this.backend.origin+'/'))e.preventDefault();});
      this.window.on('close',e=>{if(!this.disposed){e.preventDefault();this.hide();}});
      this.window.on('unresponsive',()=>this.record('ui','renderer.unresponsive'));
      this.window.on('responsive',()=>this.record('ui','renderer.responsive'));
      this.window.webContents.on('render-process-gone',(_event,details)=>this.record('ui','renderer.failed',{code:details.reason}));
      this.preparing=this.window.loadURL(this.backend.origin+'/editor.html').finally(()=>{this.preparing=null;});
      return this.preparing;
  }
  async open({toggleCapture=false,startCapture=false,shared=false}={}){
    if(this.settling)return this.targetView();
    this.dismissed=false;
    this.feedbackWindow.setSuppressed(true);
    if(!shared&&(startCapture||toggleCapture&&!this.capturing||!this.traceId))this.startTrace(toggleCapture?'shortcut':'window');
    if(this.hideTimer){
      // Give a responsive page time to acknowledge a just-requested close.
      // Recreate only when that acknowledgement actually fails to arrive.
      const deadline=Date.now()+120;
      while(this.hideTimer&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
      if(this.hideTimer){clearTimeout(this.hideTimer);this.hideTimer=null;this.window?.destroy();this.window=null;}
    }
    await this.prepare();
    if(this.disposed)return;
    if(this.window.isVisible()){
      this.window.webContents.send('editor-show',{toggleCapture,startCapture,shared});return this.targetView();
    }
    clearTimeout(this.hideTimer);const generation=++this.openGeneration,chatId=this.backend.sessions.activeId;
    this.onOpen();this.backend.releaseVoice();this.binding=null;
    const a=this.area(),b=this.window.getBounds();
    this.window.setPosition(Math.round(a.x+(a.width-b.width)/2),Math.round(a.y+a.height-b.height-24));
    this.window.setFocusable(false);this.reveal();
    this.record('desktop','window.shown');
    this.window.webContents.send('editor-show',{toggleCapture,startCapture,shared});
    // Connection/target preparation must not delay the first visible frame; never opens a microphone.
    void this.speechConnection.ensure().catch(()=>{});
    try{
      const value=await this.driver.inspectCall({action:'editor_bind'});
      if(Number(value.pid)===process.pid)throw Error('当前是Wilco窗口');
      if(generation===this.openGeneration&&chatId===this.backend.sessions.activeId)
        this.binding={id:randomUUID(),value,chatId};
    }catch{}
    if(generation===this.openGeneration)this.window.webContents.send('editor-target-state',this.targetView());
    return this.targetView();
  }
  showFeedback(feedback){
    if(this.dismissed)return;
    const state=this.backend.editors.get(feedback.sessionId)?.state;
    if(this.settling&&feedback.kind==='question'&&state?.status==='awaiting_clarification'&&state.question?.sourceId===feedback.sourceId){
      clearTimeout(this.stopTimer);this.stopTimer=null;this.stopGeneration++;this.settling=false;
      this.feedbackWindow.setSuppressed(true);
      this.window?.webContents.send('editor-resume-question');
      this.reveal();
    }
    void this.feedbackWindow.show(feedback).catch(error=>this.record('ui','feedback.failed',{code:error.code||'feedback_window'}));
  }
  dispose(){clearTimeout(this.stopTimer);clearTimeout(this.hideTimer);this.feedbackWindow.dispose();this.disposed=true;for(const name of this.handlers)this.electron.ipcMain.removeHandler(name);this.traceWindow?.destroy();this.window?.destroy();}
}
module.exports={EditorWindow};
