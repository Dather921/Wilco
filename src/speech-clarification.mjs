// Observable ambiguity patterns; not an ASR confidence estimator.
export function detectSpeechAmbiguity(transcript='') {
  if(/点\s*(?:text|txt|test|docx?|xlsx?|pdf)(?:\b|文件)/i.test(transcript))return '文件名或扩展名可能被听错，请确认完整文件名。';
  if(/文件名(?:就)?(?:叫|为|是)[^，。；\n]{1,40}内容/.test(transcript))return '文件名和文件内容的边界不清楚，请确认它们分别是什么。';
  if(/(?:霓虹|你雾|拟雾|你物).{0,3}(?:风格|设计|界面)/.test(transcript))return '风格名称可能有同音误识别，请说明你想要的视觉效果或材质。';
  const match=transcript.match(/(?:内容|写入|写上).{0,5}?(?:为|是|写)([\u3400-\u9fff]{1,12})([一二三四五六七八九十1-9])个(?:汉)?字/);
  if(match){const count='一二三四五六七八九十'.indexOf(match[2])+1||Number(match[2]);if(match[1].length!==count)return '识别到的文字与指定字数不一致，请确认准确内容。';}
  return null;
}
export function canAnswerClarification(pending,{sequence,inputId}) {
  return Boolean(pending&&sequence>pending.sequence&&(!pending.inputId||!inputId||pending.inputId!==inputId));
}
