import test from 'node:test';import assert from 'node:assert/strict';import {explicitlyForbidsNewTask} from '../../src/request-policy.mjs';
import {validateVoiceArguments} from '../../src/quick-tools.mjs';
test('explicit no-create constraint applies only to a clear command clause, not quoted data or reversed wording',()=>{
 for(const text of ['直接调用write_file写x.txt，不要创建后台任务。','不要新建任务，修改原来的。','只查询，不创建新任务。','请不要创建任何后台任务','不要创建任务，等我以后允许创建任务再说'])assert.equal(explicitlyForbidsNewTask(text),true,text);
 for(const text of ['把“不要创建后台任务”写入note.txt。','我不是说不要创建任务，我是说别重复执行。','不要只创建任务，要实际执行。','不要创建任务。不对，现在允许创建新任务。','创建文件，内容如下：\n不要创建后台任务','解释这段代码：```不要创建后台任务```'])assert.equal(explicitlyForbidsNewTask(text),false,text);
});
test('runtime tool validation rejects undeclared worker calls and malformed arguments before dispatch',()=>{
 assert.throws(()=>validateVoiceArguments('read_file',{path:'a.txt'}),/未知/);assert.throws(()=>validateVoiceArguments('task_create',{goal:{text:'create'}}),/类型/);assert.throws(()=>validateVoiceArguments('task_control',{action:'cancel'}),/缺少/);assert.throws(()=>validateVoiceArguments('task_control',{task_id:'t',action:'delete'}),/取值/);assert.throws(()=>validateVoiceArguments('task_list',{limit:99}),/范围/);assert.throws(()=>validateVoiceArguments('runtime_state',[]),/对象/);assert.deepEqual(validateVoiceArguments('task_create',{goal:'创建a.txt'}),{goal:'创建a.txt'});
});
