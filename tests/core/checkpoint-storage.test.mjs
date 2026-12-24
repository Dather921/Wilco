import test from 'node:test';import assert from 'node:assert/strict';import {Store} from '../../src/store.mjs';
test('legacy screenshot checkpoint migrates atomically and survives ordinary state updates',()=>{
 const store=new Store(':memory:');const task={id:'t',status:'paused',piMessages:[{role:'user',content:[{type:'image',data:'synthetic'.repeat(10000)}]}]};
 store.db.prepare('INSERT INTO tasks VALUES (?,?)').run('t',JSON.stringify(task));
 const legacy=store.load()[0];store.save(legacy,'control');
 assert.equal(JSON.parse(store.db.prepare('SELECT body FROM tasks').get().body).piMessages,undefined);
 assert.deepEqual(store.load()[0].piMessages,task.piMessages);
 const reloaded=store.load()[0];store.db.exec("CREATE TRIGGER reject_checkpoint BEFORE UPDATE ON task_checkpoints BEGIN SELECT RAISE(ABORT,'checkpoint rewritten'); END");
 reloaded.status='running';store.save(reloaded,'started');assert.deepEqual(store.load()[0].piMessages,task.piMessages);
 reloaded.piMessages=[...reloaded.piMessages,{role:'assistant',content:'new'}];assert.throws(()=>store.save(reloaded,'checkpoint'),/checkpoint rewritten/);
 assert.deepEqual(store.load()[0].piMessages,task.piMessages);store.close();
});
