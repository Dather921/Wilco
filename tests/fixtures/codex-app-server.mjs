import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const out=m=>process.stdout.write(JSON.stringify(m)+'\n');
const rl=readline.createInterface({input:process.stdin});
let threadId,turnId,input,request,mode,signature,policy;
function finish(text){
  out({method:'item/completed',params:{threadId,turnId,item:{id:'answer',type:'agentMessage',text}}});
  out({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'completed'}}});
}
rl.on('line',line=>{
 const m=JSON.parse(line);
 if(m.method==='initialize'){assert.equal(m.params.capabilities.experimentalApi,true);out({id:m.id,result:{userAgent:'test'}});}
 else if(m.method==='config/read')out({id:m.id,result:{config:{mcp_servers:{unrelated:{enabled:true}}}}});
 else if(m.method==='thread/start'||m.method==='thread/resume'){
   const native=!m.params.config;
   policy={sandbox:m.params.sandbox,approvalPolicy:m.params.approvalPolicy,approvalsReviewer:m.params.approvalsReviewer};
   if(!native)assert.equal(m.params.sandbox,'read-only');
   if(native)assert.equal(m.params.config,undefined);
   else {assert.equal(m.params.approvalPolicy,'never');assert.equal(m.params.config['features.shell_tool'],false);assert.equal(m.params.config.mcp_servers.unrelated.enabled,false);}
   threadId=m.params.threadId||randomUUID();
   const file=path.join(m.params.cwd,threadId+'.json');
   if(m.method==='thread/start'){
     if(!native){assert.ok(m.params.dynamicTools.some(x=>x.name==='talk_read_file'));}
     fs.writeFileSync(file,JSON.stringify({signature:randomUUID(),tools:(m.params.dynamicTools||[]).map(t=>t.name)}));
   }
   if(!fs.existsSync(file)){out({id:m.id,error:{code:-32001,message:'thread not found'}});return;}
   const saved=JSON.parse(fs.readFileSync(file));signature=saved.signature;
   if(saved.writer&&m.method==='thread/resume'){out({id:m.id,error:{code:-32000,message:'thread '+threadId+' already has an active writer'}});return;}
   out({id:m.id,result:{thread:{id:threadId},instructionSources:[]}});
 }else if(m.method==='thread/turns/list'){
   const saved=JSON.parse(fs.readFileSync(path.join(process.cwd(),m.params.threadId+'.json')));out({id:m.id,result:{data:saved.turns||[],nextCursor:null}});
 }else if(m.method==='thread/queue/list')out({id:m.id,result:{data:[],nextCursor:null}});
 else if(m.method==='thread/queue/add'){
   const file=path.join(process.cwd(),m.params.threadId+'.json'),saved=JSON.parse(fs.readFileSync(file));saved.queued=(saved.queued||0)+1;
   saved.turns=[{id:'desktop-turn',status:m.params.input[0].text.includes('DESKTOP_WAIT')?'inProgress':'completed',items:[{id:'u',type:'userMessage',clientId:m.params.clientUserMessageId},{id:'a',type:'agentMessage',phase:'final_answer',text:'desktop result | '+m.params.input[0].text}]}];fs.writeFileSync(file,JSON.stringify(saved));out({id:m.id,result:{queuedSubmission:{id:'q1'}}});
 }else if(m.method==='turn/start'){
   turnId=randomUUID();input=m.params.input[0].text;mode=input.includes('BLOCK')?'block':input.includes('UNKNOWN')?'unknown':input.includes('BADARGS')?'badargs':input.includes('ASK')?'ask':input.includes('LOOP')?'loop':input.includes('NATIVE')?'native':'normal';
   out({id:m.id,result:{turn:{id:turnId,status:'inProgress'}}});out({method:'turn/started',params:{threadId,turn:{id:turnId}}});
   out({method:'turn/plan/updated',params:{threadId,turnId,plan:[{step:'读取并核对',status:'inProgress'}]}});
   if(input.includes('CRASH')){process.stdout.write('invalid-json\n');return;}
   if(mode==='block')return;
   if(mode==='native'){const expected={'danger-full-access':'dangerFullAccess','workspace-write':'workspaceWrite','read-only':'readOnly'}[policy.sandbox];assert.equal(m.params.sandboxPolicy?.type,expected);assert.equal(m.params.approvalPolicy,policy.approvalPolicy);finish('native mode uses Codex-owned tools | '+JSON.stringify({thread:policy,turn:m.params.sandboxPolicy}));return;}
   request={id:'server-call',method:'item/tool/call',params:{threadId,turnId,callId:randomUUID(),tool:mode==='unknown'?'talk_unavailable':mode==='ask'?'talk_ask_user':'talk_read_file',arguments:mode==='badargs'?{bad:1}:mode==='ask'?{question:'要用什么名称？'}:{path:'source.txt'}}};
   out(request);
 }else if(m.method==='turn/interrupt'){
   out({id:m.id,result:{}});out({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'interrupted'}}});
 }else if(m.id==='server-call'){
   if(m.error){finish('工具被宿主拒绝：'+m.error.message);return;}
   if(mode==='loop'){request.params.callId=randomUUID();out(request);return;}
   assert.equal(m.result.success,true);finish(signature+' | '+input+' | '+m.result.contentItems[0].text);
 }
});
