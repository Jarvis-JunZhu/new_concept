/**
 * 极轻量 Web Audio API 正向激励微音效（零外部资源依赖，支持全局一键静音）
 */
let audioCtx: AudioContext | null = null;
let fxEnabled = true;

export function setSoundFxEnabled(enabled: boolean): void {
  fxEnabled = enabled;
}

export function isSoundFxEnabled(): boolean {
  return fxEnabled;
}

function getContext(): AudioContext | null {
  if (!fxEnabled || typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq: number, durationSec: number, gainPeak = 0.08, delaySec = 0, type: OscillatorType = 'sine'): void {
  const ctx = getContext();
  if (!ctx) return;

  const now = ctx.currentTime + delaySec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationSec + 0.02);
}

/** 单词拼对时的清脆滴答声 */
export function playWordTick(): void {
  playTone(660, 0.09, 0.07, 0, 'triangle');
  playTone(880, 0.11, 0.05, 0.04, 'sine');
}

/** 整句通过或拿到高分时的柔和上行三和弦 */
export function playSuccessChord(): void {
  playTone(523.25, 0.22, 0.07, 0, 'sine'); // C5
  playTone(659.25, 0.24, 0.07, 0.07, 'sine'); // E5
  playTone(783.99, 0.32, 0.08, 0.14, 'sine'); // G5
}

/** 轻柔提示音 */
export function playSoftHint(): void {
  playTone(440, 0.12, 0.05, 0, 'sine');
}
