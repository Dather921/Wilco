import fs from 'node:fs';
import path from 'node:path';
import {mergeMessage} from '../web/message-state.js';
export class Conversation {
  constructor(file){this.file=file;fs.mkdirSync(path.dirname(file),{recursive:true});this.state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{format:2,messages:[],receipts:{},links:{}};if(this.state.format!==2)this.migrate();}
  migrate(){
    const backup=this.file+'.v1-'+Date.now()+'.bak';fs.copyFileSync(this.file,backup,fs.constants.COPYFILE_EXCL);
    const candidates=new Map(),traceDir=path.join(path.dirname(this.file),'voice-traces');
    if(fs.existsSync(traceDir))for(const name of fs.readdirSync(traceDir).filter(n=>n.endsWith('.jsonl'))){
      if(fs.statSync(path.join(traceDir,name)).size>20*1024*1024)continue;
      const groups=new Map(),complete=new Set();let intact=false;
      for(const line of fs.readFileSync(path.join(traceDir,name),'utf8').split('\n')){let row;try{row=JSON.parse(line);}catch{continue;}const e=row.data;if(row.kind==='session.start')intact=true;
        if(row.kind!=='upstream.receive'||!e)continue;
        if(e.type==='response.done'&&e.response?.status==='completed')complete.add(e.response.id);
        if(['response.output_audio_transcript.done','response.audio_transcript.done'].includes(e.type)&&e.item_id){const list=groups.get(e.item_id)||[];if(!e.event_id||!list.some(x=>x.event_id===e.event_id))list.push(e);groups.set(e.item_id,list);}
      }
      for(const [id,parts] of groups)if(intact&&complete.has(parts[0].response_id))candidates.set(id,parts);
    }
    this.state.messages=this.state.messages.map(m=>{
      if(m.role!=='assistant')return m;
      const parts=candidates.get(m.id);if(!parts)return {...m,incomplete:true,recovery:'legacy-completeness-unknown'};
      return {...m,text:parts.map(p=>p.transcript||'').join(''),incomplete:false,recovery:'completed-trace',operation:'snapshot'};
    });this.state.format=2;this.state.migration={backup:path.basename(backup),time:Date.now()};this.save();
  }
  save(){const temp=this.file+'.tmp';fs.writeFileSync(temp,JSON.stringify(this.state),{mode:0o600});fs.renameSync(temp,this.file);}
  upsert(message){if(!message.id)return;if(message.correction_of){const previous=this.state.messages.find(m=>m.id===message.correction_of);if(previous)previous.supersededBy=message.id;}const index=this.state.messages.findIndex(m=>m.id===message.id);const merged=mergeMessage(this.state.messages[index],message);if(index>=0)this.state.messages[index]=merged;else this.state.messages.push(merged);this.state.messages=this.state.messages.slice(-2000);this.save();return merged;}
  view(){return this.state.messages.slice(-100).map(m=>({...m,taskId:m.taskId||this.task(m.id)||null}));}
  receipt(id){return this.state.receipts[id];}
  accept(id,text){this.state.receipts[id]={text,time:Date.now()};const keys=Object.keys(this.state.receipts);for(const key of keys.slice(0,-2000))delete this.state.receipts[key];this.save();}
  link(sourceId,taskId){this.state.links[sourceId]=taskId;this.save();}
  task(sourceId){return this.state.links[sourceId];}
  search(query){const q=String(query||'').trim();if(!q)return [];return this.state.messages.filter(m=>m.text?.includes(q)).slice(-12).map(m=>({id:m.id,role:m.role,text:m.text.slice(0,3000),taskId:this.task(m.id)}));}
  summary(){return this.state.messages.slice(0,-24).filter(m=>m.role==='user'&&!m.supersededBy).slice(-24).map(m=>({id:m.id,text:m.text.slice(0,160),taskId:this.task(m.id)}));}
  replay(){let budget=16000;const selected=[];for(const m of [...this.state.messages].reverse()){if(selected.length>=24||budget<=0)break;const text=m.text.slice(0,Math.min(3000,budget));selected.unshift({...m,text});budget-=text.length;}return selected.map(m=>({role:m.role,text:m.text,source:m.source||'voice',supersededBy:m.supersededBy||null,correction_of:m.correction_of||null,taskId:m.taskId||this.task(m.id)||null}));}
}
