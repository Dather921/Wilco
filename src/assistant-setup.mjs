export function serviceAddress(value){
  const address=typeof value==='string'?URL.parse(value.trim()):null;
  if(!address||address.username||address.password||address.search||address.hash||
    !(address.protocol==='https:'||address.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(address.hostname))){
    throw Error('请填写 HTTPS 服务地址。本机服务可使用 http://127.0.0.1 加端口。');
  }
  return address.href.replace(/\/+$/,'');
}

const checkTool={
  type:'function',
  function:{name:'check_connection',description:'确认连接',parameters:{
    type:'object',properties:{ok:{type:'boolean'}},required:['ok'],additionalProperties:false
  }}
};

export async function probeAssistant(input,saved){
  const baseUrl=serviceAddress(input.baseUrl);
  const apiKey=input.key?.trim()||(saved.editorBaseUrl===baseUrl?saved.editorApiKey:'');
  if(!apiKey||apiKey.length>4096||/[\r\n]/.test(apiKey))throw Error('请填写这个服务的 API Key。');
  const model=input.model?.trim();
  if(input.action!=='list'&&!model)throw Error('请选择或输入模型名称。');
  const {Gateway}=await import('./gateway.mjs');
  const gateway=new Gateway(()=>({baseUrl,apiKey,model,enableThinking:false,maxTokens:256,timeoutMs:25000}));
  try{
    if(input.action==='list'){
      const models=(await gateway.models()).filter(id=>typeof id==='string'&&id.trim()&&id.length<=200&&!id.includes(apiKey));
      if(models.length)return {models:[...new Set(models)].sort()};
    }else{
      const started=performance.now();
      const response=await gateway.next([{role:'user',content:'请仅调用 check_connection 工具，参数 ok 为 true。'}],
        [checkTool],AbortSignal.timeout(25000),undefined,{toolChoice:'required',parallelToolCalls:true});
      const call=response.tool_calls?.[0]?.function;
      if(call?.name==='check_connection'&&JSON.parse(call.arguments).ok===true){
        return {duration:Math.round(performance.now()-started)};
      }
    }
  }catch(error){
    const status=error.message.match(/^网关(?:模型列表)? HTTP (\d+)/)?.[1];
    if(['401','403'].includes(status))throw Error('验证失败，请检查 API Key 和模型使用权限。');
    if(status==='429')throw Error('服务限流或额度不足，请检查用量后重试。');
    if(error.name==='TimeoutError')throw Error('服务响应超时，请稍后重试。');
    if(error instanceof TypeError)throw Error('无法连接，请检查服务地址和网络。');
    if(status&&input.action!=='list')throw Error('服务返回 HTTP '+status+'，请检查模型名称、地址和工具调用支持。');
  }
  throw Error(input.action==='list'?'未获取到模型列表，可手动填写模型名称。':'模型未正确调用测试工具，请换用支持工具调用的对话模型。');
}
