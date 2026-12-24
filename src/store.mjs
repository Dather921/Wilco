import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class Store {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.configDir=file===':memory:'?null:path.join(path.dirname(file),'execution-config');this.db = new DatabaseSync(file);this.checkpoints=new Map();
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT,
        time TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_checkpoints (task_id TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_task_seq ON events(task_id,seq);
      CREATE INDEX IF NOT EXISTS events_task_kind_seq ON events(task_id,kind,seq);`);
  }
  load() { const checkpoints=new Map(this.db.prepare('SELECT task_id,body FROM task_checkpoints').all().map(x=>[x.task_id,x.body]));return this.db.prepare('SELECT body FROM tasks').all().map(x => {const task=JSON.parse(x.body);if(checkpoints.has(task.id))task.piMessages=JSON.parse(checkpoints.get(task.id));if(checkpoints.has(task.id))this.checkpoints.set(task.id,task.piMessages);return task;}); }
  save(task, kind, payload = {}) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Engine replaces piMessages only at an explicit immutable checkpoint.
      // Keep it transactionally durable without rewriting screenshots per event.
      const {piMessages,...state}=task,changed=piMessages!==undefined&&this.checkpoints.get(task.id)!==piMessages;
      if(changed)this.db.prepare('INSERT INTO task_checkpoints VALUES (?,?) ON CONFLICT(task_id) DO UPDATE SET body=excluded.body').run(task.id,JSON.stringify(piMessages));
      this.db.prepare('INSERT INTO tasks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(task.id, JSON.stringify(state));
      const e = {sessionId:task.sessionId||'main', taskId: task.id, time: new Date().toISOString(), kind, ...payload };
      const r = this.db.prepare('INSERT INTO events(task_id,time,kind,body) VALUES (?,?,?,?)').run(task.id, e.time, kind, JSON.stringify(e));
      this.db.exec('COMMIT');
      if(changed)this.checkpoints.set(task.id,piMessages);
      return { ...e, seq: Number(r.lastInsertRowid) };
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  events(taskId) {
    return this.db.prepare('SELECT seq,body FROM events WHERE task_id=? ORDER BY seq DESC LIMIT 150').all(taskId)
      .reverse().map(x => ({ ...JSON.parse(x.body), seq: Number(x.seq) }));
  }
  hasScreenshot(taskId,name){return Boolean(this.db.prepare('SELECT 1 FROM events WHERE task_id=? AND body LIKE ? LIMIT 1').get(taskId,'%'+name+'%'));}
  fileEvents(taskId){return this.db.prepare("SELECT seq,body FROM events WHERE task_id=? AND kind='tool_end' AND json_extract(body,'$.name') IN ('read_file','write_file') ORDER BY seq DESC LIMIT 200").all(taskId).map(r=>({...JSON.parse(r.body),seq:Number(r.seq)}));}
  eventBySeq(taskId,seq){const r=this.db.prepare('SELECT seq,body FROM events WHERE task_id=? AND seq=?').get(taskId,seq);return r?{...JSON.parse(r.body),seq:Number(r.seq)}:null;}
  page(taskId,{before=Number.MAX_SAFE_INTEGER,limit=50,kind}={}){const rows=this.db.prepare('SELECT seq,body FROM events WHERE task_id=? AND seq<? '+(kind?'AND kind=? ':'')+'ORDER BY seq DESC LIMIT ?').all(...[taskId,before,...(kind?[kind]:[]),Math.max(1,Math.min(limit,100))]);const latest=this.db.prepare("SELECT body FROM events WHERE task_id=? AND kind='assistant' ORDER BY seq DESC LIMIT 1").get(taskId);return {events:rows.reverse().map(x=>({...JSON.parse(x.body),seq:x.seq})),next:rows.length?rows[0].seq:null,latestAssistant:latest?JSON.parse(latest.body).message:null};}
  close() { this.db.close(); }
}
