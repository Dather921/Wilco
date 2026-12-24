const digits={'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};
export function normalizeSpokenRequest(text){
  return text.trim().replace(/^(?:i|ai)[，,\s]*(?=我(?:现在)?的?)/iu,'').replace(/^(?:(?:哎|诶|欸|唉|啊|嗯|呃|额|那个|你好助手|助手|OK|ok|好的)[，,、\s]*){1,6}/u,'');
}
export function quotedOrNarrated(text){
  return /^(?:逐字输入|写下|写上|记下|原话|引用|他说|她说|我不知道|我不清楚|“|「|『|")/u.test(normalizeSpokenRequest(text));
}
export function machineRequest(text){
  const request=normalizeSpokenRequest(text);
  if(quotedOrNarrated(text))return false;
  const machine=/电脑|计算机|本机|机器|内存|硬盘|磁盘|CPU|GPU|显卡|网络|系统/iu.test(request);
  return machine&&(/^(?:我想(?:让你|请你)|我希望你|能不能|能否|可以|请|麻烦|你|帮我|我看)[\s\S]*(?:看一下|看看|查|了解|查看|内存多少|硬盘多大)/u.test(request)||
    /^(?:我)?看(?:看|一下)?.*(?:多少|多大|情况|状态|容量)/u.test(request));
}
export function chineseNumber(text){
  if(/^\d+$/u.test(text))return Number(text);
  if(text in digits)return digits[text];
  const m=/^([一二三四五])?十([一二三四五六七八九])?$/u.exec(text);
  return m?(m[1]?digits[m[1]]:1)*10+(m[2]?digits[m[2]]:0):NaN;
}
export function timeValue(text){
  const m=/^(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|[点时](半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}分?)?)$/u.exec(text);
  if(!m)return null;const h=chineseNumber(m[1]),min=m[2]?Number(m[2]):m[3]==='半'?30:m[3]==='一刻'?15:m[3]==='三刻'?45:m[3]?chineseNumber(m[3].replace(/分$/u,'')):0;
  return h<=24&&min<60&&Number.isFinite(min)?h*60+min:null;
}
const glyphs={'王字旁的伟':'玮','王字旁的玮':'玮','王字旁那个玮':'玮','木子李':'李','弓长张':'张','立早章':'章','耳东陈':'陈','双木林':'林','三点水的涛':'涛','草字头的萱':'萱'};
export function resolveGlyphReferences(text){
  return text.replace(/等待的[待代戴带该](?:那个[待代戴带该])?/gu,'待');
}
export function editInstruction(text) {
  text=normalizeSpokenRequest(text);
  if (/^(?:逐字输入|写下|写上|记下|原话|引用|输入原文)[：:，,\s]*/u.test(text.trim())) return false;
  // Quoted commands are manuscript content. Quoted replacement targets leave
  // spaces so imperative words around them remain detectable.
  const unquoted=text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"/gu,match=>' '.repeat(match.length));
  const leading=/^(?:请|麻烦)?(?:你|帮我|给我)?(?:(?:把|将).+(?:改成|改为|换成|替换|删|移|去掉)|(?:不是|不对|刚才|前面|上一句|上一段).*(?:是|改|删)|(?:缩短|重写|润色|修改|调整|删除|删掉|删去|去掉|撤销)|.+(?:的字|这个字|那个字).*(?:不是|改)|.+不是.+是)/u;
  const addressed=/(?:你(?:帮我)?|请你?|麻烦你?|帮我|给我)(?:把|将).+(?:改成|改为|换成|替换|删|移|去掉)/u;
  const nextClause=/[，,。；;！？!?]\s*(?:把|将).+(?:改成|改为|换成|替换|删|移|去掉)/u;
  return leading.test(unquoted)||addressed.test(unquoted)||nextClause.test(unquoted);
}
export const incompleteThought=text=>/^(?:如果|假如|要是|因为|由于|关于|至于|首先|第一)[^。！？]*?(?:的话|因为|所以|是|有|包括|分别|如下|和|以及|还有|：|:)\s*$/u.test(text)||/(?:然后|以及|还有|包括|分别是|原因是|我想说的是|接下来是)[，,：:\s]*$/u.test(text);
export const awaitingReply=text=>/^(?:还没说完|没说完|还没完|等一下|稍等|我想一想|继续等)[。！!\s]*$/u.test(text);
export const thoughtComplete=text=>/^(?:说完了|我说完了|这句说完了|就这些)[。！!\s]*$/u.test(text);
export function machineQuestion(text){
  if(machineRequest(text))return true;
  const request=normalizeSpokenRequest(text).replace(/^(?:请问|我想问一下|我想知道|(?:能不能|能否|可以)?(?:请|麻烦)?(?:你)?(?:帮我)?(?:查一下|看看)|告诉我)[，,\s]*/u,'');
  return /^(?:(?:我(?:现在)?(?:的)?(?:这台)?|这台|这个|当前|现在)(?:的)?)?(?:电脑|计算机|机器|CPU|GPU|显卡|处理器|内存|硬盘|磁盘|系统|网络).*(?:怎么样|如何|多少|多大|容量|剩余|几度|多高|什么|有没有|是否|能不能)[^。！？]*[。！？?\s]*$/iu.test(request);
}
export function explicitQuestion(text){
  const request=normalizeSpokenRequest(text);
  if(/^.{0,12}(?:写下|写上|记下|原话|引用|引号)/u.test(request)||/^(?:他说|她说|我不知道|我不清楚|“|「|『|")/u.test(request))return false;
  return machineQuestion(request)||/^(?:助手[，,\s]|请问|问你|我问一下|告诉我|你觉得|你能|你知道|现在几点|今天星期几|怎么|如何|为什么)/u.test(request)||/你能听见|听得到|可以听见/u.test(request)||/(?:吗|呢|是吧|可以吧|多少|多大|多久|哪里|哪儿|怎么样|如何|谁|？|\?)[。！？!?\s]*$/u.test(request);
}
const strip=text=>text.trim().replace(/^[“「"]|[”」"]$/gu,'').replace(/[。！!\s]+$/u,'');

function replaceUnique(blocks,old,replacement){
  const candidates=[];
  for(const b of blocks){
    if(!b.editable)continue;
    for(let at=b.text.indexOf(old);at>=0;at=b.text.indexOf(old,at+old.length))candidates.push({b,at,length:old.length});
  }
  if(!candidates.length&&timeValue(old)!==null){
    for(const b of blocks){if(!b.editable)continue;
      for(const match of b.text.matchAll(/(?:\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?:[:：]\d{2}|[点时](?:半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}分?)?)/gu))
        if(timeValue(match[0])===timeValue(old))candidates.push({b,at:match.index,length:match[0].length});
    }
  }
  if(candidates.length>1)return {kind:'question',question:`“${old}”有${candidates.length}处，要改哪一段？`};
  if(!candidates.length)return null;
  const {b,at,length}=candidates[0];
  return {kind:'edit',patches:[{id:b.id,version:b.version,text:b.text.slice(0,at)+replacement+b.text.slice(at+length)}]};
}

export function naturalCorrection(input){
  if(input.question)return null;
  const text=strip(normalizeSpokenRequest(input.utterance)),blocks=input.blocks;
  const genericTime=/^(?:请)?(?:把|将)(?:会议)?时间(?:改成|改为|调到)([零〇一二两三四五六七八九十\d:：点时半分刻]+)$/u.exec(text);
  if(genericTime&&timeValue(genericTime[1])!==null){
    const times=blocks.filter(block=>block.editable).flatMap(block=>[...block.text.matchAll(/(?:[零〇一二两三四五六七八九十\d]{1,3})(?:[:：]\d{2}|[点时](?:半|一刻|三刻|[零〇一二两三四五六七八九十\d]{1,3}分?)?)/gu)].map(match=>({block,time:match[0]})));
    if(times.length>1)return {kind:'question',question:'前文有多处会议时间，你要改哪一场或哪一段？'};
  }
  let m=/^(?:请)?(?:把|将)(.{1,50}?)(?:改成|改为|换成|替换成|替换为)(.{1,50}?)(?:[，,]\s*(?:其他(?:内容)?不变|其余不变))?$/u.exec(text);
  if(m&&!/^第[一二三四五六七八九十\d]+段/u.test(m[1])){
    if(/^(?:预算|时间|日期|姓名|地点|金额|数量|标题|负责人)$/u.test(strip(m[1]))||/[，,；;]|接着|然后|继续记录|另外|再把|并且|同时/u.test(m[2]))return null;
    return replaceUnique(blocks,strip(m[1]),glyphs[strip(m[2])]||strip(m[2]));
  }
  m=/^(?:不对[，,]\s*)?(?:刚才|前面|上一句)?[，,\s]*(?:不是)(.{1,35}?)[，,]\s*(?:应该)?是(.{1,35})$/u.exec(text);
  if(m){
    const old=strip(m[1]),replacement=strip(m[2]);
    const oldGlyph=/(?:的)?(.)$/u.exec(old)?.[1],newGlyph=glyphs[replacement]||/(?:的)?(.)$/u.exec(replacement)?.[1];
    if(old.includes('的')&&replacement.includes('的')){
      if(oldGlyph===newGlyph)return {kind:'question',question:'这两个参照还是同一个字，请说部首、词语参照或选定正确字。'};
      return replaceUnique(blocks,oldGlyph,newGlyph);
    }
    return replaceUnique(blocks,old,glyphs[replacement]||replacement);
  }
  m=/^(.{1,12})的(.)[，,\s]*(?:不是.+?[，,]\s*)?(?:是|改成)(.{1,25})$/u.exec(text);
  if(m&&text.includes('不是')&&!glyphs[m[3]]&&m[3].includes('的')&&m[3].at(-1)===m[2])
    return {kind:'question',question:'两个参照仍指向同一个字，请说部首、明确词语或选定正确字。'};
  if(m&&glyphs[m[3]])return replaceUnique(blocks,m[1],m[1].replace(new RegExp(m[2]+'$','u'),glyphs[m[3]]));
  return null;
}

export function naturalDeletion(input) {
  if(input.question)return null;
  const text=strip(input.utterance);
  const match=/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:把|将)(?:这|那)?([一二两三四五六七八九十\d]+)(?:个|处|段|句)(.{1,80}?)(?:都|全部)?(?:给我)?(?:删掉|删除|删去|去掉)$/u.exec(text);
  if(!match)return null;
  const count=chineseNumber(match[1]),target=strip(match[2]);
  if(!target||!Number.isInteger(count)||count<1)return null;
  const blocks=input.blocks.filter(block=>block.editable&&block.text.includes(target));
  const actual=blocks.reduce((total,block)=>total+block.text.split(target).length-1,0);
  if(actual!==count)return {kind:'question',question:`我找到${actual}处“${target}”，你要删除哪${count}处？请说段落或完整原句。`};
  return {kind:'edit',patches:blocks.map(block=>({id:block.id,version:block.version,text:block.text.split(target).join('')}))};
}
