// Response-scoped playback. Metrics contain timing/counts only, never raw audio.
export class AudioPlayer {
  constructor(context,emit=()=>{}){this.context=context;this.emit=emit;this.responses=new Map();this.muted=false;this.next=0;context.onstatechange=()=>this.state();}
  get(id){let r=this.responses.get(id);if(!r){if(this.responses.size>=64){const old=[...this.responses.values()].find(v=>!v.sources.size&&(v.done||v.cancelled));if(old)this.responses.delete(old.id);}this.responses.set(id,r={id,sources:new Set(),seen:new Set(),received:0,scheduled:0,ended:0,receivedMs:0,sequence:0,done:false,cancelled:false,quietMs:0,longestQuietMs:0,qualityReported:false,pending:[],pendingMs:0});}return r;}
  metric(stage,r,extra={}){this.emit({stage,responseId:r?.id,receivedSamples:r?.received,scheduledSamples:r?.scheduled,endedSamples:r?.ended,receivedMs:r?.receivedMs,longestQuietMs:r?.longestQuietMs,contextState:this.context.state,queueMs:Math.max(0,this.next-this.context.currentTime)*1000,monotonicMs:performance.now(),...extra});}
  receive(frame){
    const r=this.get(frame.responseId||'legacy');const seq=frame.sequence??r.sequence+1;
    if(r.done){this.metric('discard',r,{reason:'late_after_end',sequence:seq});return;}
    if(r.seen.has(seq)){this.metric('discard',r,{reason:'duplicate',sequence:seq});return;}
    if(seq!==r.sequence+1){this.metric('error',r,{sequence:seq,reason:'non_contiguous_sequence'});this.cancel(r.id);return;}r.seen.add(seq);r.sequence=seq;
    const raw=atob(frame.audio),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    if(bytes.length%2||!Number.isFinite(frame.rate)||frame.rate<=0){this.cancel(r.id);this.metric('error',r,{reason:'invalid_pcm'});return;}
    if(r.rate&&r.rate!==frame.rate){this.metric('error',r,{reason:'sample_rate_changed'});this.cancel(r.id);return;}r.rate=frame.rate;
    const pcm=new Int16Array(bytes.buffer);r.received+=pcm.length;r.receivedMs+=pcm.length/frame.rate*1000;
    this.metric('received',r,{sequence:seq,rate:frame.rate,samples:pcm.length});
    if(r.starvedAt!==undefined){this.metric('stream_resumed',r,{gapMs:performance.now()-r.starvedAt});delete r.starvedAt;}
    if(r.cancelled||this.muted){this.metric('discard',r,{reason:r.cancelled?'cancelled':'muted',sequence:seq});return;}
    if(this.context.state==='closed'){this.metric('error',r,{reason:'context_closed'});return;}
    r.pending.push(pcm);r.pendingMs+=pcm.length/frame.rate*1000;
    if(r.pendingMs<250&&!r.done&&(r.scheduled===0||!r.sources.size))return;
    this.flush(r);
  }
  flush(r){
    if(!r.pending.length||r.cancelled)return;
    const length=r.pending.reduce((n,p)=>n+p.length,0),pcm=new Int16Array(length);let at=0;for(const p of r.pending){pcm.set(p,at);at+=p.length;}r.pending=[];r.pendingMs=0;
    const buffer=this.context.createBuffer(1,pcm.length,r.rate),samples=buffer.getChannelData(0);let energy=0;
    for(let i=0;i<pcm.length;i++){samples[i]=pcm[i]/32768;energy+=samples[i]*samples[i];}
    const rms=Math.sqrt(energy/Math.max(1,pcm.length));r.quietMs=rms<0.003?r.quietMs+buffer.duration*1000:0;r.longestQuietMs=Math.max(r.longestQuietMs,r.quietMs);
    if(r.quietMs>=3000&&!r.qualityReported){r.qualityReported=true;this.metric('quality_warning',r,{reason:'prolonged_near_silence',quietMs:r.quietMs,rms});}
    const source=this.context.createBufferSource();source.buffer=buffer;const gain=this.context.createGain?.();
    if(gain){source.connect(gain);gain.connect(this.context.destination);}else source.connect(this.context.destination);
    const when=Math.max(this.context.currentTime+0.02,this.next);const entry={source,gain,start:when,end:when+buffer.duration,samples:pcm.length};
    if(gain&&(r.scheduled===0||!r.sources.size)){gain.gain.setValueAtTime(0,when);gain.gain.linearRampToValueAtTime(1,when+Math.min(.005,buffer.duration/2));}
    r.sources.add(entry);r.scheduled+=pcm.length;this.next=entry.end;
    source.onended=()=>{r.sources.delete(entry);if(!r.cancelled)r.ended+=entry.samples;this.metric('progress',r);this.recalculate();if(!r.sources.size){if(!r.done)r.starvedAt=performance.now();this.metric(r.done?'complete':'waiting_audio',r);}this.state();};
    try{source.start(when);}catch(e){r.sources.delete(entry);this.metric('error',r,{reason:e.message});return;}
    if(r.sequence===1||r.sequence%32===0)this.metric('scheduled',r,{sequence:r.sequence,rms:Math.sqrt(energy/Math.max(1,pcm.length))});
    this.state();this.watch();
  }
  watch(){if(this.timer)return;this.timer=setInterval(()=>{this.state();if(![...this.responses.values()].some(r=>r.sources.size)){clearInterval(this.timer);this.timer=null;}},50);this.timer.unref?.();}
  state(){const sources=[...this.responses.values()].flatMap(r=>[...r.sources]);const state=this.muted?'muted':this.context.state!=='running'?this.context.state:sources.some(s=>s.start<=this.context.currentTime)?'playing':sources.length?'queued':'idle';if(state!==this.lastState){this.lastState=state;this.metric('state',null,{reason:state});}}
  finish(id){const r=this.get(id||'legacy');if(r.cancelled)return;r.done=true;this.flush(r);const last=[...r.sources].at(-1);if(last?.gain){const at=Math.max(this.context.currentTime,last.start,last.end-.005);last.gain.gain.setValueAtTime(1,at);last.gain.gain.linearRampToValueAtTime(0,last.end);}this.metric(r.sources.size?'generation_done':'complete',r);this.state();}
  recalculate(){this.next=Math.max(this.context.currentTime,...[...this.responses.values()].flatMap(r=>[...r.sources].map(s=>s.end)));}
  cancel(id,reason='cancelled'){const targets=id?[this.get(id)]:[...this.responses.values()];for(const r of targets){r.cancelled=true;r.pending=[];r.pendingMs=0;for(const e of r.sources){e.source.onended=null;try{if(e.gain){e.gain.gain.cancelScheduledValues(this.context.currentTime);e.gain.gain.setTargetAtTime(0,this.context.currentTime,.002);e.source.stop(this.context.currentTime+.01);}else e.source.stop();}catch{}}r.sources.clear();this.metric('discard',r,{reason});}this.recalculate();this.state();}
  mute(value){this.muted=value;if(value)this.cancel(null,'muted');this.state();}
  dispose(){this.cancel(null,'connection_closed');clearInterval(this.timer);this.timer=null;this.context.onstatechange=null;}
}
