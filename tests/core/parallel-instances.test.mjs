import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {Engine} from '../../src/engine.mjs';import {Store} from '../../src/store.mjs';import {Tools} from '../../src/tools.mjs';import {PiExecutor} from '../../src/pi-executor.mjs';import {WorkDispatcher} from '../../src/work-dispatcher.mjs';
import http from 'node:http';import {once} from 'node:events';
const wait=async predicate=>{const until=Date.now()+10000;while(!predicate()){if(Date.now()>until)throw Error('instance deadline');await new Promise(r=>setTimeout(r,5));}};
test('four full-access Pi instances overlap, independent cancellation and same-agent follow-up retains checkpoint',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-instances-')),store=new Store(':memory:'),waiting=new Map(),seen=[];
 const settings=()=>({workspace:dir,model:'fixture',apiKey:'fixture',confirmTasks:false,permissionMode:'test-full',pi:{permissionMode:'test-full',tools:['read_file','write_file','run_command','desktop_observe','desktop_action','system_info']}});
 const gateway={next:async(messages,_tools,signal)=>{const input=JSON.stringify(messages.filter(m=>m.role==='user').at(-1)?.content);seen.push(messages);const key=String(input).match(/独立目标[ABCD]/)?.[0];if(String(input).includes('后续要求'))return {content:'已在原实例修改'};return new Promise((resolve,reject)=>{waiting.set(key,()=>resolve({content:key+'完成'}));signal.addEventListener('abort',()=>reject(new DOMException('cancel','AbortError')),{once:true});});}};
 const engine=new Engine({store,settings,gateway,tools:new Tools(),executor:new PiExecutor(),concurrency:4}),dispatcher=new WorkDispatcher({db:store.db,engine,settings});
 t.after(async()=>{for(const release of waiting.values())release();dispatcher.close();await engine.shutdown();store.close();await fs.rm(dir,{recursive:true,force:true});});
 const decisions=[];for(const key of ['A','B','C','D'])decisions.push(await dispatcher.dispatch({route:'spawn_new_task',requirements:'独立目标'+key},{sourceId:key,sourceText:'独立目标'+key}));
 await wait(()=>waiting.size===4);assert.equal(engine.runs.size,4);assert.equal(new Set(decisions.map(d=>d.taskId)).size,4);assert.equal(new Set(decisions.map(d=>d.agentId)).size,4);assert.ok(engine.list().every(t=>t.permissions.desktop&&t.permissions.shell));
 dispatcher.control({chatId:'main',taskId:decisions[0].taskId,action:'cancel'});await wait(()=>dispatcher.state.items[0].status==='cancelled'&&engine.runs.size===3);assert.equal(engine.runs.size,3);
 for(const key of ['B','C','D'])waiting.get('独立目标'+key)();await wait(()=>dispatcher.state.items.slice(1).every(i=>i.status==='completed'));
 for(const [index,key] of ['B','C','D'].entries())assert.equal(dispatcher.state.items[index+1].result,'独立目标'+key+'完成');
 const previous=dispatcher.state.items[1],previousExecution=engine.get(previous.executionId);assert.ok(previousExecution.piMessages.length);
 const follow=await dispatcher.dispatch({route:'enqueue_existing',taskId:decisions[1].taskId,agentId:decisions[1].agentId,requirements:'后续要求：补充结果'},{sourceId:'follow'});await wait(()=>dispatcher.state.items.at(-1).status==='completed');
 assert.equal(follow.agentId,decisions[1].agentId);assert.equal(engine.get(dispatcher.state.items.at(-1).executionId).continuationId,previous.executionId);assert.ok(JSON.stringify(seen.at(-1)).includes('独立目标B完成'));assert.ok(!JSON.stringify(seen.at(-1)).includes('独立目标C完成'));
 await assert.rejects(dispatcher.dispatch({route:'interrupt_existing',requirements:'修改最近任务'},{sourceId:'ambiguous'}),/明确指向/);
 await assert.rejects(dispatcher.dispatch({route:'spawn_new_task',taskId:decisions[1].taskId,requirements:'另一个目标'},{sourceId:'wrong-target'}),/不能引用/);
});

test('real worker MCP operations lease in the owner thread while unrelated reasoning continues',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-mcp-leases-')),store=new Store(':memory:');let active=0,maxActive=0,calls=0;
 const server=http.createServer(async(req,res)=>{if(req.method!=='POST'){res.writeHead(405);res.end();return;}let raw='';for await(const chunk of req)raw+=chunk;const m=JSON.parse(raw);if(m.id===undefined){res.writeHead(202);res.end();return;}
 let result;if(m.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'parallel-fixture',version:'1'}};else if(m.method==='tools/list')result={tools:[{name:'echo',inputSchema:{type:'object',properties:{}}}]};else{active++;calls++;maxActive=Math.max(maxActive,active);await new Promise(r=>setTimeout(r,40));active--;result={content:[{type:'text',text:'MCP private fixture'}]};}
 res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));});server.listen(0,'127.0.0.1');await once(server,'listening');
 const settings=()=>({workspace:dir,model:'fixture',apiKey:'fixture',pi:{permissionMode:'test-full',tools:['read_file'],mcpServers:{demo:{url:`http://127.0.0.1:${server.address().port}/mcp`}}}});
 const gateway={next:async messages=>JSON.stringify(messages).includes('safe-query')?{content:'independent reasoning result'}:messages.some(m=>m.role==='tool')?{content:'MCP operation completed'}:{tool_calls:[{id:'external',type:'function',function:{name:'mcp__demo__echo',arguments:'{}'}}]}};
 const engine=new Engine({store,settings,gateway,tools:new Tools(),executor:new PiExecutor(),concurrency:4});
 t.after(async()=>{engine.resources.protectInput('voice',false);await engine.shutdown();store.close();await new Promise(r=>server.close(r));await fs.rm(dir,{recursive:true,force:true});});
 engine.resources.protectInput('voice',true);const a=await engine.create({goal:'client-A'}),b=await engine.create({goal:'client-B'}),c=await engine.create({goal:'safe-query'});
 await wait(()=>engine.get(a.id).resourceWait&&engine.get(b.id).resourceWait&&engine.get(c.id).status==='review');assert.equal(calls,0);
 engine.resources.protectInput('voice',false);await wait(()=>engine.get(a.id).status==='review'&&engine.get(b.id).status==='review');assert.equal(calls,2);assert.equal(maxActive,1);assert.equal(engine.resources.active.size,0);
});
