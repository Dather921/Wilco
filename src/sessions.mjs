import {publicPi} from './pi-config.mjs';
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {Conversation} from './conversation.mjs';
export class Sessions {
  constructor(directory){this.directory=directory;this.file=path.join(directory,'sessions.json');this.cache=new Map();this.activeId='main';this.generation=1;this.switching=false;fs.mkdirSync(directory,{recursive:true});
    if(fs.existsSync(this.file))this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));
    else{const legacy=path.join(directory,'conversation.json');const target=path.join(directory,'chats','main','conversation.json');fs.mkdirSync(path.dirname(target),{recursive:true});if(fs.existsSync(legacy)){fs.copyFileSync(legacy,legacy+'.before-sessions-'+Date.now()+'.bak');fs.copyFileSync(legacy,target);}this.state={format:1,chats:[{id:'main',title:'主聊天',createdAt:Date.now(),archived:false,overrides:{},revision:1}]};this.save();}
  }
  save(){fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state,null,2),{mode:0o600});fs.renameSync(this.file+'.tmp',this.file);}
  get(id){const chat=this.state.chats.find(c=>c.id===id);if(!chat)throw new Error('聊天不存在');return chat;}
  list(){return this.state.chats.map(c=>({...c,overrides:publicPi(c.overrides)}));}
  current(){return {activeId:this.activeId,generation:this.generation,switching:this.switching,chats:this.list()};}
  create(title='新聊天'){const chat={id:randomUUID(),title:String(title).trim().slice(0,80)||'新聊天',createdAt:Date.now(),archived:false,overrides:{},revision:1};this.state.chats.push(chat);this.save();return chat;}
  update(id,patch){const chat=this.get(id);if(patch.archived&&id==='main')throw new Error('主聊天不能归档');if(typeof patch.title==='string')chat.title=patch.title.trim().slice(0,80)||chat.title;if(typeof patch.archived==='boolean')chat.archived=patch.archived;if(patch.overrides!==undefined)chat.overrides=patch.overrides;chat.revision++;this.save();return chat;}
  conversation(id){this.get(id);if(!this.cache.has(id))this.cache.set(id,new Conversation(path.join(this.directory,'chats',id,'conversation.json')));return this.cache.get(id);}
  assertLive(id,generation){this.get(id);if(this.switching||this.activeId!==id||this.generation!==generation)throw new Error('聊天已切换或正在清理，旧请求未执行');}
  async switchTo(id,stop){const target=this.get(id);if(target.archived)throw new Error('请先恢复已归档聊天');if(this.switching)throw new Error('正在清理上一聊天，请稍候');if(id===this.activeId)return this.current();this.switching=true;const previous=this.activeId;
    try{await stop(previous);this.activeId=id;this.generation++;}finally{this.switching=false;}return this.current();
  }
}
