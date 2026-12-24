import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {DatabaseSync} from 'node:sqlite';
import {Store} from '../../src/store.mjs';import {createServer} from '../../src/server.mjs';
test('first server launch preserves a durable legacy checkpoint database before migration',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'talk-checkpoint-backup-'));let server;
 try{const store=new Store(path.join(dir,'tasks.sqlite'));const legacy={id:'legacy',sessionId:'main',status:'paused',version:1,createdAt:new Date().toISOString(),messages:[],piMessages:[{role:'user',content:'fixture'}]};store.db.prepare('INSERT INTO tasks VALUES (?,?)').run(legacy.id,JSON.stringify(legacy));store.close();
 server=await createServer({dataDir:dir,port:0,settings:()=>({workspace:dir})});
 const db=new DatabaseSync(path.join(dir,'tasks.before-0.9-checkpoints.sqlite'),{readOnly:true});assert.deepEqual(JSON.parse(db.prepare('SELECT body FROM tasks').get().body).piMessages,legacy.piMessages);db.close();
 }finally{await server?.close();await fs.rm(dir,{recursive:true,force:true});}
});
