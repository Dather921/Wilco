import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {probeAssistant,serviceAddress} from '../../src/assistant-setup.mjs';
import {effectivePi} from '../../src/pi-config.mjs';
import {AgentAdapters} from '../../src/agent-adapters.mjs';

test('public configuration always uses native Codex without the previous provider key',t=>{
  const previous=process.env.TALK_PUBLIC_APP;
  t.after(()=>{if(previous===undefined)delete process.env.TALK_PUBLIC_APP;else process.env.TALK_PUBLIC_APP=previous;});
  process.env.TALK_PUBLIC_APP='1';
  const config=effectivePi({pi:{agentBackend:'pi',apiKey:'old-key'}},{agentBackend:'pi'});
  assert.equal(config.agentBackend,'codex');
  assert.equal(config.apiKey,'');
  assert.equal(config.codexMode,'native');
  assert.equal(config.codexTaskMode,'inherit');
  const adapters=new AgentAdapters({codexExecutor:{}});
  assert.throws(()=>adapters.get('pi'),/仅支持 Codex/);
  assert.ok(adapters.get('codex'));
});

test('setup checks the tool response, isolates credentials by endpoint, rejects redirects',async t=>{
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    requests.push(req.url);
    assert.equal(req.headers.authorization,'Bearer fixture-key');
    if(req.url==='/redirect/models'){
      res.writeHead(302,{Location:'/v1/models'});
      return res.end();
    }
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:[{id:'assistant'}]}));
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    assert.equal(body.tools[0].function.name,'check_connection');
    const call={function:{name:'check_connection',arguments:'{"ok":true}'}};
    res.end(JSON.stringify({choices:[{message:{tool_calls:body.model==='bad'?[]:[call]}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const host='http://127.0.0.1:'+server.address().port;
  const baseUrl=host+'/v1';
  const saved={editorApiKey:'fixture-key',editorBaseUrl:baseUrl};
  assert.throws(()=>serviceAddress('http://example.org'));
  assert.throws(()=>serviceAddress('https://name:password@example.org'));
  assert.deepEqual(await probeAssistant({baseUrl,action:'list'},saved),{models:['assistant']});
  assert.ok((await probeAssistant({baseUrl,model:'assistant'},saved)).duration>=0);
  await assert.rejects(probeAssistant({baseUrl,model:'bad'},saved),/测试工具/);
  await assert.rejects(probeAssistant({baseUrl:host+'/other',action:'list'},saved),/API Key/);
  await assert.rejects(probeAssistant({baseUrl:host+'/redirect',key:'fixture-key',action:'list'},saved));
  assert.deepEqual(requests,['/v1/models','/v1/chat/completions','/v1/chat/completions','/redirect/models']);
});
