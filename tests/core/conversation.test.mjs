import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {Conversation} from '../../src/conversation.mjs';
test('conversation persists mixed modalities, corrections, task links and send receipts across reload',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-chat-'));try{
  let chat=new Conversation(path.join(dir,'conversation.json'));
  chat.upsert({id:'voice-1',role:'user',text:'旧名称',source:'voice'});chat.link('voice-1','task-1');
  chat.upsert({id:'text-2',role:'user',text:'新名称',source:'typed',correction_of:'voice-1'});chat.accept('text-2','新名称');
  chat=new Conversation(chat.file);assert.equal(chat.view().length,2);assert.equal(chat.view()[0].supersededBy,'text-2');assert.equal(chat.view()[0].taskId,'task-1');assert.equal(chat.receipt('text-2').text,'新名称');
  chat.upsert({id:'voice-1',role:'user',text:'旧名称的修订'});assert.equal(chat.view().length,2);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('model replay is bounded independently of visible conversation history',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'talk-chat-'));try{
  const chat=new Conversation(path.join(dir,'conversation.json'));for(let i=0;i<40;i++)chat.upsert({id:String(i),role:i%2?'assistant':'user',text:'message '+i});
  assert.equal(chat.view().length,40);assert.equal(chat.replay().length,24);assert.equal(chat.replay()[0].text,'message 16');
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
