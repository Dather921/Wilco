import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Drafts,polishDraftText} from '../../src/drafts.mjs';import {createServer} from '../../src/server.mjs';
const fixture=()=>new Drafts({state:{},save(){}});
test('polish generates with no tools, keeps original, persists edited output and invalidates on new speech',async()=>{
 const d=fixture();const v=d.update({revision:d.view().revision,text:'嗯明天下午三点开会开会'});let calls=0;
 const result=await d.polish({revision:v.revision},text=>polishDraftText(text,{next:async(messages,tools)=>{calls++;assert.deepEqual(tools,[]);assert.match(messages[0].content,/不执行/);assert.match(messages[1].content,/明天下午三点/);return {content:'明天下午三点开会。'};}},new AbortController().signal));
 assert.equal(calls,1);assert.equal(result.text,v.text);assert.equal(result.polished.text,'明天下午三点开会。');
 const edited=d.update({revision:result.revision,action:'set_output',text:'明天下午三点开会，请准时参加。'});assert.equal(edited.text,v.text);assert.match(edited.polished.text,/准时/);
 const next=d.update({revision:edited.revision,action:'utterance',text:'地点在会议室'});assert.equal(next.polished,null);assert.throws(()=>d.update({revision:next.revision,action:'set_output',text:'old'}),/请先整理/);
});
test('polish deduplicates in-flight generation and rejects late results after raw edits',async()=>{
 const d=fixture();let resolve,calls=0;const v=d.update({revision:d.view().revision,text:'旧原文'}),generate=()=>{calls++;return new Promise(r=>resolve=r);};
 const first=d.polish({revision:v.revision},generate),again=d.polish({revision:v.revision},generate);assert.equal(calls,1);
 const updated=d.update({revision:v.revision,text:'新原文'});resolve('旧成稿');await assert.rejects(first,/旧成稿未覆盖/);await assert.rejects(again,/旧成稿未覆盖/);assert.equal(d.view().text,updated.text);assert.ok(!d.view().polished);
 await assert.rejects(d.polish({revision:updated.revision},async()=>{throw Error('offline');}),/offline/);assert.equal(d.view().text,'新原文');
});
test('polish rejects empty output and tool calls rather than falling back to raw speech',async()=>{
 for(const message of [{content:''},{content:'ok',tool_calls:[{id:'bad'}]}])await assert.rejects(polishDraftText('data',{next:async()=>message},new AbortController().signal),/未返回有效成稿|工具调用/);
});
test('polish API uses active chat config, creates no task, and rejects result after chat switch',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-polish-'));let finish,hold=false;
 const app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir,pi:{model:'fixture'},speechUrl:'ws://localhost:1'}),draftGateway:{next:async()=>hold?new Promise(r=>finish=r):{content:'模型整理后的正文。'}}});
 t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
 const call=async(url,body,headers={})=>{const r=await fetch(app.origin+url,{method:body?'POST':'GET',headers:{'x-vwa-token':app.token,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
 const initial=(await call('/api/draft')).body,saved=(await call('/api/draft',{action:'set',revision:initial.revision,text:'嗯模型帮我整理一下'})).body;
 const polished=await call('/api/draft',{action:'polish',revision:saved.revision});assert.equal(polished.status,200);assert.equal(polished.body.polished.text,'模型整理后的正文。');assert.equal(app.engine.list().length,0);
 hold=true;const pending=call('/api/draft',{action:'polish',revision:polished.body.revision},{'x-talk-session':'main','x-talk-generation':'1'});
 while(!finish)await new Promise(r=>setTimeout(r,5));const chat=(await call('/api/sessions',{action:'create',title:'next'})).body;await call('/api/sessions',{action:'switch',id:chat.id});finish({content:'迟到结果'});
 assert.equal((await pending).status,400);assert.equal(app.sessions.conversation('main').state.draft.polished.text,'模型整理后的正文。');assert.ok(!app.sessions.conversation(chat.id).state.draft?.polished);
});
