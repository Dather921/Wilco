import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {ModelStore,files,selected} from '../../desktop/speech-models.cjs';

test('setup validates selections and never downloads the shared codec for silent output',()=>{
  assert.deepEqual(selected({asr:'nano',tts:'off'}),['nano']);
  assert.deepEqual(selected({asr:'qwen',tts:'light'}),['qwen','light','codec']);
  assert.throws(()=>selected({asr:'../unsafe',tts:'off'}));
});

test('interrupted model installation resumes, rejects corrupt data and reuses a verified file',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-models-'));
  const original=files.nano;
  t.after(async()=>{files.nano=original;await fs.rm(dir,{recursive:true,force:true});});
  const data=Buffer.from('known model bytes');
  files.nano={...original,bytes:data.length,sha:createHash('sha256').update(data).digest('hex')};
  const choice={asr:'nano',tts:'off'};
  let calls=0;
  const store=new ModelStore(dir,async(_,options)=>{
    calls++;
    assert.equal(options.headers.Range,'bytes=5-');
    return new Response(data.subarray(5),{status:206,headers:{'content-range':'bytes 5-16/17'}});
  });
  const file=store.file('nano');
  const temp=file+'.partial';
  await fs.writeFile(temp,data.subarray(0,5));
  const cancelled=new AbortController();
  cancelled.abort();
  await assert.rejects(store.install(choice,{signal:cancelled.signal}));
  assert.equal(store.inventory().nano.installed,false);
  await store.install(choice);
  await store.install(choice);
  assert.equal(calls,1);
  assert.deepEqual(await fs.readFile(file),data);
  await fs.writeFile(file,'broken');
  const bad=new ModelStore(dir,async()=>new Response(Buffer.alloc(data.length)));
  await assert.rejects(bad.install(choice),/下载/);
  assert.equal(await fs.readFile(file,'utf8'),'broken');
  assert.equal(bad.inventory().nano.installed,false);
});
