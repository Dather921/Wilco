import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Gateway } from '../../src/gateway.mjs';

test('gateway parses fragmented SSE tool arguments and streamed text',async t=>{
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const c of req)body+=c;
    assert.equal(JSON.parse(body).stream,true);
    assert.equal(JSON.parse(body).chat_template_kwargs,undefined);
    res.writeHead(200,{'Content-Type':'text/event-stream','Server-Timing':'queue;dur=12.5;desc="private", prefill;dur=20'});
    const chunks=[{choices:[{delta:{content:'检查中'}}]},
      {choices:[{delta:{tool_calls:[{index:0,id:'call1',function:{name:'read_file',arguments:'{"path":'}}]}}]},
      {choices:[{delta:{tool_calls:[{index:0,function:{arguments:'"a.txt"}'}}]}}]},{choices:[],usage:{prompt_tokens:123,completion_tokens:7}}];
    const wire=chunks.map(x=>'data: '+JSON.stringify(x)+'\n\n').join('')+'data: [DONE]\n\n';
    for(let i=0;i<wire.length;i+=7)res.write(wire.slice(i,i+7));res.end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const g=new Gateway(()=>({baseUrl:`http://127.0.0.1:${server.address().port}`,apiKey:'fake',model:'test'}));let text='',timing;
  const answer=await g.next([{role:'user',content:'hello'}],[],new AbortController().signal,d=>text+=d,{onTiming:value=>{timing=value;}});
  assert.equal(timing.streamed,true);
  assert.ok(timing.network.uploadBytes>0&&timing.bodyBytes>0);
  assert.equal(timing.network.connection,'new');
  assert.ok(timing.network.uploadDoneMs>=timing.network.sendHeadersMs);
  assert.ok(timing.firstBodyMs>=timing.headersMs&&timing.firstDeltaMs>=timing.firstBodyMs);
  assert.deepEqual(timing.network.serverTiming,[{name:'queue',durationMs:12.5},{name:'prefill',durationMs:20}]);
  assert.ok(timing.headersMs>=0&&timing.firstOutputMs>=timing.headersMs&&timing.lastOutputMs>=timing.firstOutputMs&&timing.totalMs>=timing.lastOutputMs);
  assert.deepEqual(answer.usage,{prompt_tokens:123,completion_tokens:7});assert.equal(text,'检查中');assert.equal(answer.tool_calls[0].function.name,'read_file');assert.equal(JSON.parse(answer.tool_calls[0].function.arguments).path,'a.txt');
});

test('model listing reports an actionable missing-address error',async()=>{
 await assert.rejects(new Gateway(()=>({baseUrl:'',apiKey:''})).models(),/Pi设置填写完整网关地址/);
});

test('dedicated editor can disable reasoning without changing normal model requests',async t=>{
  const server=http.createServer(async(req,res)=>{let body='';for await(const c of req)body+=c;assert.deepEqual(JSON.parse(body).chat_template_kwargs,{enable_thinking:false});res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'正文'}}]}));});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>server.close(r)));
  const g=new Gateway(()=>({baseUrl:`http://127.0.0.1:${server.address().port}`,model:'fixture',apiKey:'fixture',enableThinking:false}));
  let timing;
  assert.equal((await g.next([],[],new AbortController().signal,undefined,{onTiming:value=>{timing=value;}})).content,'正文');
  assert.equal(timing.streamed,false);
  assert.equal(timing.firstOutputMs,undefined);
  assert.ok(timing.totalMs>=timing.headersMs);
});


test('gateway preserves transport samples when the request is cancelled before response headers',async t=>{
  const controller=new AbortController();
  const server=http.createServer(req=>{req.resume();req.on('end',()=>controller.abort());});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const gateway=new Gateway(()=>({baseUrl:`http://127.0.0.1:${server.address().port}`,apiKey:'fixture',model:'fixture'}));
  let timing;
  await assert.rejects(gateway.next([],[],controller.signal,undefined,{onTiming:value=>{timing=value;}}),{name:'AbortError'});
  assert.equal(timing.completed,false);
  assert.equal(timing.headersMs,undefined);
  assert.ok(timing.network.uploadDoneMs>=0&&timing.totalMs>=timing.network.uploadDoneMs);
});
