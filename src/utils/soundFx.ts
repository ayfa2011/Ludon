// Synthesized Web Audio API sound effects (zero external network assets)

let audioCtx: AudioContext | null = null;
let tapNoiseBuffer: AudioBuffer | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state !== 'running') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function getTapNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (tapNoiseBuffer && tapNoiseBuffer.sampleRate === ctx.sampleRate) {
    return tapNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.025));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    // Fast exponential decay for a crisp pawn-on-board tap transient
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.22));
  }
  tapNoiseBuffer = buffer;
  return buffer;
}

/** Call on a user gesture so opponent coin hops play reliably on mobile. */
export function unlockAudio() {
  getCtx();
}

export function playDiceSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  [0, 0.055, 0.11].forEach((offset, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220 + i * 70, now + offset);
    gain.gain.setValueAtTime(0.11, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.045);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + offset);
    osc.stop(now + offset + 0.05);
  });
}

// Classic Ludo-style wooden/plastic pawn hop ("tok") played on every step
export function playMoveSound(enabled: boolean, stepIndex?: number) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const pitchLift = stepIndex !== undefined ? Math.min(stepIndex, 6) * 28 : 0;

  // 1. Hollow wooden/plastic body thump ("tok")
  const bodyOsc = ctx.createOscillator();
  const bodyGain = ctx.createGain();
  bodyOsc.type = 'triangle';
  bodyOsc.frequency.setValueAtTime(520 + pitchLift, now);
  bodyOsc.frequency.exponentialRampToValueAtTime(195 + pitchLift * 0.35, now + 0.042);
  bodyGain.gain.setValueAtTime(0.001, now);
  bodyGain.gain.linearRampToValueAtTime(0.24, now + 0.004);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
  bodyOsc.connect(bodyGain);
  bodyGain.connect(ctx.destination);
  bodyOsc.start(now);
  bodyOsc.stop(now + 0.075);

  // 2. Soft glossy pawn pop overtone for Ludo-app brightness
  const popOsc = ctx.createOscillator();
  const popGain = ctx.createGain();
  popOsc.type = 'sine';
  popOsc.frequency.setValueAtTime(980 + pitchLift * 1.3, now);
  popOsc.frequency.exponentialRampToValueAtTime(640 + pitchLift * 0.8, now + 0.032);
  popGain.gain.setValueAtTime(0.09, now);
  popGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
  popOsc.connect(popGain);
  popGain.connect(ctx.destination);
  popOsc.start(now);
  popOsc.stop(now + 0.04);

  // 3. Crisp board-contact click transient
  const noise = ctx.createBufferSource();
  noise.buffer = getTapNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1900 + pitchLift * 2, now);
  filter.Q.setValueAtTime(2.4, now);
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.16, now);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(ctx.destination);
  noise.start(now);
}

let slashNoiseBuffer: AudioBuffer | null = null;

function getSlashNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (slashNoiseBuffer && slashNoiseBuffer.sampleRate === ctx.sampleRate) {
    return slashNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.24));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const t = i / length;
    // Swells quickly then tapers sharply like a steel blade cutting air
    const env = t < 0.22 ? t / 0.22 : Math.pow(1 - (t - 0.22) / 0.78, 1.8);
    data[i] = (Math.random() * 2 - 1) * env;
  }
  slashNoiseBuffer = buffer;
  return buffer;
}

// Sharp sword swing & metallic slash ("SHING! SHHHK!") played on coin capture
export function playCaptureSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;

  // 1. Fast air-cutting sword whoosh
  const noise = ctx.createBufferSource();
  noise.buffer = getSlashNoiseBuffer(ctx);
  const bandpass = ctx.createBiquadFilter();
  bandpass.type = 'bandpass';
  bandpass.Q.setValueAtTime(2.6, now);
  bandpass.frequency.setValueAtTime(5600, now);
  bandpass.frequency.exponentialRampToValueAtTime(980, now + 0.19);
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.001, now);
  noiseGain.gain.linearRampToValueAtTime(0.32, now + 0.035);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
  noise.connect(bandpass);
  bandpass.connect(noiseGain);
  noiseGain.connect(ctx.destination);
  noise.start(now);

  // 2. Crisp steel blade "shing" harmonic shimmer
  [
    { startFreq: 3150, endFreq: 2150, delay: 0.015, dur: 0.2, peak: 0.085 },
    { startFreq: 4680, endFreq: 3320, delay: 0.025, dur: 0.16, peak: 0.055 },
  ].forEach(({ startFreq, endFreq, delay, dur, peak }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(startFreq, now + delay);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + delay + dur);
    gain.gain.setValueAtTime(0.001, now + delay);
    gain.gain.linearRampToValueAtTime(peak, now + delay + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + delay);
    osc.stop(now + delay + dur + 0.01);
  });

  // 3. Punchy strike impact thud as the coin gets knocked out
  const hitOsc = ctx.createOscillator();
  const hitGain = ctx.createGain();
  hitOsc.type = 'sine';
  hitOsc.frequency.setValueAtTime(220, now + 0.05);
  hitOsc.frequency.exponentialRampToValueAtTime(62, now + 0.16);
  hitGain.gain.setValueAtTime(0.001, now + 0.05);
  hitGain.gain.linearRampToValueAtTime(0.26, now + 0.058);
  hitGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
  hitOsc.connect(hitGain);
  hitGain.connect(ctx.destination);
  hitOsc.start(now + 0.05);
  hitOsc.stop(now + 0.18);
}

export function playWinSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + idx * 0.09);
    gain.gain.setValueAtTime(0.09, now + idx * 0.09);
    gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + idx * 0.09);
    osc.stop(now + idx * 0.09 + 0.29);
  });
}

export function playReactionSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(740, now);
  osc.frequency.exponentialRampToValueAtTime(980, now + 0.07);
  gain.gain.setValueAtTime(0.05, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.085);
}
