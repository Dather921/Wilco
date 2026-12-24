const fs=require('node:fs');
const path=require('node:path');

function profileDirectory(app){
  if(process.env.VWA_CONFIG_DIR)return path.resolve(process.env.VWA_CONFIG_DIR);
  const current=path.join(app.getPath('userData'),'profile');
  // Older public builds used the npm name or the former Windows product name.
  const previous=['Veyra','voice-work-agent','Talk'].map(name=>path.join(app.getPath('appData'),name,'profile'));
  return [current,...previous].find(dir=>fs.existsSync(path.join(dir,'app-settings.json')))||current;
}

function publicProfile(app){
  const directory=profileDirectory(app);
  const chromium=path.join(directory,'browser');
  fs.mkdirSync(chromium,{recursive:true});
  app.setPath('userData',chromium);
  process.env.VWA_CONFIG_DIR=directory;
  process.env.TALK_PUBLIC_APP='1';
  const filename=path.join(directory,'app-settings.json');
  if(!fs.existsSync(filename)){
    const workspace=path.join(app.getPath('documents'),'Wilco');
    fs.mkdirSync(workspace,{recursive:true});
    const defaults={
      workspace,keywordEnabled:false,stopPhrase:'好就这样',
      speechBackend:'standalone',speechConnectionMode:'direct',editorSpeechOutput:'off',
      editorBaseUrl:'https://api.deepseek.com/v1',editorModel:'deepseek-flash',editorBackend:'speech',
      pi:{agentBackend:'codex',workspace,codexMode:'native',codexTaskMode:'inherit',permissionMode:'interactive'}
    };
    const temp=filename+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify(defaults,null,2),{mode:0o600});
    try{fs.linkSync(temp,filename);}catch(error){if(error.code!=='EEXIST')throw error;}
    finally{fs.unlinkSync(temp);}
  }
  return {bundled:true,isolated:true};
}
module.exports={publicProfile};
