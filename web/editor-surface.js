// Both the live editor and the setup preview use editor.html and editor.css.
export function bindEditorSurface(root, close) {
  const wave = root.getElementById('waveform');
  const bars = Array.from({length:29}, () => wave.appendChild(root.createElement('i')));
  const levels = Array(bars.length).fill(0);
  const button = root.getElementById('close-editor');
  // A non-activating window can lose mouse-up during a layout transition.
  button.addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) {
      event.preventDefault();
      close();
    }
  });
  button.addEventListener('click', event => {
    if (event.detail === 0) close();
  });
  root.querySelector('.voice-floor').addEventListener('dblclick', close);
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });
  return (rms, reset = false) => {
    if (reset) levels.fill(0);
    levels.push(Math.min(1, Math.max(0, rms) * 18));
    levels.shift();
    bars.forEach((bar, i) => { bar.style.height = (3 + levels[i] * 23) + 'px'; });
  };
}
