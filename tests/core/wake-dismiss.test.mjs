import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {EditorWindow}=createRequire(import.meta.url)('../../desktop/voice-editor.cjs');
test('Windows grammar stop cannot cut dictation; manual stop still reaches finalization',()=>{
 const records=[];let finishes=0,rearmed=0;
 const editor={capturing:true,record:(...e)=>records.push(e),onCapture:s=>{if(s==='connected')rearmed++;},backend:{finishEditor:()=>{finishes++;}}};
 EditorWindow.prototype.stop.call(editor,{text:'好就这样',confidence:.99});
 assert.equal(finishes,0);assert.equal(editor.capturing,true);assert.equal(rearmed,1);assert.equal(records[0][1],'stop.candidate');
 EditorWindow.prototype.stop.call(editor);assert.equal(finishes,1);
});
test('dismiss during final review releases capture and blocks late clarification from reopening',t=>{
 t.mock.timers.enable({apis:['setTimeout']});let released=0,visible=true,notifications=0;
 const editor={settling:true,stopGeneration:4,hideGeneration:0,openGeneration:0,onCapture:()=>{},record:()=>{},
  feedbackWindow:{setSuppressed:()=>{},show:()=>{notifications++;}},backend:{releaseEditor:()=>{released++;},editors:new Map()},
  window:{isDestroyed:()=>false,hide:()=>{visible=false;},isVisible:()=>visible,webContents:{send:()=>{}},destroy:()=>{}}};
 EditorWindow.prototype.hide.call(editor);assert.equal(visible,false);assert.equal(released,1);assert.equal(editor.settling,false);assert.equal(editor.dismissed,true);assert.equal(editor.stopGeneration,5);
 EditorWindow.prototype.showFeedback.call(editor,{sessionId:'main',kind:'question'});assert.equal(notifications,0);
 t.mock.timers.tick(1201);
});
