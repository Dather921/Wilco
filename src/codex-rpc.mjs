import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {EventEmitter} from 'node:events';

// A dedicated process per execution; never attaches to another Desktop client.
export class CodexRpc extends EventEmitter {
  constructor(command,args,{cwd,timeoutMs=20000}={}){
    super();this.timeoutMs=timeoutMs;this.pending=new Map();this.next=0;this.buffer='';this.decoder=new StringDecoder('utf8');
    // This app-server owns its runtime. A Desktop/agent parent may export
    // private runtime routing that cannot be used by an independent process.
    // Keep CODEX_HOME, model credentials and all user configuration intact.
    const env={...process.env};
    for(const name of ['CODEX_APP_RUNTIME_CLI_PATH','CODEX_APP_TOOLS_PIPE_PATH','CODEX_WINDOWS_REGISTERED_CORE','CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY'])delete env[name];
    this.proc=spawn(command,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.exited=new Promise(resolve=>this.proc.once('close',resolve));
    this.proc.stdout.on('data',chunk=>this.receive(this.decoder.write(chunk)));
    this.proc.stderr.on('data',chunk=>this.emit('diagnostic',{bytes:chunk.length}));
    this.proc.stdin.on('error',error=>this.fail(error));
    this.proc.once('error',error=>{
      const message=error.code==='ENOENT'
        ? '找不到 Codex 程序。请检查设置中“模型与连接”的 Codex 程序路径，留空可自动查找。'
        : '无法启动 Codex。'+error.message;
      this.fail(Error(message,{cause:error}));
    });
    this.proc.once('close',code=>{if(!this.failure)this.fail(Error('Codex进程已退出（'+code+'）'));});
  }
  fail(error){this.failure=error;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}this.pending.clear();this.emit('failure',error);}
  receive(text){
    this.buffer+=text;
    if(this.buffer.length>32*1024*1024){this.fail(Error('Codex协议消息超出32MB上限'));void this.close();return;}
    let at;while((at=this.buffer.indexOf('\n'))>=0){
      const line=this.buffer.slice(0,at).trim();this.buffer=this.buffer.slice(at+1);if(!line)continue;
      let message;try{message=JSON.parse(line);}catch{this.fail(Error('Codex返回了无效协议消息'));void this.close();return;}
      if(message.method){this.emit(message.id===undefined?'notification':'request',message);continue;}
      const p=this.pending.get(message.id);if(!p)continue;this.pending.delete(message.id);clearTimeout(p.timer);
      if(message.error)p.reject(Error(message.error.message||'Codex协议请求失败'));else p.resolve(message.result);
    }
  }
  send(message){if(this.failure||this.closed)throw this.failure||Error('Codex连接已关闭');this.proc.stdin.write(JSON.stringify(message)+'\n');}
  notify(method,params={}){this.send({method,params});}
  respond(id,result){if(!this.closed&&!this.failure)this.send({id,result});}
  reject(id,message){if(!this.closed&&!this.failure)this.send({id,error:{code:-32601,message}});}
  request(method,params={}){
    if(this.failure||this.closed)return Promise.reject(this.failure||Error('Codex连接已关闭'));
    return new Promise((resolve,reject)=>{
      const id='talk:'+ ++this.next,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('Codex接口响应超时：'+method));},this.timeoutMs);
      this.pending.set(id,{resolve,reject,timer});try{this.send({id,method,params});}catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
    });
  }
  async close(){
    if(this.closing)return this.closing;
    this.closed=true;for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Codex连接已关闭'));}this.pending.clear();
    this.closing=(async()=>{
      this.proc.stdin.end();
      let timer;await Promise.race([this.exited,new Promise(resolve=>{timer=setTimeout(resolve,700);})]);clearTimeout(timer);
      if(this.proc.exitCode===null&&this.proc.pid){
        if(process.platform==='win32'){
          const killer=spawn('taskkill.exe',['/PID',String(this.proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});
          killer.on('error',()=>this.proc.kill());killer.unref();
        }else this.proc.kill('SIGKILL');
        await Promise.race([this.exited,new Promise(resolve=>{timer=setTimeout(resolve,1500);})]);clearTimeout(timer);
      }
    })();return this.closing;
  }
}
