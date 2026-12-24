import test from 'node:test';
import assert from 'node:assert/strict';
import {editorNotice} from '../../web/editor-notices.js';

test('recording notices explain impact and recovery without exposing IPC or backend errors',()=>{
  const ssh=editorNotice("Error invoking remote method 'editor-ensure': Error: SSH连接失败，请检查主机和网络");
  assert.ok(ssh.includes('录音已暂停'));assert.ok(ssh.includes('重新开始'));assert.ok(!ssh.includes('SSH'));
  for(const original of ['整理器把有效输入判为空操作，原文已保留，请重试','缺少明确交办，未将普通口述当任务','Gateway HTTP 502']){
    const text=editorNotice(original,'edit_failed',true);
    assert.ok(text.includes('原话已保留'));assert.ok(text.includes('继续说'));assert.ok(!/空操作|交办|Gateway|502/.test(text));
  }
  assert.equal(editorNotice('已保留新增口述；整理器提出的前文改动未应用','faithful_append',true),'');
});
