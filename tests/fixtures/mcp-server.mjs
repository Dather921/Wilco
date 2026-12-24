import readline from 'node:readline';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;
 if(m.method==='tools/call'&&m.params.name==='slow'){setTimeout(()=>send({jsonrpc:'2.0',id:m.id,result:{content:[{type:'text',text:'late'}]}}),2000);return;}
 const result=m.method==='initialize'?{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:m.method==='tools/list'?{tools:[{name:'echo',description:'Echo test value',inputSchema:{type:'object',properties:{value:{type:'string'}}}}]}:m.method==='tools/call'?{content:[{type:'text',text:'fixture:'+m.params.arguments.value}]}:{};
 send({jsonrpc:'2.0',id:m.id,result});});
