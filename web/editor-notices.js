export function editorNotice(message, code, capturing = false) {
  const raw=String(message||'');
  if(!raw)return '';
  if(code==='faithful_append')return '';
  if(code==='tts_unavailable')return '暂时无法播放声音，回答已显示在上方。';
  if(code==='speech_unavailable')return '语音服务暂时不可用，录音已暂停。请稍后重新唤醒。';
  if(/SSH|ECONN|WebSocket|转写服务断开|转写连接超时|语音连接|网络发送积压|转写.*未就绪|speech.*connect/iu.test(raw))
    return '语音服务暂时连不上，录音已暂停。请稍后说“你好助手”重新开始。';
  if(/NotAllowedError|Permission denied|权限|拒绝.*麦克风/iu.test(raw))
    return '无法使用麦克风，请在系统设置中允许 Wilco 访问麦克风。';
  if(/麦克风.*断开|NotFoundError|设备.*不可用/iu.test(raw))
    return '麦克风不可用，录音已暂停。请检查设备后重新唤醒。';
  if(code==='edit_failed'||/空操作|缺少明确交办|补丁|整理器|模型|Gateway|HTTP\s*\d{3}|Error invoking|TypeError|SyntaxError|JSON/iu.test(raw)){
    const text=/刚才的修改/.test(raw)?raw:'这句话暂时没整理好，原话已保留。';
    return text+(capturing?' 你可以继续说。':'');
  }
  if(code==='dispatch_failed')return '任务暂时没有交出去，请稍后再说“确认执行”。';
  if(/段落或选区|识别修订|该段已更新/.test(raw))return '这段文字刚被改过，本次修改没有覆盖它。请再说一遍修改要求。';
  if(/输入轮次|聊天已切换/.test(raw))return '已经进入新的录入，上一轮内容已保存。';
  if(/文稿连接.*结束|文稿连接.*断开/.test(raw))return '录音已停止，请重新唤醒后开始。';
  return raw;
}
