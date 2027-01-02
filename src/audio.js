// Tiny synth sound effects (no audio files).
let ctx = null;
export function unlockAudio() {
  if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { ctx = null; } }
  if (ctx && ctx.state === 'suspended') ctx.resume();
}
const SFX = {
  snap: [[660, 0.05, 'square'], [990, 0.04, 'square']],
  bad: [[160, 0.15, 'sawtooth']],
  go: [[523, 0.08], [784, 0.12]],
  boost: [[400, 0.05, 'sawtooth'], [800, 0.1, 'sawtooth'], [1200, 0.08, 'sawtooth']],
  loop: [[700, 0.07], [900, 0.07], [1200, 0.1]],
  jump: [[300, 0.06, 'triangle'], [600, 0.1, 'triangle']],
  land: [[200, 0.08, 'square']],
  crash: [[220, 0.1, 'sawtooth'], [110, 0.25, 'sawtooth']],
  win: [[523, 0.1], [659, 0.1], [784, 0.1], [1046, 0.25]],
};
export function sfx(name) {
  if (!ctx) return;
  let t = ctx.currentTime;
  for (const [f, d, type = 'sine'] of SFX[name] || []) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.value = f; g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + d + 0.02); t += d * 0.8;
  }
}

// v7 afterburner whoosh: a short filtered noise burst with a falling band-pass sweep.
export function whoosh() {
  if (!ctx) return;
  const t = ctx.currentTime, dur = 0.55;
  const n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource(); src.buffer = buf;
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
  bp.frequency.setValueAtTime(1800, t); bp.frequency.exponentialRampToValueAtTime(320, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.28, t + 0.05); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(bp).connect(g).connect(ctx.destination); src.start(t); src.stop(t + dur + 0.02);
  const o = ctx.createOscillator(), og = ctx.createGain();
  o.type = 'sawtooth'; o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(420, t + 0.18); o.frequency.exponentialRampToValueAtTime(160, t + dur);
  og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.07, t + 0.04); og.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(og).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.02);
}
