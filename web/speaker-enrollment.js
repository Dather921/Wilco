import {attachPCM} from './pcm-capture.js';

export function installSpeakerEnrollment(section) {
  const host = window.desktopHost;
  const dialog = document.getElementById('settings-dialog');
  const device = document.getElementById('microphone-device');
  const controls = document.createElement('div');
  controls.className = 'preference-actions';
  controls.innerHTML = '<button type="button" id="enroll-voice">录制 6 秒并开启</button><button type="button" hidden>关闭并清除</button><span role="status"></span>';
  const [enroll, clear, status] = controls.children;
  section.append(controls);
  let recording;
  function render(state) {
    clear.hidden = !state.enabled;
    enroll.textContent = state.enabled ? '重新录制' : '录制 6 秒并开启';
    status.textContent = state.error || (state.ready ? '本次运行已开启' : state.enabled ? '需要重新登记' : '已关闭');
  }
  async function refresh() {
    const state = await host.localSpeaker('status').catch(()=>({error:'请重启桌面版后再试。'}));
    if (!recording) render(state);
  }
  dialog.addEventListener('leave-audio', () => recording?.abort());
  dialog.addEventListener('close', () => recording?.abort());
  device.addEventListener('change', () => recording?.abort());
  document.addEventListener('talk-settings-open', refresh);
  void refresh();
  clear.onclick = async () => render(await host.localSpeaker('clear'));
  enroll.onclick = async () => {
    if (recording) return recording.abort();
    const controller = new AbortController();
    recording = controller;
    const {signal} = controller;
    let stream, context, input, timeout;
    const samples = new Int16Array(96000);
    let offset = 0;
    try {
      enroll.textContent = '取消';
      clear.disabled = true;
      status.textContent = '正在打开麦克风…';
      const deviceId = device.value;
      stream = await navigator.mediaDevices.getUserMedia({audio:{
        ...(deviceId && deviceId !== 'default' ? {deviceId:{exact:deviceId}} : {}),
        echoCancellation:true, noiseSuppression:true
      }});
      signal.throwIfAborted();
      context = new AudioContext();
      await context.resume();
      const complete = Promise.withResolvers();
      input = await attachPCM({context, stream, current:()=>!signal.aborted,
        onError:complete.reject,
        onFrame:pcm=>{
          const frame = pcm.subarray(0, samples.length-offset);
          samples.set(frame,offset);
          offset += frame.length;
          status.textContent = '请正常读出“今天的天气很好，我准备出门散步，顺便买些水果。”  '+Math.ceil((samples.length-offset)/16000)+' 秒';
          if (offset === samples.length) complete.resolve();
        }});
      signal.throwIfAborted();
      signal.addEventListener('abort',()=>complete.reject(signal.reason),{once:true});
      timeout = setTimeout(()=>complete.reject(Error('录音超时，请检查麦克风。')),10000);
      await complete.promise;
      input.disconnect();
      input = null;
      stream.getTracks().forEach(t=>t.stop());
      status.textContent = '正在本机登记…';
      enroll.disabled = true;
      render(await host.localSpeaker('enroll',new Uint8Array(samples.buffer)));
    } catch (error) {
      render(await host.localSpeaker('status'));
      if (!signal.aborted) status.textContent = error.name==='NotAllowedError' ? '请允许麦克风访问。' : error.message;
    } finally {
      clearTimeout(timeout);
      samples.fill(0);
      input?.disconnect();
      stream?.getTracks().forEach(t=>t.stop());
      await context?.close().catch(()=>{});
      recording = null;
      clear.disabled = enroll.disabled = false;
    }
  };
  void refresh();
}
