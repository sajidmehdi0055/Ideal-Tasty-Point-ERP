/**
 * New-ticket sound (pos-2-contract 9.5, 11.4): a short beep made with the Web
 * Audio API — no audio file. Browsers allow sound only after a tap, so the
 * screen calls `unlock()` from its "Tap to start" overlay (or the speaker
 * button). Several new tickets in one burst give one beep.
 */

/** A burst: new tickets arriving within this time of the last beep make no second beep. */
export const BEEP_BURST_MS = 2000;

type AudioContextClass = typeof AudioContext;

function audioContextClass(): AudioContextClass | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { AudioContext?: AudioContextClass; webkitAudioContext?: AudioContextClass };
  return w.AudioContext ?? w.webkitAudioContext;
}

let context: AudioContext | null = null;
let enabled = false;
let lastBeepAt = Number.NEGATIVE_INFINITY;

/** The tone itself; exported for tests to spy on. */
export const kdsTone = {
  play(): void {
    if (!context) return;
    try {
      const now = context.currentTime;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'square';
      // Two short notes: loud enough over a kitchen, short enough not to annoy.
      oscillator.frequency.setValueAtTime(880, now);
      oscillator.frequency.setValueAtTime(1320, now + 0.16);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.35, now + 0.02);
      gain.gain.setValueAtTime(0.35, now + 0.3);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.38);
    } catch {
      // A broken audio device never breaks the screen.
    }
  },
};

/**
 * POS-5 (pos-5-contract 14.5, O-19): the cancel sound — distinct from the new-order sound: three falling low
 * notes (a "down" pattern), so the cook hears that something was taken away.
 */
export const cancelTone = {
  play(): void {
    if (!context) return;
    try {
      const now = context.currentTime;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sawtooth';
      oscillator.frequency.setValueAtTime(660, now);
      oscillator.frequency.setValueAtTime(440, now + 0.18);
      oscillator.frequency.setValueAtTime(330, now + 0.36);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.35, now + 0.02);
      gain.gain.setValueAtTime(0.35, now + 0.5);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.56);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.58);
    } catch {
      // A broken audio device never breaks the screen.
    }
  },
};

let lastCancelAt = Number.NEGATIVE_INFINITY;

/** One cancel sound per burst of cancellations (a whole-order cancel touches several tickets at once). */
export function beepForCancel(now: number = Date.now()): boolean {
  if (now - lastCancelAt < BEEP_BURST_MS) return false;
  lastCancelAt = now;
  if (enabled) cancelTone.play();
  return true;
}

/** After a tap: create / resume the audio context and switch the sound on. */
export function unlockSound(): boolean {
  const Ctor = audioContextClass();
  enabled = true;
  if (!Ctor) return false;
  try {
    context ??= new Ctor();
    if (context.state === 'suspended') void context.resume().catch(() => {});
    return true;
  } catch {
    context = null;
    return false;
  }
}

export function setSoundEnabled(on: boolean): void {
  if (on) unlockSound();
  else enabled = false;
}

export function isSoundEnabled(): boolean {
  return enabled;
}

/**
 * One beep for a burst of new tickets: the first new ticket beeps at once,
 * further ones within BEEP_BURST_MS of it are part of the same burst.
 * Returns true when it beeped (or would have, with sound off: the burst still counts).
 */
export function beepForNewTickets(now: number = Date.now()): boolean {
  if (now - lastBeepAt < BEEP_BURST_MS) return false;
  lastBeepAt = now;
  if (enabled) kdsTone.play();
  return true;
}

/** Test seam: forget the audio state between tests. */
export function resetSoundForTests(): void {
  context = null;
  enabled = false;
  lastBeepAt = Number.NEGATIVE_INFINITY;
  lastCancelAt = Number.NEGATIVE_INFINITY;
}
