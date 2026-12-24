const fs=require('node:fs'),path=require('node:path');
const cache=new Map();
const englishLexicons=new Map();

function encodeEnglish(phrase,resourceDir){
 let words=englishLexicons.get(resourceDir);
 if(!words){
   const file=path.join(resourceDir,'en.phone');
   if(!fs.existsSync(file))throw Error('英文唤醒词表缺失，请重新安装。');
   words=new Map();
   for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
     const at=line.indexOf(' ');
     if(at>0)words.set(line.slice(0,at),line.slice(at+1).trim());
   }
   words.set('WILCO','W IH1 L K OW0');
   englishLexicons.set(resourceDir,words);
 }
 return phrase.split(' ').map(word=>{
   const phones=words.get(word.toUpperCase());
   if(!phones)throw Error('英文唤醒词表未收录：'+word);
   return phones;
 }).join(' ');
}
function encodeKeyword(text,resourceDir){
 if(typeof text==='string'&&text.length<=40&&/^[a-z]+(?: [a-z]+){1,4}$/i.test(text))return encodeEnglish(text,resourceDir);
 if(typeof text!=='string'||!/^[\u3400-\u9fff]{4,12}$/u.test(text))throw Error('唤醒词请使用4–12个汉字');
 let table=cache.get(resourceDir);
 if(!table){try{table=JSON.parse(fs.readFileSync(path.join(resourceDir,'pronunciations.json'),'utf8'));if(!table.chars||!table.phrases)throw Error('invalid lexicon');cache.set(resourceDir,table);}catch{throw Error('本地唤醒词表缺失或损坏，请重新解压完整应用；可继续手动开始');}}
 const tokens=[];
 for(let i=0;i<text.length;){
  let found=false;
  for(let n=Math.min(8,text.length-i);n>=2;n--){const phrase=text.slice(i,i+n);if(table.phrases[phrase]){tokens.push(table.phrases[phrase]);i+=n;found=true;break;}}
  if(found)continue;
  const value=table.chars[text[i]];if(!value)throw Error('本地唤醒暂不支持“'+text[i]+'”的读音，请换一个词；可继续手动开始');
  tokens.push(value);i++;
 }
 return tokens.join(' ');
}
function onnxArguments(config,resourceDir){
 for(const name of ['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt','onnxruntime.dll','sherpa-onnx-c-api.dll'])if(!fs.existsSync(path.join(resourceDir,name)))throw Error('本地唤醒模型资源缺失，请重新解压完整应用；可继续手动开始');
 // Sherpa separates tokens with spaces, including the keyword alias.
 const alias=text=>text.replaceAll(' ','_');
 const defs=[config.wake,config.revise].map(text=>encodeKeyword(text,resourceDir)+' @'+alias(text)).join('\n')+'\n';
 return ['--model',resourceDir,'--wake',alias(config.wake),'--revise',alias(config.revise),'--keywords',defs];
}
module.exports={encodeKeyword,onnxArguments};
