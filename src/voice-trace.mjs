import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {redact} from './settings.mjs';

export function sanitizeTrace(value,settings={}) {
  if(typeof value==='string')return redact(value,settings).replace(/data:[^;]+;base64,[A-Za-z0-9+/=]+/g,'[binary omitted]');
  if(Array.isArray(value))return value.map(v=>sanitizeTrace(v,settings));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>typeof v!=='function').map(([k,v])=>[k,/api.?key|authorization|cookie|password|secret|token$|encrypted/i.test(k)?'[REDACTED]':/^(audio|image|image_url)$/.test(k)&&typeof v==='string'?'[binary omitted]':sanitizeTrace(v,settings)]));
  return value;
}
export class VoiceTraces {
  constructor(directory,settings){this.directory=directory;this.settings=settings;this.writers=new Map();this.cachedSettings=null;this.cachedAt=0;fs.mkdirSync(directory,{recursive:true});}
  create(){const id=randomUUID();return {id,write:(kind,data)=>this.write(id,kind,data)};}
  filename(id){if(!/^[a-f0-9-]{36}$/.test(id))throw new Error('Invalid trace ID');return path.join(this.directory,id+'.jsonl');}
  write(id,kind,data){try{
    let writer=this.writers.get(id);if(!writer){const file=this.filename(id);writer={file,queue:[],inflight:[],bytes:fs.existsSync(file)?fs.statSync(file).size:0,queuedBytes:0,sequence:0};this.writers.set(id,writer);}
    if(writer.bytes>16*1024*1024||writer.queuedBytes>2*1024*1024)return;
    if(Date.now()-this.cachedAt>1000){this.cachedSettings=this.settings();this.cachedAt=Date.now();}
    const row={time:Date.now(),traceId:id,localSequence:++writer.sequence,kind,data:sanitizeTrace(data,this.cachedSettings||{})};
    const line=JSON.stringify(row)+'\n';writer.queue.push({row,line});writer.queuedBytes+=Buffer.byteLength(line);
    if(!writer.scheduled&&!writer.job){writer.scheduled=setImmediate(()=>{writer.scheduled=null;this.drain(writer);});}
  }catch{/* Observability must not affect execution. */}}
  drain(writer){
    if(writer.job||!writer.queue.length)return writer.job||Promise.resolve();
    writer.inflight=writer.queue.splice(0);const text=writer.inflight.map(x=>x.line).join('');
    writer.job=new Promise(resolve=>fs.appendFile(writer.file,text,{mode:0o600},error=>{if(!error)writer.bytes+=Buffer.byteLength(text);writer.queuedBytes-=Buffer.byteLength(text);writer.inflight=[];writer.job=null;resolve();if(writer.queue.length)this.drain(writer);}));return writer.job;
  }
  async close(){for(const writer of this.writers.values()){if(writer.scheduled){clearImmediate(writer.scheduled);writer.scheduled=null;}while(writer.job||writer.queue.length)await (writer.job||this.drain(writer));}}
  read(id){const file=this.filename(id),writer=this.writers.get(id);if(!fs.existsSync(file)&&!writer)throw new Error('Trace not found');const disk=fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}}):[];const rows=[...disk,...(writer?.inflight||[]).map(x=>x.row),...(writer?.queue||[]).map(x=>x.row)],seen=new Set();return rows.filter(r=>{if(!r.localSequence)return true;const key=r.localSequence;if(seen.has(key))return false;seen.add(key);return true;});}
  list(){const list=new Map(fs.readdirSync(this.directory).filter(n=>/^[a-f0-9-]{36}\.jsonl$/.test(n)).map(n=>[n.slice(0,-6),{id:n.slice(0,-6),time:fs.statSync(path.join(this.directory,n)).mtimeMs}]));for(const [id,w] of this.writers)if(!list.has(id))list.set(id,{id,time:w.queue[0]?.row.time||Date.now()});return [...list.values()].sort((a,b)=>b.time-a.time).slice(0,50);}
}
