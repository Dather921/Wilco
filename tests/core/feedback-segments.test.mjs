import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {Conversation} from '../../src/conversation.mjs';
const parts=JSON.parse(fs.readFileSync(new URL('../fixtures/feedback-segments.json',import.meta.url),'utf8'));
test('A01 four assistant segments persist without overwriting, duplicate or arrival-order errors',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-segments-'));try{const file=path.join(dir,'conversation.json');let c=new Conversation(file);
 for(const i of [2,0,1,1,3])c.upsert(parts[i]);c=new Conversation(file);
 assert.equal(c.view()[0].text,parts.map(p=>p.text).join(''));
 c.upsert({id:'user-1',role:'user',operation:'revision',text:'文件甲'});c.upsert({id:'user-1',role:'user',operation:'revision',text:'文件甲.txt'});assert.equal(c.view().at(-1).text,'文件甲.txt');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
