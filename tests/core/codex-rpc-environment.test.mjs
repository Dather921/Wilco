import test from 'node:test';
import assert from 'node:assert/strict';
import {CodexRpc} from '../../src/codex-rpc.mjs';

test('independent Codex process ignores parent desktop runtime routing and retains user environment',async()=>{
 const routing=['CODEX_APP_RUNTIME_CLI_PATH','CODEX_APP_TOOLS_PIPE_PATH','CODEX_WINDOWS_REGISTERED_CORE','CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY'];
 const values={...Object.fromEntries(routing.map(name=>[name,'parent-only'])),CODEX_HOME:'fixture-auth-home',TALK_CODEX_PROVIDER_CREDENTIAL:'fixture-only'};
 const before=Object.fromEntries(Object.keys(values).map(name=>[name,process.env[name]]));
 let rpc;
 try{
  Object.assign(process.env,values);
  const script=`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);process.stdout.write(JSON.stringify({id:m.id,result:{routing:${JSON.stringify(routing)}.filter(name=>process.env[name]!==undefined),home:process.env.CODEX_HOME,credential:process.env.TALK_CODEX_PROVIDER_CREDENTIAL}})+'\\n');});`;
  rpc=new CodexRpc(process.execPath,['-e',script],{timeoutMs:5000});
  const result=await rpc.request('environment/probe');
  assert.deepEqual(result,{routing:[],home:'fixture-auth-home',credential:'fixture-only'});
  for(const name of routing)assert.equal(process.env[name],'parent-only');
 }finally{
  await rpc?.close();
  for(const [name,value]of Object.entries(before)){if(value===undefined)delete process.env[name];else process.env[name]=value;}
 }
});
