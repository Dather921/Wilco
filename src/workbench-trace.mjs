import {randomUUID} from 'node:crypto';

const lanes = new Set(['desktop', 'capture', 'asr', 'editor', 'model', 'dispatcher', 'tts', 'ui']);
const fields = new Set(['trigger', 'stage', 'status', 'reason', 'code', 'durationMs', 'characters',
  'pending', 'version', 'revision', 'itemId', 'taskId', 'agentId', 'workItemId', 'requestId',
  'documentId', 'inputSessionId', 'route', 'kind', 'count', 'bytes', 'frames', 'backend', 'fresh',
  'surface','observedAt','windowId','previous','longCount','longMaxMs','longTotalMs','frameMaxMs','frames','state','responseId','contextState','queueMs','receivedSamples','scheduledSamples','endedSamples','tool','attempt','voice','profile','questionId','executionId','allowed','recognized']);

// Metadata only. Callers cannot accidentally persist PCM, manuscript or model prompts.
export function traceMetadata(value = {}) {
  const result = {};
  if(!value||typeof value!=='object')return result;
  for (const [key, entry] of Object.entries(value)) {
    if (!fields.has(key)) continue;
    if (typeof entry === 'string') result[key] = entry.slice(0, 180);
    else if (typeof entry === 'boolean' || typeof entry === 'number' && Number.isFinite(entry)) result[key] = entry;
  }
  return result;
}

export class WorkbenchTraces {
  constructor(db,{detailed=true,maxAudioBytes=256*1024*1024,maxTraceAudioBytes=64*1024*1024,sanitize=value=>value}={}) {
    this.db = db;
    this.closed = false;
    this.queue = [];
    this.dropped = 0;
    Object.assign(this,{detailed,maxAudioBytes,maxTraceAudioBytes,sanitize});this.audioIds=new Map();this.audioLimited=new Set();
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_traces (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, started INTEGER NOT NULL,
      ended INTEGER, status TEXT NOT NULL, trigger TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS workbench_trace_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, trace_id TEXT NOT NULL,
      time INTEGER NOT NULL, lane TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workbench_trace_events_session ON workbench_trace_events(trace_id,seq);`);
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_trace_details (seq INTEGER PRIMARY KEY AUTOINCREMENT,trace_id TEXT NOT NULL,item_id TEXT NOT NULL,step TEXT NOT NULL,time INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workbench_trace_details_session ON workbench_trace_details(trace_id,seq);`);
    if(detailed)db.exec(`CREATE TABLE IF NOT EXISTS workbench_trace_audio(seq INTEGER PRIMARY KEY AUTOINCREMENT,trace_id TEXT NOT NULL,audio_id TEXT NOT NULL,stream TEXT NOT NULL,time INTEGER NOT NULL,rate INTEGER NOT NULL,pcm BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS workbench_trace_audio_session ON workbench_trace_audio(trace_id,audio_id,seq);`);
    this.hasAudio=Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='workbench_trace_audio'").get());
    db.prepare("UPDATE workbench_traces SET status='interrupted',ended=? WHERE ended IS NULL").run(Date.now());
  }
  start(chatId, trigger = 'window') {
    if(this.closed)return;
    const id = randomUUID();
    this.db.prepare('INSERT INTO workbench_traces VALUES (?,?,?,NULL,?,?)')
      .run(id, chatId, Date.now(), 'active', String(trigger).slice(0, 40));
    this.event(id, 'desktop', 'session.start', {trigger});
    // Bound storage by complete sessions, keeping active recordings intact.
    const expired = this.db.prepare('SELECT id FROM workbench_traces WHERE ended IS NOT NULL ORDER BY started DESC LIMIT -1 OFFSET 199').all();
    for (const row of expired) {
      if(this.hasAudio)this.db.prepare('DELETE FROM workbench_trace_audio WHERE trace_id=?').run(row.id);
      this.db.prepare('DELETE FROM workbench_trace_details WHERE trace_id=?').run(row.id);
      this.db.prepare('DELETE FROM workbench_trace_events WHERE trace_id=?').run(row.id);
      this.db.prepare('DELETE FROM workbench_traces WHERE id=?').run(row.id);
    }
    return id;
  }
  belongs(id, chatId) {
    if(this.closed)return false;
    return Boolean(this.db.prepare('SELECT 1 FROM workbench_traces WHERE id=? AND chat_id=?').get(id, chatId));
  }
  event(id, lane, name, data = {}) {
    if(this.closed)return;
    if (!id || !lanes.has(lane) || !/^[a-z][a-zA-Z0-9_.-]{0,79}$/.test(name)) return;
    if (this.queue.length >= 512) { this.dropped++; return; }
    this.queue.push({id, time: Date.now(), lane, name, data: traceMetadata(data)});
    if (!this.scheduled) this.scheduled = setImmediate(() => { this.scheduled = null; this.flush(); });
  }
  detail(id,itemId,step,body){
    try{return this.writeDetail(id,itemId,step,body);}catch{this.dropped++;}
  }
  writeDetail(id,itemId,step,body){
    if(!this.detailed||this.closed||!id||typeof itemId!=='string'||!['speech','model.input','model.output','model.transport','model.validation','document','speech.summary','tts.request','tts.chunk','tts.end','tts.error','playback','asr.event','pi.dispatch'].includes(step))return;
    const serialized=JSON.stringify(this.sanitize(body), (key,value)=>/^(?:apiKey|authorization|password|cookie|headers|audio|pcm)$/iu.test(key)?'[REDACTED]':value);
    if(serialized.length>240000){this.event(id,'model','detail.truncated',{itemId,characters:serialized.length});return;}
    const total=this.db.prepare('SELECT COALESCE(SUM(length(CAST(body AS BLOB))),0) total,COALESCE(SUM(CASE WHEN trace_id=? THEN length(CAST(body AS BLOB)) ELSE 0 END),0) current FROM workbench_trace_details').get(id);
    if(total.total+serialized.length>64*1024*1024||total.current+serialized.length>16*1024*1024){this.event(id,'model','detail.truncated',{itemId,reason:'diagnostic_text_limit'});return;}
    this.db.prepare(`INSERT INTO workbench_trace_details(trace_id,item_id,step,time,body) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workbench_traces WHERE id=?) AND (SELECT COUNT(*) FROM workbench_trace_details WHERE trace_id=?)<20000`).run(id,itemId,step,Date.now(),serialized,id,id);
  }
  audio(id,stream,pcm,rate){
    try{return this.writeAudio(id,stream,pcm,rate);}catch{this.dropped++;}
  }
  writeAudio(id,stream,pcm,rate){
    if(!this.detailed||this.closed||!id||!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||![16000,22050,24000,44100,48000].includes(rate)||!this.db.prepare('SELECT 1 FROM workbench_traces WHERE id=?').get(id))return;
    const totals=this.db.prepare('SELECT COALESCE(SUM(length(pcm)),0) total,COALESCE(SUM(CASE WHEN trace_id=? THEN length(pcm) ELSE 0 END),0) current FROM workbench_trace_audio').get(id);
    if(totals.total+pcm.length>this.maxAudioBytes||totals.current+pcm.length>this.maxTraceAudioBytes){if(!this.audioLimited.has(id)){this.audioLimited.add(id);this.event(id,'tts','audio.limit',{reason:'diagnostic_storage_limit'});}return;}
    const key=id+':'+stream;let audioId=this.audioIds.get(key);if(!audioId){audioId=randomUUID();this.audioIds.set(key,audioId);}
    this.db.prepare('INSERT INTO workbench_trace_audio(trace_id,audio_id,stream,time,rate,pcm) VALUES (?,?,?,?,?,?)').run(id,audioId,String(stream).slice(0,240),Date.now(),rate,pcm);return audioId;
  }
  audioList(id){return this.hasAudio?this.db.prepare('SELECT audio_id AS id,stream,MIN(time) started,rate,SUM(length(pcm)) bytes,COUNT(*) chunks FROM workbench_trace_audio WHERE trace_id=? GROUP BY audio_id ORDER BY MIN(seq)').all(id).map(row=>({...row,durationMs:row.bytes/2/row.rate*1000})):[];}
  wav(id,audioId,chatId){
    if(this.closed||!this.belongs(id,chatId)||!this.hasAudio)throw Error('录音不存在或不属于当前聊天');
    const rows=this.db.prepare('SELECT rate,pcm FROM workbench_trace_audio WHERE trace_id=? AND audio_id=? ORDER BY seq').all(id,audioId);if(!rows.length)throw Error('音频不存在或已清理');
    const rate=rows[0].rate;if(rows.some(r=>r.rate!==rate))throw Error('音频采样率不一致');const pcm=Buffer.concat(rows.map(r=>Buffer.from(r.pcm))),header=Buffer.alloc(44);
    header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);header.writeUInt32LE(rate,24);header.writeUInt32LE(rate*2,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);return Buffer.concat([header,pcm]);
  }
  flush() {
    if(this.closed)return;
    if (!this.queue.length) return;
    const rows = this.queue.splice(0);
    let transaction=false;
    try {
      this.db.exec('BEGIN');transaction=true;
      const insert = this.db.prepare(`INSERT INTO workbench_trace_events(trace_id,time,lane,name,data)
        SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workbench_traces WHERE id=?)
        AND (SELECT COUNT(*) FROM workbench_trace_events WHERE trace_id=?)<10000`);
      for (const row of rows) insert.run(row.id, row.time, row.lane, row.name, JSON.stringify(row.data), row.id, row.id);
      this.db.exec('COMMIT');
    } catch {
      if(transaction)this.db.exec('ROLLBACK');
      this.dropped += rows.length;
    }
  }
  end(id, status = 'completed') {
    if (this.closed||!id) return;
    const session=this.db.prepare('SELECT ended FROM workbench_traces WHERE id=?').get(id);
    if(!session||session.ended!==null)return;
    this.event(id, 'desktop', 'session.end', {status});
    this.flush();
    this.db.prepare('UPDATE workbench_traces SET ended=?,status=? WHERE id=? AND ended IS NULL')
      .run(Date.now(), status, id);
  }
  list(chatId) {
    this.flush();
    return this.db.prepare(`SELECT t.*,COUNT(e.seq) AS events,
      SUM(CASE WHEN e.name LIKE '%error%' OR e.name LIKE '%failed%' OR e.name LIKE '%unresponsive%' OR e.name LIKE '%rejected%' OR e.name LIKE '%stalled%' OR e.name LIKE '%suspect%' OR e.name LIKE '%drag_no_move%' THEN 1 ELSE 0 END) AS errors
      FROM workbench_traces t LEFT JOIN workbench_trace_events e ON e.trace_id=t.id
      WHERE t.chat_id=? GROUP BY t.id ORDER BY started DESC LIMIT 200`).all(chatId);
  }
  read(id, chatId) {
    this.flush();
    const session = this.db.prepare('SELECT * FROM workbench_traces WHERE id=? AND chat_id=?').get(id, chatId);
    if (!session) throw Error('Trace不存在或不属于当前聊天');
    const events = this.db.prepare('SELECT * FROM workbench_trace_events WHERE trace_id=? ORDER BY seq').all(id)
      .map(row => ({...row, data: JSON.parse(row.data), elapsedMs: row.time - session.started}));
    const details=this.db.prepare('SELECT * FROM workbench_trace_details WHERE trace_id=? ORDER BY seq').all(id).map(row=>({...row,body:JSON.parse(row.body)}));
    return {schemaVersion: 3, session, events,details,audio:this.audioList(id),detailed:this.detailed,droppedEvents: this.dropped};
  }
  clear(chatId) {
    this.flush();
    if(this.hasAudio)this.db.prepare('DELETE FROM workbench_trace_audio WHERE trace_id IN (SELECT id FROM workbench_traces WHERE chat_id=?)').run(chatId);
    this.db.prepare('DELETE FROM workbench_trace_details WHERE trace_id IN (SELECT id FROM workbench_traces WHERE chat_id=?)').run(chatId);
    this.db.prepare('DELETE FROM workbench_trace_events WHERE trace_id IN (SELECT id FROM workbench_traces WHERE chat_id=?)').run(chatId);
    this.db.prepare('DELETE FROM workbench_traces WHERE chat_id=?').run(chatId);
  }
  close() {
    if(this.closed)return;
    clearImmediate(this.scheduled);
    this.flush();
    this.db.prepare("UPDATE workbench_traces SET status='interrupted',ended=? WHERE ended IS NULL").run(Date.now());
    this.closed = true;
    this.queue = [];
  }
}
