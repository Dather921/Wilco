// The transferred port goes directly to the independent watchdog, bypassing
// Electron's main process after setup. No manuscript or audio is collected.
let active;
window.addEventListener('message',event=>{
 if(event.source!==window||event.data?.type!=='talk-ui-health-port'||!event.ports[0])return;
 active?.();const port=event.ports[0];let stopped=false,lastFrame=performance.now(),frames=0,frameMaxMs=0,longCount=0,longMaxMs=0,longTotalMs=0,frame,observer;
 const animate=now=>{if(stopped)return;const gap=now-lastFrame;if(!document.hidden)frameMaxMs=Math.max(frameMaxMs,gap);lastFrame=now;frames++;frame=requestAnimationFrame(animate);};frame=requestAnimationFrame(animate);
 if(globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')){observer=new PerformanceObserver(list=>{for(const e of list.getEntries()){longCount++;longMaxMs=Math.max(longMaxMs,e.duration);longTotalMs+=e.duration;}});observer.observe({type:'longtask'});}
 const beat=()=>{if(stopped)return;const dragRegions=[...document.querySelectorAll('.drag-handle')].slice(0,4).map(el=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};});try{port.postMessage({longCount,longMaxMs,longTotalMs,frames,frameMaxMs,frameAgeMs:performance.now()-lastFrame,pageVisible:!document.hidden,dragRegions});}catch{}longCount=longMaxMs=longTotalMs=frames=frameMaxMs=0;};
 port.start();beat();const timer=setInterval(beat,1000);
 active=()=>{stopped=true;clearInterval(timer);cancelAnimationFrame(frame);observer?.disconnect();port.close();};
});
window.addEventListener('pagehide',()=>active?.());
