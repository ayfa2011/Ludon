// Synthesized Web Audio API sound effects (zero external network assets)

let audioCtx: AudioContext | null = null;
let masterBus: AudioNode | null = null;
let tapNoiseBuffer: AudioBuffer | null = null;
let slashNoiseBuffer: AudioBuffer | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (audioCtx && audioCtx.state === 'closed') {
    audioCtx = null;
    masterBus = null;
    tapNoiseBuffer = null;
    slashNoiseBuffer = null;
    fireworkNoiseBuffer = null;
  }
  if (!audioCtx) {
    // Respect phone silent switch and mix cleanly with background music (e.g. iOS Safari)
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    if (nav.audioSession) {
      try {
        nav.audioSession.type = 'ambient';
      } catch {
        // Ignore unsupported audioSession overrides
      }
    }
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

/** Shared loud mastering bus (boost + limiter) for full native-app volume without clipping. */
function getMasterBus(ctx: AudioContext): AudioNode {
  if (masterBus) return masterBus;
  const boost = ctx.createGain();
  boost.gain.setValueAtTime(1.45, ctx.currentTime);

  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.setValueAtTime(-3, ctx.currentTime);
  limiter.knee.setValueAtTime(10, ctx.currentTime);
  limiter.ratio.setValueAtTime(12, ctx.currentTime);
  limiter.attack.setValueAtTime(0.002, ctx.currentTime);
  limiter.release.setValueAtTime(0.14, ctx.currentTime);

  boost.connect(limiter);
  limiter.connect(ctx.destination);
  masterBus = boost;
  return masterBus;
}

function getTapNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (tapNoiseBuffer && tapNoiseBuffer.sampleRate === ctx.sampleRate) {
    return tapNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.032));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    // Fast exponential decay for a crisp, loud pawn-on-board tap transient
    data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.25));
  }
  tapNoiseBuffer = buffer;
  return buffer;
}

function getSlashNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (slashNoiseBuffer && slashNoiseBuffer.sampleRate === ctx.sampleRate) {
    return slashNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.4));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const t = i / length;
    // Rapid swell then strong cutting tail like a heavy blade plunging down
    const env = t < 0.18 ? t / 0.18 : Math.pow(1 - (t - 0.18) / 0.82, 1.5);
    data[i] = (Math.random() * 2 - 1) * env;
  }
  slashNoiseBuffer = buffer;
  return buffer;
}

/** Call on a user gesture so opponent coin hops play reliably on mobile. */
export function unlockAudio() {
  const ctx = getCtx();
  if (ctx) getMasterBus(ctx);
}

/** Subtle native-app haptic vibration on supporting mobile devices. */
export function triggerHaptic(pattern: number | number[] = 12) {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (typeof navigator.vibrate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  try {
    navigator.vibrate(pattern);
  } catch {
    // Ignore blocked vibration calls before user gesture
  }
}

/** Crisp, gentle two-note chime when the player's turn arrives. */
export function playTurnStartSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;

  [
    { freq: 660, delay: 0, peak: 0.2 },
    { freq: 880, delay: 0.065, peak: 0.24 },
  ].forEach(({ freq, delay, peak }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + delay);
    gain.gain.setValueAtTime(0.001, now + delay);
    gain.gain.linearRampToValueAtTime(peak, now + delay + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.11);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now + delay);
    osc.stop(now + delay + 0.12);
  });
}

// Loud, native-app-style dice rattle + final landing clack (~600ms)
export function playDiceSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;
  const tapBuf = getTapNoiseBuffer(ctx);

  // Natural tumbling bounce timings (rapid shake slowing to a settle)
  const bounces = [
    { t: 0.0, gain: 0.56, freq: 520, q: 2.2 },
    { t: 0.062, gain: 0.68, freq: 690, q: 2.0 },
    { t: 0.122, gain: 0.58, freq: 440, q: 2.4 },
    { t: 0.184, gain: 0.72, freq: 610, q: 2.1 },
    { t: 0.254, gain: 0.62, freq: 760, q: 2.2 },
    { t: 0.332, gain: 0.54, freq: 480, q: 2.3 },
    { t: 0.418, gain: 0.46, freq: 640, q: 2.5 },
    { t: 0.515, gain: 0.85, freq: 390, q: 1.8 }, // Final heavier landing clack
  ];

  bounces.forEach(({ t, gain: peak, freq, q }, i) => {
    const start = now + t;
    const isFinal = i === bounces.length - 1;

    // Hollow plastic cube click noise
    const noise = ctx.createBufferSource();
    noise.buffer = tapBuf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1600 + (i % 3) * 420, start);
    filter.Q.setValueAtTime(q, start);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.001, start);
    nGain.gain.linearRampToValueAtTime(peak * 0.85, start + 0.003);
    nGain.gain.exponentialRampToValueAtTime(0.001, start + (isFinal ? 0.055 : 0.032));
    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(out);
    noise.start(start);

    // Resonant die body knock
    const osc = ctx.createOscillator();
    const oGain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, start);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.46, start + (isFinal ? 0.07 : 0.036));
    oGain.gain.setValueAtTime(0.001, start);
    oGain.gain.linearRampToValueAtTime(peak * 0.68, start + 0.003);
    oGain.gain.exponentialRampToValueAtTime(0.001, start + (isFinal ? 0.078 : 0.042));
    osc.connect(oGain);
    oGain.connect(out);
    osc.start(start);
    osc.stop(start + (isFinal ? 0.085 : 0.046));
  });
}

// Loud, native-app-style Ludo wooden/plastic pawn hop ("TOK") played on every step
export function playMoveSound(enabled: boolean, stepIndex?: number) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;
  const pitchLift = stepIndex !== undefined ? Math.min(stepIndex, 6) * 32 : 0;

  // 1. Punchy hollow wooden/plastic body thump ("TOK") — full speaker presence
  const bodyOsc = ctx.createOscillator();
  const bodyGain = ctx.createGain();
  bodyOsc.type = 'triangle';
  bodyOsc.frequency.setValueAtTime(560 + pitchLift, now);
  bodyOsc.frequency.exponentialRampToValueAtTime(185 + pitchLift * 0.35, now + 0.052);
  bodyGain.gain.setValueAtTime(0.001, now);
  bodyGain.gain.linearRampToValueAtTime(0.75, now + 0.004);
  bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.092);
  bodyOsc.connect(bodyGain);
  bodyGain.connect(out);
  bodyOsc.start(now);
  bodyOsc.stop(now + 0.098);

  // 2. Bright glossy pawn pop overtone for clear native-app loudness on phone speakers
  const popOsc = ctx.createOscillator();
  const popGain = ctx.createGain();
  popOsc.type = 'sine';
  popOsc.frequency.setValueAtTime(1040 + pitchLift * 1.4, now);
  popOsc.frequency.exponentialRampToValueAtTime(620 + pitchLift * 0.85, now + 0.042);
  popGain.gain.setValueAtTime(0.001, now);
  popGain.gain.linearRampToValueAtTime(0.38, now + 0.003);
  popGain.gain.exponentialRampToValueAtTime(0.001, now + 0.048);
  popOsc.connect(popGain);
  popGain.connect(out);
  popOsc.start(now);
  popOsc.stop(now + 0.052);

  // 3. Crisp board-contact click transient
  const noise = ctx.createBufferSource();
  noise.buffer = getTapNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.setValueAtTime(1850 + pitchLift * 2, now);
  filter.Q.setValueAtTime(2.0, now);
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.001, now);
  noiseGain.gain.linearRampToValueAtTime(0.54, now + 0.003);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
  noise.connect(filter);
  filter.connect(noiseGain);
  noiseGain.connect(out);
  noise.start(now);
}

// Loud, cinematic sword slash, heavy plunge impact, and resonant steel ring
export function playCaptureSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;

  // 1. Powerful air-cutting sword whoosh ("SHHHHK!")
  const noise = ctx.createBufferSource();
  noise.buffer = getSlashNoiseBuffer(ctx);
  const bandpass = ctx.createBiquadFilter();
  bandpass.type = 'bandpass';
  bandpass.Q.setValueAtTime(2.2, now);
  bandpass.frequency.setValueAtTime(6200, now);
  bandpass.frequency.exponentialRampToValueAtTime(760, now + 0.34);
  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.001, now);
  noiseGain.gain.linearRampToValueAtTime(0.75, now + 0.045);
  noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
  noise.connect(bandpass);
  bandpass.connect(noiseGain);
  noiseGain.connect(out);
  noise.start(now);

  // 2. Heavy plunge impact thud as the sword slams into the coin
  const hitOsc = ctx.createOscillator();
  const hitGain = ctx.createGain();
  hitOsc.type = 'sine';
  hitOsc.frequency.setValueAtTime(210, now + 0.11);
  hitOsc.frequency.exponentialRampToValueAtTime(46, now + 0.38);
  hitGain.gain.setValueAtTime(0.001, now + 0.11);
  hitGain.gain.linearRampToValueAtTime(0.85, now + 0.125);
  hitGain.gain.exponentialRampToValueAtTime(0.001, now + 0.44);
  hitOsc.connect(hitGain);
  hitGain.connect(out);
  hitOsc.start(now + 0.11);
  hitOsc.stop(now + 0.46);

  // 3. Sharp metallic blade clang right at impact
  const clangOsc = ctx.createOscillator();
  const clangGain = ctx.createGain();
  clangOsc.type = 'sawtooth';
  clangOsc.frequency.setValueAtTime(1420, now + 0.11);
  clangOsc.frequency.exponentialRampToValueAtTime(620, now + 0.32);
  const clangFilter = ctx.createBiquadFilter();
  clangFilter.type = 'bandpass';
  clangFilter.frequency.setValueAtTime(1900, now + 0.11);
  clangFilter.Q.setValueAtTime(3.6, now + 0.11);
  clangGain.gain.setValueAtTime(0.001, now + 0.11);
  clangGain.gain.linearRampToValueAtTime(0.42, now + 0.12);
  clangGain.gain.exponentialRampToValueAtTime(0.001, now + 0.46);
  clangOsc.connect(clangFilter);
  clangFilter.connect(clangGain);
  clangGain.connect(out);
  clangOsc.start(now + 0.11);
  clangOsc.stop(now + 0.48);

  // 4. Long resonant steel "SHIIIING!" shimmer tail
  [
    { startFreq: 1840, endFreq: 1620, delay: 0.08, dur: 1.25, peak: 0.2 },
    { startFreq: 2880, endFreq: 2450, delay: 0.09, dur: 1.05, peak: 0.15 },
    { startFreq: 4220, endFreq: 3560, delay: 0.1, dur: 0.78, peak: 0.1 },
  ].forEach(({ startFreq, endFreq, delay, dur, peak }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(startFreq, now + delay);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + delay + dur);
    gain.gain.setValueAtTime(0.001, now + delay);
    gain.gain.linearRampToValueAtTime(peak, now + delay + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now + delay);
    osc.stop(now + delay + dur + 0.02);
  });
}

// Loud, joyful rising chime arpeggio played when a coin reaches Center Home
export function playCoinHomeSound(enabled: boolean, finishedCount = 1) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;
  const semitoneLift = Math.pow(2, Math.min(Math.max(finishedCount - 1, 0), 3) / 12);
  const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];

  notes.forEach((baseFreq, idx) => {
    const start = now + idx * 0.068;
    const freq = baseFreq * semitoneLift;
    const isLast = idx === notes.length - 1;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isLast ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq, start);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(isLast ? 0.52 : 0.42, start + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, start + (isLast ? 0.72 : 0.28));
    osc.connect(gain);
    gain.connect(out);
    osc.start(start);
    osc.stop(start + (isLast ? 0.75 : 0.3));
  });

  // Bright top bell sparkle harmonic
  const sparkleStart = now + 0.27;
  const sparkle = ctx.createOscillator();
  const sGain = ctx.createGain();
  sparkle.type = 'sine';
  sparkle.frequency.setValueAtTime(2093 * semitoneLift, sparkleStart);
  sGain.gain.setValueAtTime(0.001, sparkleStart);
  sGain.gain.linearRampToValueAtTime(0.24, sparkleStart + 0.01);
  sGain.gain.exponentialRampToValueAtTime(0.001, sparkleStart + 0.65);
  sparkle.connect(sGain);
  sGain.connect(out);
  sparkle.start(sparkleStart);
  sparkle.stop(sparkleStart + 0.68);
}

let fireworkNoiseBuffer: AudioBuffer | null = null;

function getFireworkNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (fireworkNoiseBuffer && fireworkNoiseBuffer.sampleRate === ctx.sampleRate) {
    return fireworkNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.75));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    const t = i / length;
    // Heavy initial explosion followed by crackling embers
    const boom = Math.exp(-t * 6.5);
    const crackle = t > 0.14 && Math.random() < 0.08 ? 0.85 : 0.25;
    data[i] = (Math.random() * 2 - 1) * Math.max(boom, crackle * Math.exp(-t * 2.4));
  }
  fireworkNoiseBuffer = buffer;
  return buffer;
}

/** Loud firework rocket launch whistle + sky boom + crackling sparkles. */
export function playFireworkSound(enabled: boolean, withWhistle = true) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;
  const boomOffset = withWhistle ? 0.24 : 0;

  // 1. Optional rising rocket whistle ("wheeeeee...")
  if (withWhistle) {
    const wOsc = ctx.createOscillator();
    const wGain = ctx.createGain();
    wOsc.type = 'sine';
    wOsc.frequency.setValueAtTime(520, now);
    wOsc.frequency.exponentialRampToValueAtTime(2150, now + 0.23);
    wGain.gain.setValueAtTime(0.001, now);
    wGain.gain.linearRampToValueAtTime(0.16, now + 0.05);
    wGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    wOsc.connect(wGain);
    wGain.connect(out);
    wOsc.start(now);
    wOsc.stop(now + 0.25);
  }

  // 2. Deep firework sky BOOM
  const boomOsc = ctx.createOscillator();
  const boomGain = ctx.createGain();
  boomOsc.type = 'sine';
  boomOsc.frequency.setValueAtTime(165, now + boomOffset);
  boomOsc.frequency.exponentialRampToValueAtTime(34, now + boomOffset + 0.42);
  boomGain.gain.setValueAtTime(0.001, now + boomOffset);
  boomGain.gain.linearRampToValueAtTime(0.92, now + boomOffset + 0.015);
  boomGain.gain.exponentialRampToValueAtTime(0.001, now + boomOffset + 0.48);
  boomOsc.connect(boomGain);
  boomGain.connect(out);
  boomOsc.start(now + boomOffset);
  boomOsc.stop(now + boomOffset + 0.5);

  // 3. Burst explosion & trailing sparkles
  const noise = ctx.createBufferSource();
  noise.buffer = getFireworkNoiseBuffer(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(4200, now + boomOffset);
  filter.frequency.exponentialRampToValueAtTime(900, now + boomOffset + 0.65);
  const nGain = ctx.createGain();
  nGain.gain.setValueAtTime(0.001, now + boomOffset);
  nGain.gain.linearRampToValueAtTime(0.75, now + boomOffset + 0.015);
  nGain.gain.exponentialRampToValueAtTime(0.001, now + boomOffset + 0.72);
  noise.connect(filter);
  filter.connect(nGain);
  nGain.connect(out);
  noise.start(now + boomOffset);

  // 4. Crisp high firework crackle pops
  [0.12, 0.21, 0.3, 0.39, 0.5].forEach((delay, idx) => {
    const start = now + boomOffset + delay;
    const popOsc = ctx.createOscillator();
    const popGain = ctx.createGain();
    popOsc.type = 'triangle';
    popOsc.frequency.setValueAtTime(1850 + idx * 310, start);
    popOsc.frequency.exponentialRampToValueAtTime(740, start + 0.035);
    popGain.gain.setValueAtTime(0.001, start);
    popGain.gain.linearRampToValueAtTime(0.22, start + 0.003);
    popGain.gain.exponentialRampToValueAtTime(0.001, start + 0.042);
    popOsc.connect(popGain);
    popGain.connect(out);
    popOsc.start(start);
    popOsc.stop(start + 0.048);
  });
}

// Grand Victory Fanfare + immediate firework burst
export function playWinSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;

  // Triumphant rising victory fanfare notes + sustained C-major finale chord
  const fanfare = [
    { freq: 523.25, t: 0.0, dur: 0.18, peak: 0.45 },
    { freq: 659.25, t: 0.11, dur: 0.18, peak: 0.45 },
    { freq: 783.99, t: 0.22, dur: 0.22, peak: 0.48 },
    { freq: 1046.5, t: 0.35, dur: 0.95, peak: 0.58 },
    { freq: 783.99, t: 0.35, dur: 0.85, peak: 0.32 },
    { freq: 659.25, t: 0.35, dur: 0.85, peak: 0.28 },
    { freq: 1318.5, t: 0.52, dur: 1.0, peak: 0.36 },
  ];

  fanfare.forEach(({ freq, t, dur, peak }) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now + t);
    gain.gain.setValueAtTime(0.001, now + t);
    gain.gain.linearRampToValueAtTime(peak, now + t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + t + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now + t);
    osc.stop(now + t + dur + 0.02);
  });

  // Trigger big celebratory firework boom without whistle right on victory
  playFireworkSound(enabled, false);
}

export function playReactionSound(enabled: boolean) {
  if (!enabled) return;
  const ctx = getCtx();
  if (!ctx) return;
  const out = getMasterBus(ctx);
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(740, now);
  osc.frequency.exponentialRampToValueAtTime(980, now + 0.07);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(0.28, now + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
  osc.connect(gain);
  gain.connect(out);
  osc.start(now);
  osc.stop(now + 0.1);
}
