export function mountDraftUI({api,voice,toast,beforeSubmit=()=>{}}){
  const toggle=document.createElement('button');toggle.id='draft-toggle';toggle.type='button';toggle.className='quiet small';toggle.textContent='口述整理';toggle.setAttribute('aria-pressed','false');document.querySelector('.speech-controls').append(toggle);
  const editor=document.createElement('section');editor.id='draft-editor';editor.hidden=true;
  editor.innerHTML='<div class="draft-heading"><h3>口述整理</h3><small>自动保存，确认后再使用</small></div><label for="draft-text">原文</label><textarea id="draft-text" rows="4" maxlength="10000" placeholder="说出想表达的内容，或直接输入…" aria-label="口述原文"></textarea><div class="draft-actions"><button id="draft-polish" type="button" class="primary">整理成稿</button></div><div id="draft-output-panel" hidden><label for="draft-output">成稿 · 可直接修改</label><textarea id="draft-output" rows="4" maxlength="10000" aria-label="整理后的成稿"></textarea><div class="draft-actions"><button id="draft-copy" type="button">复制成稿</button><button id="draft-use" type="button" class="primary">放入聊天</button></div></div><small id="draft-status" role="status"></small>';
  document.getElementById('conversation-scroll').append(editor);
  const $=id=>document.getElementById(id);let view=null,rawDirty=false,outputDirty=false,editingRevision=null,saveJob=null,timer,epoch=0,activeMode='task',polishing=false;
  const status=text=>{$('draft-status').textContent=text;};
  function renderMode(){toggle.textContent=activeMode==='draft'?'返回聊天':'口述整理';toggle.setAttribute('aria-pressed',String(activeMode==='draft'));editor.hidden=activeMode!=='draft';document.body.classList.toggle('draft-active',activeMode==='draft');$('send-btn').disabled=activeMode==='draft';$('prompt').disabled=activeMode==='draft';}
  function renderOutput(){const valid=!rawDirty&&view?.polished?.source===view?.text;const ready=valid&&Boolean($('draft-output').value.trim());$('draft-output-panel').hidden=!valid;$('draft-copy').disabled=!ready;$('draft-use').disabled=!ready;$('draft-polish').disabled=polishing;$('draft-polish').textContent=polishing?'正在整理…':'整理成稿';}
  function show(value,{force=false}={}){
    if(view?.id===value.id&&value.revision<view.revision)return;
    view=value;
    if(force||!rawDirty&&!outputDirty){rawDirty=false;outputDirty=false;editingRevision=value.revision;$('draft-text').value=value.text;$('draft-output').value=value.polished?.text||'';status(value.polished?'成稿已保存，请核对后使用':'原文已自动保存');}
    else status('语音内容已有更新，本地编辑已保留；请核对后再整理。');
    renderOutput();
  }
  async function save(){
    clearTimeout(timer);if(saveJob){await saveJob;if(rawDirty||outputDirty)return save();return;}
    if(!rawDirty&&!outputDirty)return;if(!view)throw Error('原文尚未加载');
    const current=epoch;
    const run=async()=>{while(current===epoch&&(rawDirty||outputDirty)){
      const raw=rawDirty,text=raw?$('draft-text').value:$('draft-output').value;
      const result=await api('/api/draft',{revision:editingRevision,action:raw?'set':'set_output',text});
      if(current!==epoch)return;
      view=result;editingRevision=result.revision;
      if(raw){rawDirty=$('draft-text').value!==text;outputDirty=false;}else outputDirty=$('draft-output').value!==text;
      if(!rawDirty&&!outputDirty)show(result,{force:true});else renderOutput();
    }};
    saveJob=run();try{await saveJob;}finally{saveJob=null;}
  }
  const safely=fn=>async()=>{try{await fn();}catch(e){toast(e.message);status(e.message);}};
  function scheduleSave(){status('正在自动保存…');clearTimeout(timer);timer=setTimeout(safely(save),450);}
  $('draft-text').oninput=()=>{if(!rawDirty&&!outputDirty)editingRevision=view?.revision;rawDirty=true;outputDirty=false;renderOutput();scheduleSave();};
  $('draft-output').oninput=()=>{if(!rawDirty&&!outputDirty)editingRevision=view?.revision;outputDirty=true;renderOutput();scheduleSave();};
  toggle.onclick=safely(async()=>{voice.stop();await save();activeMode=activeMode==='task'?'draft':'task';voice.setInputMode(activeMode);renderMode();if(activeMode==='draft'){$('conversation-scroll').scrollTop=0;$('draft-text').focus({preventScroll:true});}});
  $('draft-polish').onclick=safely(async()=>{
    if(polishing)return;beforeSubmit();await save();const current=epoch;polishing=true;renderOutput();status('正在整理文字…');
    try{const result=await api('/api/draft',{revision:view.revision,action:'polish'});if(current===epoch)show(result);}finally{if(current===epoch){polishing=false;renderOutput();}}
  });
  async function output(){await save();if(!view?.polished||view.polished.source!==view.text||!view.polished.text.trim())throw Error('请先整理当前原文');return view.polished.text;}
  $('draft-copy').onclick=safely(async()=>{const text=await output();await navigator.clipboard.writeText(text);status('成稿已复制');});
  $('draft-use').onclick=safely(async()=>{beforeSubmit();const text=await output();if($('prompt').value.trim())throw Error('聊天输入框已有文字，请先处理，成稿已保留');voice.stop();activeMode='task';voice.setInputMode(activeMode);renderMode();$('prompt').value=text;$('prompt').focus();toast('成稿已放入聊天，核对后点击发送');});
  return {mode:()=>activeMode,prepare:save,receive:show,error:status,async taskMode(){await save();activeMode='task';voice.setInputMode('task');renderMode();},async load(){clearTimeout(timer);const current=++epoch;voice.setInputMode('task');activeMode='task';renderMode();rawDirty=false;outputDirty=false;polishing=false;view=null;const value=await api('/api/draft');if(current===epoch)show(value,{force:true});}};
}
