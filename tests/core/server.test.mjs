import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {get} from 'node:http';
import { createServer } from '../../src/server.mjs';

test('local API requires authentication, rejects foreign origins, and hides key',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vwa-http-'));
  const app=await createServer({port:0,dataDir:dir,gateway:{models:async()=>['fake'],next:async()=>({content:'done'})}});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  assert.equal((await fetch(app.origin+'/api/tasks')).status,401);
  const headers={'x-vwa-token':app.token};
  const settings=await fetch(app.origin+'/api/settings',{headers}).then(r=>r.json());
  assert.equal(Object.hasOwn(settings,'apiKey'),false);assert.equal(typeof settings.hasApiKey,'boolean');
  assert.equal((await fetch(app.origin+'/api/tasks',{headers:{...headers,origin:'https://untrusted.invalid'}})).status,403);
  const res=await fetch(app.origin+'/api/tasks',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({goal:'test',workspace:dir})});
  assert.equal(res.status,201);const task=await res.json();assert.ok(task.id);
  const html=await fetch(app.origin+'/',{headers}).then(r=>r.text());assert.ok(html.includes('<title>Wilco</title>'));
});

test('browser lab protects trace APIs and only embeds the editor on its own origin',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vwa-web-lab-'));
  const app=await createServer({port:0,dataDir:dir,settings:()=>({workspace:dir,apiKey:'test-secret-key'}),
    detailedTrace:true,webLab:{status:()=>({speech:{}})}});
  t.after(async()=>{await app.close();await fs.rm(dir,{recursive:true,force:true});});
  assert.equal((await fetch(app.origin+'/api/lab/pi')).status,401);
  assert.equal((await fetch(app.origin+'/lab',{headers:{'sec-fetch-site':'cross-site'}})).status,401);
  const cookie=await new Promise((resolve,reject)=>{
    get(app.origin+'/lab',{headers:{'sec-fetch-site':'none','sec-fetch-mode':'navigate','sec-fetch-dest':'document'}},response=>{
      response.resume();
      if(response.statusCode!==200)return reject(Error('Lab navigation rejected'));
      resolve(response.headers['set-cookie']?.[0]);
    }).on('error',reject);
  });
  assert.match(cookie,/HttpOnly; SameSite=Strict/u);
  const headers={cookie:cookie.split(';')[0]};
  const panel=await fetch(app.origin+'/api/lab/pi',{headers}).then(response=>response.json());
  assert.match(panel.system,/load_skill/u);
  assert.doesNotMatch(JSON.stringify(panel),/test-secret-key/u);
  assert.equal((await fetch(app.origin+'/api/lab/pi',{headers:{...headers,origin:'http://foreign.invalid'}})).status,403);
  assert.equal((await fetch(app.origin+'/api/tasks',{method:'POST',headers})).status,405);
  const editor=await fetch(app.origin+'/editor.html?lab=1',{headers});
  assert.match(editor.headers.get('content-security-policy'),/frame-ancestors 'self'/u);
  const normalEditor=await fetch(app.origin+'/editor.html',{headers});
  assert.match(normalEditor.headers.get('content-security-policy'),/frame-ancestors 'none'/u);
  const start=await fetch(app.origin+'/api/workbench-traces',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({action:'start'})});
  const {id}=await start.json();
  const observed=await fetch(app.origin+'/api/lab/trace?id='+id,{headers}).then(response=>response.json());
  assert.equal(observed.session.trigger,'lab-recording');
  assert.deepEqual(observed.details,[]);
  assert.deepEqual(observed.dispatch,[]);
});
