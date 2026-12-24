const {t}=require('../web/i18n.js');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {ModelStore,selected,files}=require('./speech-models.cjs');

const ports={asr:19877,tts:19878};
class PublicSpeech {
  constructor(root,directory,request,notify){
    this.root=root;
    this.store=new ModelStore(directory,request);
    this.notify=notify;
    this.children=new Map();
  }
  status(){
    const devices=Object.fromEntries([...this.children].filter(([,w])=>w.device).map(([role,w])=>[role,w.device]));
    return {devices,models:this.store.inventory(),loading:!!this.pending,error:this.error||'',ready:this.ready===true};
  }
  async stop(role){
    const worker=this.children.get(role);
    if(!worker)return;
    this.children.delete(role);
    worker.child.kill();
    await worker.closed;
  }
  async start(role,choice,cpu=false){
    const key=choice[role];
    if(this.children.get(role)?.key===key)return;
    await this.stop(role);
    if(key==='off'||this.closed)return;
    const child=spawn(path.join(this.root,'runtime/python.exe'),['-I','-B',path.join(this.root,'demo_speech.py'),cpu?role+'-cpu':role],{
      cwd:this.root,windowsHide:true,stdio:'ignore',env:{
        ...process.env,TALK_MODEL_DIR:this.store.directory,
        TALK_ASR_FILE:files[choice.asr].file,TALK_TTS_FILE:files[choice.tts]?.file||'',
        TALK_ASR_PORT:String(ports.asr),TALK_TTS_PORT:String(ports.tts)
      }
    });
    const worker={key,child,closed:new Promise(resolve=>child.once('close',resolve))};
    child.on('error',()=>{});
    this.children.set(role,worker);
    let available=false;
    worker.closed.then(()=>{
      if(this.children.get(role)!==worker)return;
      this.children.delete(role);
      if(available&&!this.closed){
        this.ready=false;
        this.error='语音模型意外退出，请在设置里重新加载。';
        this.notify(this.status());
      }
    });
    const end=Date.now()+90000;
    const label=role==='asr'?'语音识别':'语音播报';
    while(this.children.get(role)===worker && Date.now()<end){
      const health=await fetch('http://127.0.0.1:'+ports[role]+'/health',{signal:AbortSignal.timeout(700),redirect:'error'}).then(r=>r.json()).catch(()=>null);
      if(health?.ready&&health.role===role&&health.pid===child.pid){
        worker.device=health.adapter||health.device||'CPU';
        available=true;
        return;
      }
      if(health&&health.pid!==child.pid){
        await this.stop(role);
        throw Error(label+'端口正被其他程序使用，请退出其他 Wilco 实例再重试。');
      }
      await wait(200);
    }
    await this.stop(role);
    if(this.closed)return;
    if(!cpu)return this.start(role,choice,true);
    throw Error(label+'模型未能启动，请检查可用内存，或在设置里换用其他模型。');
  }
  async load(choice){
    if(this.pending)throw Error('模型正在加载，请稍候。');
    const inventory=this.store.inventory();
    if(selected(choice).some(key=>!inventory[key].installed))throw Error('请先下载所选模型。');
    this.ready=false;
    this.error='';
    this.pending=Promise.allSettled(['asr','tts'].map(role=>this.start(role,choice)));
    this.notify(this.status());
    try{
      const results=await this.pending;
      const failure=results.find(r=>r.status==='rejected');
      if(failure)throw failure.reason;
      this.ready=true;
    }catch(error){this.error=error.message;throw error;}
    finally{this.pending=null;this.notify(this.status());}
  }
  close(){
    this.closed=true;
    for(const role of this.children.keys())void this.stop(role);
  }
}

function connectSpeech({electron,app,window,settings,canSwitch,changed}){
  const {net,ipcMain,dialog}=electron;
  const emit=(channel,data)=>{if(!window.isDestroyed())window.webContents.send(channel,data);};
  const root=app.isPackaged?path.join(process.resourcesPath,'speech-demo'):path.resolve(__dirname,'../artifacts/speech-demo');
  const speech=new PublicSpeech(root,path.join(settings.privateDir,'models'),net.fetch.bind(net),value=>emit('model-state',value));
  let download,lesson;
  const handle=(name,callback)=>ipcMain.handle(name,(event,...args)=>{
    if(event.sender!==window.webContents)throw Error('请从 Wilco 设置中操作。');
    return callback(...args);
  });
  handle('lesson-cancel',()=>lesson?.abort());
  handle('lesson-transcribe',async audio=>{
    if(!speech.ready||speech.pending)throw Error('请先准备语音模型。');
    lesson?.abort();
    const control=lesson=new AbortController();
    try{
      return await require('./practice.cjs').transcribeLesson(audio,ports.asr,control.signal,settings.loadSettings().speechLanguage);
    }finally{
      if(lesson===control)lesson=null;
    }
  });
  handle('model-status',()=>speech.status());
  handle('model-cancel',()=>download?.abort());
  handle('model-install',async(choice,offline)=>{
    if(download||speech.pending)throw Error('模型正在准备中。');
    const control=download=new AbortController();
    try{
      let folder;
      if(offline){
        const picked=await dialog.showOpenDialog(window,{properties:['openDirectory'],title:t('选择存放 GGUF 模型的文件夹')});
        if(picked.canceled)return null;
        folder=picked.filePaths[0];
      }
      let last=0;
      await speech.store.install(choice,{folder,signal:control.signal,progress:event=>{
        if(Date.now()-last<120&&event.phase!=='ready')return;
        last=Date.now();
        emit('model-progress',event);
      }});
      return speech.status();
    }catch(error){
      if(control.signal.aborted)return null;
      throw error;
    }finally{download=null;}
  });
  handle('model-apply',async choice=>{
    if(download||!canSwitch())throw Error('请先结束当前录入、下载或正在执行的任务。');
    const previous=settings.loadSettings().speechModels;
    try{
      await speech.load(choice);
      settings.saveSettings({speechModels:choice,editorSpeechOutput:choice.tts==='off'?'off':'auto'});
      changed();
    }catch(error){
      if(previous&&!speech.pending&&!speech.closed)await speech.load(previous).catch(()=>{});
      throw error;
    }
    return speech.status();
  });
  app.once('before-quit',()=>{lesson?.abort();download?.abort();speech.close();});
  const initial=settings.loadSettings().speechModels;
  if(initial)void speech.load(initial).catch(error=>{speech.error=error.message;emit('model-state',speech.status());});
  return speech;
}
module.exports={PublicSpeech,connectSpeech};
