// Conservative, same-message guard for an explicit standalone prohibition.
// This is not a general intent classifier and never grants permission.
export function explicitlyForbidsNewTask(value){
 const text=String(value||'').replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,' ').replace(/"[^"\n]*"|“[^”]*”|'[^'\n]*'|‘[^’]*’|`[^`\n]*`/g,' ');
 const boundary='(?:^|[，,。；;！？!?])[ \\t]*',target='(?:创建|新建)[ \\t]*(?:新的?|后台|一个|任何|额外)?(?:后台)?任务(?:了)?(?=[ \\t]*(?:$|[，,。；;！？!?]))';
 const deny=new RegExp(boundary+'(?:请)?(?:不要|别|禁止|不许|不允许|不用|不)[ \\t]*(?:再)?'+target,'g');
 const allow=new RegExp(boundary+'(?:(?:不对|改主意了)[ \\t]*[，,]?[ \\t]*)?(?:(?:现在|可以|允许|请|直接)[ \\t]*){1,3}'+target,'g');
 const denied=[...text.matchAll(deny)].at(-1),permitted=[...text.matchAll(allow)].at(-1);
 return Boolean(denied&&(!permitted||denied.index>permitted.index));
}
