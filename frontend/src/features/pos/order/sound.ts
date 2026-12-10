/**
 * The POS "order ready" sound (docs/engineering/pos-2-contract.md 9.5, R-38):
 * a short two-tone beep made with the Web Audio API — no audio file. Browsers
 * allow sound only after the page was used (a tap or key), which is always
 * the case on a POS that takes orders. Several READY arrivals within a second
 * give one sound. Tests replace `posSound.play`.
 */
let context: AudioContext | null = null;
let lastPlayed = 0;
export const SOUND_BURST_MS = 1000;

function beep(): void {
  const AudioContextClass =
    typeof window !== 'undefined'
      ? (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
      : undefined;
  if (!AudioContextClass) return;
  try {
    context ??= new AudioContextClass();
    const ctx = context;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const start = ctx.currentTime;
    for (const [offset, frequency] of [[0, 880], [0.18, 1320]] as const) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + offset);
      gain.gain.exponentialRampToValueAtTime(0.4, start + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.16);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start + offset);
      oscillator.stop(start + offset + 0.17);
    }
  } catch {
    // No sound is never an error: the row still moves to "Ready" and is highlighted.
  }
}

export const posSound = {
  /** Plays the beep (replaced in tests). */
  play: beep,
};

/** One sound per burst of READY arrivals. */
export function playReadySound(now: number = Date.now()): void {
  if (now - lastPlayed < SOUND_BURST_MS) return;
  lastPlayed = now;
  posSound.play();
}

/** Tests: forget the last time a sound played. */
export function resetReadySound(): void {
  lastPlayed = 0;
}
