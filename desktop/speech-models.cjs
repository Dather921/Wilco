const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {pipeline} = require('node:stream/promises');
const {Transform} = require('node:stream');

const tts = 'Serveurperso/Qwen3-TTS-GGUF/resolve/b7ee2e8c7459c3bea99da23e3d178125a7d1713c/';
const talkers='tardigrade4ai/Qwen3-TTS-GGUF';
const mirrors={
  nano:['SixStons/Fun-ASR-Nano-2512-GGUF','cloudlnk/Fun-ASR-Nano-2512-gguf'],
  qwen:['Brynnhhj/Qwen3-ASR-0.6B-gguf','xiemom/Qwen3-ASR-0.6B-gguf'],
  full:[talkers,'daisen/Qwen3-TTS-GGUF'],
  light:[talkers,'lechaochao/Qwen3-TTS-GGUF_Q8'],
  codec:[talkers,'daisen/Qwen3-TTS-GGUF']
};
function downloadSources(key,item){
  return [
    ...mirrors[key].map((repo,i)=>({name:'魔搭 '+(i+1),url:'https://modelscope.cn/models/'+repo+'/resolve/master/'+item.file})),
    {name:'HF Mirror',url:'https://hf-mirror.com/'+item.repo+item.file},
    {name:'Hugging Face',url:'https://huggingface.co/'+item.repo+item.file}
  ];
}
const files = {
  nano: {
    file:'Fun-ASR-Nano-2512-Q8_0.gguf', bytes:891270912, sha:'681caef6df15a2c0e153b40ca7fe4087fdf65751fa5e6fe605d8a75dff969e61',
    repo:'handy-computer/Fun-ASR-Nano-2512-gguf/resolve/30360f003f99929c1e25c3f6222d02eccb04663c/'
  },
  qwen: {
    file:'Qwen3-ASR-0.6B-Q8_0.gguf', bytes:850423456, sha:'f081b2d5e23bd669d92cc331d722a8a0681943b8e6f34b48996fd5c319b5acd8',
    repo:'handy-computer/Qwen3-ASR-0.6B-gguf/resolve/e4e16599b900eb0cb36e524514756bb92eb092b7/'
  },
  light: {file:'qwen-talker-0.6b-base-Q8_0.gguf', bytes:992615488, sha:'d54dbaf10591421fa764ed630d764efa717ae40cd959bd48c66d4eb1af226426', repo:tts},
  full: {file:'qwen-talker-1.7b-base-Q4_K_M.gguf', bytes:1219245248, sha:'ea393ebaf2167ea23ce9fc18b093822851358a950d7075cd47ab4f6ce23e887d', repo:tts},
  codec: {file:'qwen-tokenizer-12hz-Q8_0.gguf', bytes:291150624, sha:'1883beeed99348fc35e23dd225e9082f93f6f8c109330a33d935baa8acdbfd94', repo:tts}
};
function selected({asr,tts}) {
  if (!['nano','qwen'].includes(asr) || !['light','full','off'].includes(tts)) throw Error('请重新选择语音模型。');
  return tts==='off' ? [asr] : [asr,tts,'codec'];
}
async function digest(file,signal) {
  const hash=createHash('sha256');
  for await (const chunk of fs.createReadStream(file,{signal})) hash.update(chunk);
  return hash.digest('hex');
}
async function transfer(source,temp,item,request,progress,signal) {
  const local=path.isAbsolute(source);
  let offset=local ? 0 : fs.statSync(temp,{throwIfNoEntry:false})?.size || 0;
  if (offset>=item.bytes) offset=0;
  const control=new AbortController();
  const combined=AbortSignal.any([signal,control.signal]);
  let timeout;
  function reset(){
    clearTimeout(timeout);
    timeout=setTimeout(()=>control.abort(),30000);
  }
  reset();
  try {
    let stream;
    if(local) stream=fs.createReadStream(source);
    else {
      const response=await request(source,{signal:combined,credentials:'omit',headers:offset?{Range:'bytes='+offset+'-'}:{}});
      const range=response.headers.get('content-range');
      if(response.status===200) offset=0;
      else if(response.status!==206 || range!=='bytes '+offset+'-'+(item.bytes-1)+'/'+item.bytes){
        await response.body?.cancel();
        if(offset&&response.status===416) await fs.promises.rm(temp,{force:true});
        throw Error('下载源暂时不可用。');
      }
      stream=response.body;
    }
    let received=offset;
    const meter=new Transform({transform(chunk,_,done){
      reset();
      received+=chunk.length;
      if(received>item.bytes) return done(Error('文件大小不符。'));
      progress(received);
      done(null,chunk);
    }});
    await pipeline(stream,meter,fs.createWriteStream(temp,{flags:offset?'a':'w'}),{signal:combined});
    if(received!==item.bytes) throw Error('下载中断。');
  } finally {clearTimeout(timeout);}
}
class ModelStore {
  constructor(directory,request){
    this.directory=directory;
    this.request=request;
    fs.mkdirSync(directory,{recursive:true});
  }
  file(key){return path.join(this.directory,files[key].file);}
  inventory(){
    return Object.fromEntries(Object.entries(files).map(([id,item])=>[id,{
      name:item.file,bytes:item.bytes,installed:fs.statSync(this.file(id),{throwIfNoEntry:false})?.size===item.bytes
    }]));
  }
  async install(choice,{progress=()=>{},folder,signal=new AbortController().signal}={}){
    const keys=selected(choice);
    const total=keys.reduce((n,k)=>n+files[k].bytes,0);
    let complete=0;
    for(const key of keys){
      signal.throwIfAborted();
      const item=files[key],target=this.file(key),temp=target+'.partial';
      let sourceName;
      const report=(phase,n)=>progress({phase,key,source:sourceName,done:complete+n,total});
      report('verify',0);
      if(this.inventory()[key].installed && await digest(target,signal)===item.sha){
        complete+=item.bytes;
        continue;
      }
      const sources=folder ? [{url:path.join(folder,item.file)}] : downloadSources(key,item);
      let success=false;
      for(const {name,url} of sources){
        signal.throwIfAborted();
        sourceName=name;
        if(!folder)report('connect',0);
        try{
          await transfer(url,temp,item,this.request,n=>report(folder?'import':'download',n),signal);
          report('verify',item.bytes);
          if(await digest(temp,signal)!==item.sha){
            await fs.promises.rm(temp,{force:true});
            throw Error('模型校验失败');
          }
          await fs.promises.rename(temp,target);
          success=true;
          break;
        }catch(error){
          signal.throwIfAborted();
          if(error.code==='ENOSPC')throw Error('磁盘空间不足，请释放空间后重试。');
          if(folder)throw Error('请检查所选文件夹内的 '+item.file+' 是否完整。');
        }
      }
      if(!success)throw Error('无法完整下载 '+item.file+'。请检查网络后重试，或从文件夹导入。');
      complete+=item.bytes;
    }
    progress({phase:'ready',done:total,total});
  }
}
module.exports={ModelStore,files,selected};
