import path from 'node:path';
import {taskHistory,taskGroups,historyPage} from './task-history.mjs';
import {taskArtifacts,verifiedArtifact} from './artifacts.mjs';

// Read-only global projections deliberately do not activate a conversation.
const documents=`WITH documents AS (
 SELECT json_extract(body,'$.id') AS id,chat_id,body,
 COALESCE(json_extract(body,'$.startedAt'),json_extract(body,'$.transcripts[0].at'),0) AS started,NULL AS saved_at FROM voice_documents
 UNION ALL SELECT id,chat_id,body,COALESCE(json_extract(body,'$.startedAt'),json_extract(body,'$.transcripts[0].at'),CAST(strftime('%s',saved_at) AS INTEGER)*1000),saved_at
 FROM voice_document_sessions a WHERE NOT EXISTS(SELECT 1 FROM voice_documents c WHERE json_extract(c.body,'$.id')=a.id))`;
export function recordingById(db,id){return db.prepare(documents+' SELECT * FROM documents WHERE id=?').get(id);}
export function recordingPage(db,query){
  const q=(query.get('q')||'').trim().slice(0,200),offset=Math.max(0,Math.floor(Number(query.get('offset'))||0));
  const from=query.get('from')||'',to=query.get('to')||'';
  for(const date of [from,to])if(date&&!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('日期格式应为年-月-日');
  const where=" WHERE (COALESCE(json_array_length(body,'$.transcripts'),0)>0 OR COALESCE(json_array_length(body,'$.blocks'),0)>0 OR COALESCE(json_array_length(body,'$.feedback'),0)>0 OR json_extract(body,'$.status')<>'idle') AND instr(lower(body),lower(?))>0 AND (?='' OR date(started/1000,'unixepoch','localtime')>=?) AND (?='' OR date(started/1000,'unixepoch','localtime')<=?)";
  const args=[q,from,from,to,to],total=db.prepare(documents+' SELECT count(*) AS n FROM documents'+where).get(...args).n;
  const rows=db.prepare(documents+' SELECT * FROM documents'+where+' ORDER BY started DESC,id DESC LIMIT 50 OFFSET ?').all(...args,offset);
  return {total,next:offset+50<total?offset+50:null,items:rows.map(row=>{const d=JSON.parse(row.body);return {id:row.id,chatId:row.chat_id,started:row.started,status:d.status,
    title:d.blocks.map(block=>block.text).join(' ').slice(0,100)||d.transcripts?.[0]?.text?.slice(0,100)||'无正文的录入',legacy:!d.transcripts?.length&&!d.continuedFrom};})};
}

export function createLibrary({store,engine,dispatcher,sessions,editorFor,options,workbenchTraces,navigation}) {
  const groups=()=>taskGroups(taskHistory(engine,dispatcher,sessions));
  const lookup=id=>groups().find(group=>group.id===id||group.executions.some(item=>item.id===id||item.executionId===id));
  return async function library({url,req,res,reply,readBody}){
    if(!url.pathname.startsWith('/api/library/'))return false;
    const parts=url.pathname.slice('/api/library/'.length).split('/');
    const [kind,id,action,seq,operation]=parts;
    if(kind==='traces'&&id&&!action&&req.method==='GET'){
      const row=store.db.prepare('SELECT chat_id FROM workbench_traces WHERE id=?').get(id);
      if(!row){reply(res,404,{error:'这次诊断记录已清理，文稿与任务仍可查看'});return true;}
      reply(res,200,workbenchTraces.read(id,row.chat_id));return true;
    }
    if(kind==='tasks'){
      if(!id&&req.method==='GET'){const all=groups(),page=historyPage(all.map(({executions,...group})=>group),url.searchParams);
        const counts={attention:0,active:0,done:0,all:all.length};
        for(const group of all){if(group.pending||['waiting','paused','failed','blocked'].includes(group.status))counts.attention++;
          if(['running','queued','waiting','starting','pausing','cancelling'].includes(group.status))counts.active++;
          if(['completed','review','succeeded','cancelled'].includes(group.status))counts.done++;}
        reply(res,200,{...page,counts});return true;}
      const group=lookup(id);if(!group){reply(res,404,{error:'这项任务不存在'});return true;}
      const executionId=url.searchParams.get('execution')||group.executionId;
      if(executionId&&!group.executions.some(item=>item.executionId===executionId))throw Error('执行记录不属于这项任务');
      const execution=executionId?engine.get(executionId):null;
      if(!action&&req.method==='GET'){reply(res,200,{record:group,execution:execution?engine.view(execution):null,activeSession:sessions.activeId});return true;}
      if(action==='remove'&&req.method==='POST'){const body=await readBody();if(body.confirmed!==true)throw Error('请确认仅删除Wilco记录');const {run,...receipt}=navigation.prepareRemoval({taskId:group.id});run();reply(res,200,{requested:true,...receipt});return true;}
      if(action==='open'&&req.method==='POST'){
        const b=await readBody();if(!['talk','codex'].includes(b.target))throw Error('打开目标只能是talk或codex');
        reply(res,200,await navigation.open({taskId:group.id,target:b.target,...(executionId?{executionId}:{})}));
        return true;
      }
      if(action==='events'&&req.method==='GET'){reply(res,200,execution?store.page(execution.id,{before:Number(url.searchParams.get('before'))||Number.MAX_SAFE_INTEGER,limit:50}):{events:[],next:null});return true;}
      if(action==='artifacts'&&execution){
        if(!seq&&req.method==='GET'){reply(res,200,{artifacts:taskArtifacts(store,execution.id).map(a=>({...a,location:path.resolve(execution.workspace,a.path)}))});return true;}
        if(seq&&(req.method==='GET'&&!operation||req.method==='POST'&&['reveal','desktop'].includes(operation))){
          if(req.method==='POST')await readBody();
          const artifact=await verifiedArtifact(store,execution,Number(seq));
          if(operation==='desktop'&&req.method==='POST'){
            if(artifact.operation!=='已写入并核验'||!options.saveArtifactToDesktop)throw Error('仅可在桌面版保存已核验的任务产物');
            const location=await options.saveArtifactToDesktop(artifact);
            reply(res,200,{ok:true,location});
          }
          else if(operation==='reveal'){if(!options.revealFile)throw Error('请使用桌面版定位文件');await options.revealFile(artifact.file);reply(res,200,{ok:true});}
          else{res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(artifact.name)}`,'Cache-Control':'no-store'});res.end(artifact.bytes);}
          return true;
        }
      }
    }
    if(kind==='recordings'){
      if(!id&&req.method==='GET'){const page=recordingPage(store.db,url.searchParams),all=groups();
        reply(res,200,{...page,items:page.items.map(row=>({...row,taskCount:all.filter(group=>group.sources.some(source=>source.documentId===row.id)).length}))});return true;}
      const row=recordingById(store.db,id);if(!row){reply(res,404,{error:'这轮录入不存在'});return true;}
      const document=JSON.parse(row.body);
      if(!action&&req.method==='GET'){
        reply(res,200,{id,chatId:row.chat_id,started:row.started,status:document.status,legacy:!document.transcripts?.length&&!document.continuedFrom,
          text:document.blocks.map(block=>block.text).filter(Boolean).join('\n\n'),segments:document.transcripts||[],feedback:document.feedback||[],
          continuedFrom:document.continuedFrom,traceId:document.traceId||null,
          tasks:groups().filter(group=>group.sources.some(source=>source.documentId===id)).map(({id,title,status})=>({id,title,status}))});return true;}
      if(action==='continue'&&req.method==='POST'){
        await readBody();const editor=editorFor(sessions.activeId);
        const prepared=editor.prepareContinuation(document);reply(res,200,{id:prepared.id});return true;
      }
    }
    reply(res,405,{error:'此页面不支持这项操作'});return true;
  };
}
