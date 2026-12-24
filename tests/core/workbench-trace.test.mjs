import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {WorkbenchTraces} from '../../src/workbench-trace.mjs';
import {createServer} from '../../src/server.mjs';

test('trace metadata remains correlated, excludes content, and clearing fences queued writes',()=>{
  const db=new DatabaseSync(':memory:'),traces=new WorkbenchTraces(db);
  const id=traces.start('main','wake');
  traces.event(id,'model','request.start',{itemId:'part-1',characters:123,text:'private speech',prompt:'private prompt',audio:'AAAA',apiKey:'secret'});
  traces.event(id,'model','request.end',{itemId:'part-1',durationMs:1200,kind:'edit'});
  traces.end(id,'completed');
  const result=traces.read(id,'main');
  assert.equal(result.session.status,'completed');
  assert.equal(result.events.find(row=>row.name==='request.end').data.itemId,'part-1');
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.ok(!JSON.stringify(result).includes('secret'));
  assert.throws(()=>traces.read(id,'other'));
  traces.clear('main');traces.event(id,'model','late.result',{itemId:'part-1'});traces.flush();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workbench_trace_events').get().n,0);
  traces.close();db.close();
  assert.doesNotThrow(()=>{
    traces.end(id,'interrupted');
    traces.event(id,'model','request.end',{durationMs:100});
    traces.flush();traces.close();
    assert.equal(traces.belongs(id,'main'),false);
    assert.equal(traces.start('main','late'),undefined);
  });
});

test('trace API isolates chats and preserves manuscript when diagnostic history is cleared',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'talk-traces-'));
  const app=await createServer({port:0,dataDir:directory,settings:()=>({workspace:directory})});
  t.after(async()=>{await app.close();await fs.rm(directory,{recursive:true,force:true});});
  const headers={'x-vwa-token':app.token,'Content-Type':'application/json'};
  const editorResponse=await fetch(app.origin+'/api/editor',{headers});await editorResponse.json();
  const editor=app.editors.get('main');editor.begin();editor.receive({inputSessionId:editor.state.inputSessionId,id:'literal',text:'逐字输入保留文稿'});await editor.finish();
  const id=app.workbenchTraces.start('main','wake');app.workbenchTraces.event(id,'desktop','window.shown');
  assert.equal((await fetch(app.origin+'/api/workbench-traces')).status,401);
  const detail=await (await fetch(app.origin+'/api/workbench-traces/'+id,{headers})).json();assert.equal(detail.session.id,id);
  await fetch(app.origin+'/api/workbench-traces',{method:'POST',headers,body:JSON.stringify({action:'clear'})});
  assert.deepEqual(await (await fetch(app.origin+'/api/workbench-traces',{headers})).json(),[]);
  assert.equal(editor.view().text,'保留文稿');
});
