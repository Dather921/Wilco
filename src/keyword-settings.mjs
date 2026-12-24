export const keywordDefaults={keywordEnabled:false,wakePhrase:'你好助手',stopPhrase:'结束对话',revisionPhrase:'修改任务'};
export function applyKeywordSettings(value,patch){
 const next={...keywordDefaults,...value};
 if(typeof patch.keywordEnabled==='boolean')next.keywordEnabled=patch.keywordEnabled;
 for(const key of ['wakePhrase','stopPhrase','revisionPhrase']){
   if(!(key in patch)&&!(key==='stopPhrase' && patch.speechLanguage!==undefined))continue;
   const phrase=String(key in patch?patch[key]:next[key]).trim();
   if(key==='wakePhrase'&&/^[a-z]/i.test(phrase)){
     if(!/^[a-z]+(?: [a-z]+){1,4}$/i.test(phrase)||phrase.length>40)throw Error('英文唤醒词请使用 2–5 个单词。');
   }else if(key==='stopPhrase'&&(patch.speechLanguage??next.speechLanguage)==='en'){
     if(!/^[a-z]+(?: [a-z]+){1,4}$/i.test(phrase)||phrase.length>40)throw Error('结束词请使用 2–5 个英文单词。');
   }else if(!/^[\u3400-\u9fff]{4,12}$/.test(phrase)){
     if(key==='stopPhrase')throw Error('请用 4–12 个汉字设置结束词。');
     throw Error('唤醒、修改和终止词请使用4–12个汉字');
   }
   next[key]=phrase;
 }
 const phrases=[next.wakePhrase,next.stopPhrase,next.revisionPhrase].map(phrase=>phrase.toLowerCase());
 for(let i=0;i<phrases.length;i++)for(let j=i+1;j<phrases.length;j++)if(phrases[i].includes(phrases[j])||phrases[j].includes(phrases[i]))throw new Error('唤醒、修改和终止词不能相同或互相包含');return next;
}
