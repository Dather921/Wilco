import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {once} from 'node:events';
import {Sessions} from '../../src/sessions.mjs';import {createServer} from '../../src/server.mjs';import {connectMcp} from '../../src/pi-resources.mjs';import {validatePi,publicPi} from '../../src/pi-config.mjs';import {feedbackDecision,fallbackFeedback} from '../../src/notification-policy.mjs';
const wait=async(fn)=>{for(let i=0;i<1500;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw new Error('Timeout');};
async function fixture(t,gateway){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-workspace-'));const app=await createServer({dataDir:dir,port:0,gateway,settings:()=>({workspace:dir,maxSteps:8})});t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});const request=async(url,body,id=app.sessions.activeId,gen=app.sessions.generation)=>{const response=await fetch(app.origin+url,{method:body===undefined?'GET':'POST',headers:{'x-vwa-token':app.token,'x-talk-session':id,'x-talk-generation':String(gen),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,data:await response.json()};};return {app,dir,request};}
test('W1 W2 W3 sessions isolate requests and pause old tasks without losing history',async t=>{
 const f=await fixture(t,{next:async()=>({tool_calls:[{id:'q',function:{name:'ask_user',arguments:'{"question":"test question"}'}}]})});
 f.app.sessions.conversation('main').upsert({id:'u',role:'user',text:'main-secret'});
 const task=await f.app.engine.create({goal:'wait'});await wait(()=>f.app.engine.get(task.id).pending);
 const c=(await f.request('/api/sessions',{action:'create'})).data;const oldGeneration=f.app.sessions.generation;
 await f.request('/api/sessions',{action:'switch',id:c.id});assert.equal(f.app.engine.get(task.id).status,'paused');assert.deepEqual((await f.request('/api/conversation')).data,[]);assert.deepEqual((await f.request('/api/tasks')).data,[]);
 assert.equal((await f.request('/api/tasks/'+task.id+'/control',{action:'resume'})).status,400);
 assert.equal((await f.request('/api/tasks',{goal:'stale'},'main',oldGeneration)).status,400);
 await f.request('/api/sessions',{action:'switch',id:'main'});assert.equal((await f.request('/api/conversation')).data[0].text,'main-secret');assert.equal(f.app.engine.get(task.id).status,'paused');
 const reloaded=new Sessions(f.dir);assert.equal(reloaded.activeId,'main');assert.equal(reloaded.conversation(c.id).view().length,0);
});
test('W9 W12 configuration snapshot and preauthorization do not silently change a task',async t=>{
 let steps=0;const f=await fixture(t,{next:async()=>++steps===1?{tool_calls:[{id:'c',function:{name:'run_command',arguments:'{"command":"Write-Output config-ok"}'}}]}:{content:'done'}});
 const task=await f.app.engine.create({goal:'test',configOverrides:{permissionMode:'test-full',model:'snapshot-model',apiKey:'fixture-private-key'}});await wait(()=>f.app.engine.get(task.id).status==='review');
 assert.equal(task.configSnapshot.model,'snapshot-model');assert.equal(task.configSnapshot.apiKey,'[SAVED]');assert.equal(task.permissions.mode,'test-full');assert.ok(!f.app.store.events(task.id).some(e=>e.kind==='question'));
 assert.throws(()=>validatePi({unknown:1}),/未支持/);const cfg=validatePi({mcpServers:{demo:{command:'node',env:{TOKEN:'secret-value'}}}});assert.equal(publicPi(cfg).mcpServers.demo.env.TOKEN,'[SAVED]');
});
test('W10 stdio and HTTP MCP perform real protocol calls and close',async()=>{
 const c=await connectMcp('stdio',{command:process.execPath,args:[path.resolve('tests/fixtures/mcp-server.mjs')]});assert.equal(c.tools[0].name,'echo');assert.equal((await c.client.callTool('echo',{value:'ok'})).content[0].text,'fixture:ok');const controller=new AbortController();const pending=c.client.callTool('slow',{}, {signal:controller.signal});setTimeout(()=>controller.abort(),20);await assert.rejects(pending);await c.close();assert.equal(c.client.connectionState,'closed');
 const server=http.createServer(async(req,res)=>{if(req.method!=='POST'){res.writeHead(405);res.end();return;}let raw='';for await(const chunk of req)raw+=chunk;const m=JSON.parse(raw);if(m.id===undefined){res.writeHead(202);res.end();return;}const result=m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'http-fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object',properties:{}}}]}:{content:[{type:'text',text:'http-ok'}]};res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));});server.listen(0,'127.0.0.1');await once(server,'listening');
 try{const h=await connectMcp('http',{url:`http://127.0.0.1:${server.address().port}/mcp`});assert.equal((await h.client.callTool('echo',{})).content[0].text,'http-ok');await h.close();}finally{await new Promise(r=>server.close(r));}
});
test('W10 W11 SDK model sees and executes MCP, skill reader and explicit extension tools',async t=>{
 let step=0;const f=await fixture(t,{next:async(messages,tools)=>{const seq=[['mcp__demo__echo',{value:'ok'}],['load_skill',{name:'skill-demo'}],['extension_echo',{}]];if(step<seq.length){const [name,args]=seq[step++];assert.ok(tools.some(t=>t.function.name===name),name+' not declared');return {tool_calls:[{id:'c'+step,function:{name,arguments:JSON.stringify(args)}}]};}assert.ok(JSON.stringify(messages).includes('SKILL_LOADED_OK'));assert.ok(JSON.stringify(messages).includes('EXTENSION_LOADED_OK'));return {content:'resources verified'};}});
 const task=await f.app.engine.create({goal:'resource test',configOverrides:{permissionMode:'test-full',mcpServers:{demo:{command:process.execPath,args:[path.resolve('tests/fixtures/mcp-server.mjs')]}},skills:[{path:path.resolve('tests/fixtures/skill-demo'),enabled:true}],extensions:[{path:path.resolve('tests/fixtures/extension-demo.mjs'),enabled:true}]}});
 await wait(()=>['review','failed'].includes(f.app.engine.get(task.id).status));assert.equal(f.app.engine.get(task.id).status,'review',f.app.engine.get(task.id).note);assert.ok(f.app.store.events(task.id).some(e=>e.kind==='skill_loaded'));
});
test('W7 W8 notification decisions suppress noise but preserve essential facts',()=>{
 const n={id:'e1',kind:'result'},t={status:'review',result:'整理完成，共有12项，文件 result.txt'};
 assert.equal(feedbackDecision(JSON.stringify({decision:'notify',reasonCode:'done',evidenceIds:['e1'],message:'整理好了，共有12项，结果在result.txt。'}),n,t).decision,'notify');
 assert.equal(feedbackDecision(JSON.stringify({decision:'notify',reasonCode:'done',evidenceIds:['e1'],message:'共有99项，结果在wrong.csv。'}),n,t),null);
 assert.equal(feedbackDecision(JSON.stringify({decision:'suppress',reasonCode:'quiet',evidenceIds:['e1']}),n,t).decision,'notify');
 assert.equal(feedbackDecision(JSON.stringify({decision:'suppress',reasonCode:'quiet',evidenceIds:['e1']}),{...n,kind:'accepted'},t).decision,'suppress');assert.ok(fallbackFeedback(n,t).length<=120);
});

test('W9 W11 prompt templates expand and disabled resources are not loaded',async t=>{
 let seen=false;const f=await fixture(t,{next:async(messages,tools)=>{seen=true;assert.ok(JSON.stringify(messages).includes('PROMPT_EXPANDED_OK'));assert.ok(!tools.some(t=>t.function.name==='extension_echo'||t.function.name==='load_skill'));return {content:'done'};}});
 const prompt=path.join(f.dir,'demo.md');await fs.writeFile(prompt,'---\ndescription: Test template\n---\nPROMPT_EXPANDED_OK $1');
 const task=await f.app.engine.create({goal:'/demo hello',configOverrides:{prompts:[{path:prompt,enabled:true}],skills:[{path:path.resolve('tests/fixtures/skill-demo'),enabled:false}],extensions:[{path:path.resolve('tests/fixtures/extension-demo.mjs'),enabled:false}]}});
 await wait(()=>['review','failed'].includes(f.app.engine.get(task.id).status));assert.equal(f.app.engine.get(task.id).status,'review',f.app.engine.get(task.id).note);assert.ok(seen);
});

test('W2 a request body finishing after chat switch cannot resume the old task',async t=>{
 const f=await fixture(t,{next:async()=>({tool_calls:[{id:'q',function:{name:'ask_user',arguments:'{"question":"wait"}'}}]})});
 const task=await f.app.engine.create({goal:'wait'});await wait(()=>f.app.engine.get(task.id).pending);
 const next=(await f.request('/api/sessions',{action:'create'})).data;const generation=f.app.sessions.generation;
 let request;const result=new Promise((resolve,reject)=>{request=http.request(f.app.origin+'/api/tasks/'+task.id+'/control',{method:'POST',headers:{'x-vwa-token':f.app.token,'x-talk-session':'main','x-talk-generation':String(generation),'Content-Type':'application/json'}},res=>{let value='';res.on('data',c=>value+=c);res.on('end',()=>resolve({status:res.statusCode,value}));});request.on('error',reject);request.write('{"action":');});
 await new Promise(r=>setTimeout(r,40));await f.request('/api/sessions',{action:'switch',id:next.id});request.end('"resume"}');
 assert.equal((await result).status,400);assert.equal(f.app.engine.get(task.id).status,'paused');
});

test('W9 invalid merged chat configuration is rejected without corrupting saved state',async t=>{
 const f=await fixture(t,{next:async()=>({content:'ok'})});
 assert.equal((await f.request('/api/pi-config',{scope:'chat',config:{contextWindow:4096}})).status,400);
 assert.deepEqual(f.app.sessions.get('main').overrides,{});assert.equal((await f.request('/api/pi-config')).status,200);
 assert.equal((await f.request('/api/sessions',{action:'update',id:'main',patch:{overrides:{contextWindow:4096}}})).status,400);
 assert.deepEqual(f.app.sessions.get('main').overrides,{});
});

test('W9 task failures redact task-specific credentials and MCP transport declarations are checked',async t=>{
 const key='fixture-chat-only-secret';const f=await fixture(t,{next:async()=>{throw new Error('gateway failure '+key);}});
 const task=await f.app.engine.create({goal:'redaction test',configOverrides:{apiKey:key}});await wait(()=>f.app.engine.get(task.id).status==='failed');
 assert.ok(!JSON.stringify((await f.request('/api/tasks/'+task.id)).data).includes(key));
 assert.throws(()=>validatePi({mcpServers:{bad:{command:'node',type:'unknown'}}}),/MCP类型/);
 assert.throws(()=>validatePi({mcpServers:{bad:{command:'node',type:'http'}}}),/不匹配/);
});

test('W9 null collection and policy settings fail validation rather than breaking the settings UI',()=>{
 for(const config of [{tools:null},{mcpServers:null},{compaction:null},{permissionMode:''}])assert.throws(()=>validatePi(config));
});

test('W1 legacy data migration creates a backup and restart selects main without erasing history',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-migrate-'));const {Store}=await import('../../src/store.mjs');let app;
 try{
  const legacy={format:2,messages:[{id:'old-message',role:'user',text:'retained-history'}],receipts:{},links:{}};await fs.writeFile(path.join(dir,'conversation.json'),JSON.stringify(legacy));
  const store=new Store(path.join(dir,'tasks.sqlite'));store.save({id:'old-task',goal:'retained',title:'retained',version:1,status:'review',createdAt:new Date().toISOString(),messages:[],result:'old-result'},'result');store.close();
  app=await createServer({dataDir:dir,port:0,settings:()=>({workspace:dir}),gateway:{next:async()=>({content:'unused'})}});
  assert.equal(app.engine.get('old-task').sessionId,'main');assert.equal(app.sessions.conversation('main').view()[0].text,'retained-history');
  const files=await fs.readdir(dir);assert.ok(files.some(n=>n.startsWith('tasks.before-sessions-')));assert.ok(files.some(n=>n.startsWith('conversation.json.before-sessions-')));
  const other=app.sessions.create('other');await app.sessions.switchTo(other.id,()=>app.engine.pauseSession('main'));await app.close();app=null;
  const sessions=new Sessions(dir);assert.equal(sessions.activeId,'main');assert.equal(sessions.conversation('main').view()[0].text,'retained-history');assert.deepEqual(JSON.parse(await fs.readFile(path.join(dir,'conversation.json'),'utf8')),legacy);
 }finally{await app?.close();assert.ok(dir.startsWith(path.join(os.tmpdir(),'talk-migrate-')));await fs.rm(dir,{recursive:true,force:true});}
});
