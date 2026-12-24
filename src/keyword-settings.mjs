export const keywordDefaults={keywordEnabled:false,wakePhrase:'你好助手',stopPhrase:'结束对话',revisionPhrase:'修改任务'};
export function applyKeywordSettings(value,patch){
 const next={...keywordDefaults,...value};
 if(typeof patch.keywordEnabled==='boolean')next.keywordEnabled=patch.keywordEnabled;
 for(const key of ['wakePhrase','stopPhrase','revisionPhrase'])if(key in patch){const phrase=String(patch[key]).trim();if(!/^[\u3400-\u9fff]{4,12}$/.test(phrase))throw new Error('唤醒、修改和终止词请使用4–12个汉字');next[key]=phrase;}
 const phrases=[next.wakePhrase,next.stopPhrase,next.revisionPhrase];
 for(let i=0;i<phrases.length;i++)for(let j=i+1;j<phrases.length;j++)if(phrases[i].includes(phrases[j])||phrases[j].includes(phrases[i]))throw new Error('唤醒、修改和终止词不能相同或互相包含');return next;
}
