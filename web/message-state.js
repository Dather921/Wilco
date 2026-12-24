// Shared by persistence and UI. Revision/snapshot replaces; append is identity based.
export function mergeMessage(previous, event) {
  const next={...previous,...event,time:previous?.time??event.time??Date.now()};
  if(event.operation==='append'){
    if(!event.segmentId||!Number.isInteger(event.segmentIndex)||event.segmentIndex<0)throw new Error('Append requires segment identity and index');
    const segments=[...(previous?.segments||[])];const existing=segments.find(s=>s.id===event.segmentId);
    if(existing&&(existing.text!==event.text||existing.index!==event.segmentIndex))throw new Error('Conflicting segment identity');
    if(!existing)segments.push({id:event.segmentId,index:event.segmentIndex,text:event.text});
    segments.sort((a,b)=>a.index-b.index);
    next.segments=segments;next.text=segments.map(s=>s.text).join('');
    next.incomplete=segments.some((s,i)=>s.index!==i);
  }else if(event.operation==='snapshot'||event.operation==='revision'){
    delete next.segments;next.incomplete=Boolean(event.incomplete);
  }
  return next;
}

export class TranscriptAdapter {
  constructor(){this.items=new Map();}
  audio(event){
    const id=event.item_id||event.response_id;
    if(!id)throw new Error('Transcript missing item/response identity');
    let item=this.items.get(id);if(!item)this.items.set(id,item={events:new Map(),next:0});
    const key=event.event_id||`arrival-${item.next}`;
    const old=item.events.get(key);
    const index=old??(Number.isInteger(event.segment_index)?event.segment_index:item.next);item.next=Math.max(item.next,index+1);
    item.events.set(key,index);
    return {type:'transcript',id,role:'assistant',text:event.transcript||'',operation:'append',segmentId:key,segmentIndex:index,responseId:event.response_id,ordering:Number.isInteger(event.segment_index)?'source':'connection-arrival'};
  }
}
