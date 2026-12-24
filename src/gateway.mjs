import { redact } from './settings.mjs';
import {observeGatewayFetch} from './gateway-network.mjs';

export class Gateway {
  constructor(settings) { this.settings = settings; }
  async models() {
    const s = this.settings();
    if(!s.baseUrl||!/^https?:\/\//i.test(s.baseUrl))throw new Error('请在Pi设置填写完整网关地址，例如 http://host:port/v1');
    const r = await fetch(s.baseUrl.replace(/\/$/,'') + '/models', { redirect:'error', headers: { Authorization: `Bearer ${s.apiKey}` }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`网关模型列表 HTTP ${r.status}`);
    const data = await r.json();
    return (data.data || []).map(x => x.id);
  }
  async next(messages, tools, signal, onDelta = () => {}, options = {}) {
    const s = this.settings();
    if (!s.baseUrl || !s.model || !s.apiKey) throw new Error('请先在设置中填写网关、模型和密钥');
    const baseUrl = new URL(s.baseUrl);
    const officialDeepSeek = baseUrl.protocol==='https:' && baseUrl.hostname==='api.deepseek.com';
    const host=baseUrl.hostname;
    const thinking={};
    if(typeof s.enableThinking==='boolean'){
      if(officialDeepSeek||host==='open.bigmodel.cn'||host==='api.moonshot.cn'){
        thinking.thinking={type:s.enableThinking?'enabled':'disabled'};
      }else if(host==='dashscope.aliyuncs.com'){
        thinking.enable_thinking=s.enableThinking;
      }else if(process.env.TALK_PUBLIC_APP!=='1'){
        thinking.chat_template_kwargs={enable_thinking:s.enableThinking};
      }
    }
    const flexibleTools=['open.bigmodel.cn','api.moonshot.cn','dashscope.aliyuncs.com'].includes(host);
    const body = JSON.stringify({ model: s.model, messages, tools: tools.length ? tools : undefined,
        stream: true, stream_options:{include_usage:true}, ...(host==='api.moonshot.cn'?{}:{temperature:0.2}), max_tokens:s.maxTokens||4096,
        ...(s.jsonMode&&!tools.length?{response_format:{type:'json_object'}}:{}),
        ...(tools.length&&options.toolChoice?{tool_choice:flexibleTools?'auto':options.toolChoice}:{}),
        ...(tools.length&&!flexibleTools&&typeof options.parallelToolCalls==='boolean'?{parallel_tool_calls:options.parallelToolCalls}:{}),
        ...thinking });
    const started = performance.now();
    const network = options.onTiming ? {uploadBytes:Buffer.byteLength(body)} : null;
    const send = () => fetch(s.baseUrl.replace(/\/$/u,'') + '/chat/completions', {
      method: 'POST', redirect:'error', headers: { Authorization: `Bearer ${s.apiKey}`, 'Content-Type': 'application/json' },
      body, signal: AbortSignal.any([signal, AbortSignal.timeout(s.timeoutMs || 180000)])
    });
    let streamed,headersMs,firstBodyMs,firstDeltaMs,firstOutputMs,lastOutputMs,bodyBytes=0,completed=false;
    const recordChunk=chunk=>{
      firstBodyMs??=performance.now()-started;
      bodyBytes+=chunk.byteLength;
    };
    try {
      const response = await (network ? observeGatewayFetch({started,network},send) : send());
      headersMs = performance.now() - started;
      if(network){
        network.httpStatus=response.status;
        const serverTiming=response.headers.get('server-timing');
        if(serverTiming)network.serverTiming=[...serverTiming.matchAll(/(?:^|,)\s*([a-z][a-z0-9_~-]{0,31});\s*dur=(\d{1,9}(?:\.\d{1,3})?)(?=[;,\s]|$)/giu)]
          .slice(0,8).map(([,name,duration])=>({name,durationMs:Number(duration)}));
      }
      if (!response.ok) {
        const body = (await response.text()).slice(0, 1200);
        throw new Error(redact(`网关 HTTP ${response.status}: ${body}`, s));
      }
      streamed=Boolean(response.headers.get('content-type')?.includes('text/event-stream'));
      if (!streamed) {
        let data;
        if(network){
          const buffer = [];
          for await (const chunk of response.body ?? []) {
            recordChunk(chunk);
            buffer.push(chunk);
          }
          data = JSON.parse(new TextDecoder().decode(Buffer.concat(buffer)));
        }else{
          data=await response.json();
        }
        const m = data.choices?.[0]?.message;
        if (!m) throw new Error('网关没有返回有效的 assistant message');
        completed=true;
        options.onProgress?.();onDelta(m.content || ''); return {...m,finish_reason:data.choices[0].finish_reason,...(data.usage?{usage:data.usage}:{})};
      }
      let buffer = '', content = '',usage,finishReason;
      const calls = new Map();
      const decoder = new TextDecoder();
      const parse = line => {
        if (!line.startsWith('data:')) return;
        const value = line.slice(5).trim();
        if (!value || value === '[DONE]') return;
        const packet = JSON.parse(value);
        if (packet.error) throw new Error(redact(JSON.stringify(packet.error), s));
        if(packet.usage)usage=packet.usage;
        if(packet.choices?.[0]?.finish_reason)finishReason=packet.choices[0].finish_reason;
        const delta = packet.choices?.[0]?.delta;
        if (!delta) return;
        if(delta.reasoning_content||delta.reasoning||delta.content||delta.tool_calls?.length)
          firstDeltaMs??=performance.now()-started;
        if(delta.content||delta.tool_calls?.length){
          lastOutputMs=performance.now()-started;
          firstOutputMs??=lastOutputMs;
          options.onProgress?.();
        }
        if (delta.content) { content += delta.content; onDelta(delta.content); }
        for (const c of delta.tool_calls || []) {
          const key = c.index ?? 0;
          const old = calls.get(key) || { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (c.id) old.id = c.id;
          if (c.function?.name) old.function.name += c.function.name;
          if (c.function?.arguments) old.function.arguments += c.function.arguments;
          calls.set(key, old);
        }
      };
      for await (const chunk of response.body) {
        if(network)recordChunk(chunk);
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf('\n')) !== -1) { parse(buffer.slice(0, end).replace(/\r$/, '')); buffer = buffer.slice(end + 1); }
      }
      buffer += decoder.decode();
      if (buffer.trim()) parse(buffer.trim());
      const list = [...calls.values()];
      if (list.some(c => !c.id || !c.function.name)) throw new Error('网关返回了不完整的工具调用');
      if (!content && !list.length) throw new Error('网关返回了空内容');
      completed=true;
      return { role: 'assistant', content: content || null,finish_reason:finishReason,...(usage?{usage}:{}), ...(list.length ? { tool_calls: list } : {}) };
    } finally {
      options.onTiming?.({completed,streamed,headersMs,firstBodyMs,bodyBytes,firstDeltaMs,firstOutputMs,lastOutputMs,network,totalMs:performance.now()-started});
    }
  }
}
