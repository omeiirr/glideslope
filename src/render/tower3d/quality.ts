/**
 * Tower view graphics quality, and Auto: start at High, step down while frames are slow, and now and then try the
 * level above again (a background tab or a speech-model spike must not lock quality down for good). No DOM, no WebGL.
 */
export type Quality = 'low' | 'medium' | 'high';
export type GraphicsSetting = 'auto' | Quality;

const DOWN: Record<Quality, Quality | null> = { high: 'medium', medium: 'low', low: null };
const UP: Record<Quality, Quality | null> = { low: 'medium', medium: 'high', high: null };
/** Slower than this median frame (ms, about 45 fps) steps down a level. */
const SLOW_MS = 22;
/** At or below this median (ms, a 60 Hz display's vsync) the level above may be tried again. */
const FAST_MS = 18;
const WARMUP = 60;
const SAMPLES = 90;
/** Fast windows (of SAMPLES frames, ~1.5 s each) before retrying a level found slow once; doubles per failure. */
const RETRY_WINDOWS = 20;
/** A level found slow this many times is not tried again. */
const MAX_FAILS = 3;

export class AutoQuality {
  level: Quality = 'high';
  private skip = WARMUP;
  private t: number[] = [];
  /** Consecutive fast windows at the current level. */
  private calm = 0;
  /** Times each level was found slow. */
  private fails: Partial<Record<Quality, number>> = {};

  /** Feed one frame interval (ms); returns the new level when it changes. */
  frame(dt: number): Quality | null {
    // a hidden tab pauses frames: that gap says nothing about the GPU
    if (dt > 250) return null;
    if (this.skip > 0) {
      this.skip--;
      return null;
    }
    this.t.push(dt);
    if (this.t.length < SAMPLES) return null;
    const median = [...this.t].sort((a, b) => a - b)[SAMPLES >> 1]!;
    this.t = [];
    if (median > SLOW_MS) {
      this.calm = 0;
      const next = DOWN[this.level];
      if (!next) return null;
      this.fails[this.level] = (this.fails[this.level] ?? 0) + 1;
      return this.set(next);
    }
    const up = UP[this.level];
    this.calm = median <= FAST_MS ? this.calm + 1 : 0;
    const fails = up ? (this.fails[up] ?? 0) : MAX_FAILS;
    if (!up || fails >= MAX_FAILS || this.calm < RETRY_WINDOWS * 2 ** Math.max(0, fails - 1)) return null;
    return this.set(up);
  }

  private set(q: Quality): Quality {
    this.level = q;
    this.calm = 0;
    this.skip = WARMUP; // let the new level settle before measuring again
    return q;
  }
}
