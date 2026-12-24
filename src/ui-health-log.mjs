import fs from 'node:fs/promises';
import {traceMetadata} from './workbench-trace.mjs';
// Bound reads independently of trace/audio retention. The caller must first
// validate the trace's chat ownership through WorkbenchTraces.read.
export async function readUiHealth(file,traceId){
 const rows=[];
 for(const name of [file+'.previous',file]){
  let handle;
  try{handle=await fs.open(name,'r');const {size}=await handle.stat(),length=Math.min(size,65536),buffer=Buffer.alloc(length);await handle.read(buffer,0,length,size-length);let lines=buffer.toString('utf8').split('\n');if(size>length)lines.shift();for(const line of lines){try{const row=JSON.parse(line);if(row.traceId===traceId&&Number.isFinite(row.time)&&/^[a-z_]{1,60}$/.test(row.kind))rows.push({time:row.time,kind:row.kind,data:traceMetadata(row)});}catch{}}}catch{}finally{await handle?.close();}
 }
 return rows.sort((a,b)=>a.time-b.time).slice(-200);
}
