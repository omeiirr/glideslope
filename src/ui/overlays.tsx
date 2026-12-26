import { approachAdvice } from '../game/advice';
import { useEffect, useRef, useState } from 'preact/hooks';
import { DEG, isOnGround, runwayById, typeName, AIRPORTS, type Aircraft, type Command } from '../core';
import { AIRPORT, bestKey, hasTower, saveAirport, stationPlace } from '../game/airport';
import { scenariosFor, type Scenario } from '../game/scenarios';
import { phraseologyPct, weightsFor } from '../game/scoring';
import type { ReplayFrame, Session } from '../game/session';
import type { Settings } from '../game/settings';
import { RULE_TEXT, canonicalTransmission } from '../phraseology/phrases';
import { SILENT_RMS, webGpuHint, type VoiceState } from '../speech/voice';

/** Modal behaviour: focus moves into the dialog, Tab stays inside, Escape closes, focus returns afterwards. */
export function useDialog(onClose?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current!;
    const before = document.activeElement as HTMLElement | null;
    const focusable = () => [
      ...el.querySelectorAll<HTMLElement>('button, input, select, [tabindex]:not([tabindex="-1"])'),
    ];
    focusable()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && close.current) {
        e.stopPropagation();
        close.current();
      } else if (e.key === 'Tab') {
        const f = focusable();
        const first = f[0];
        const last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);
  return ref;
}

export interface Progress {
  /** Completed tutorial lesson ids. */
  lessons: string[];
  /** Best score per scenario id. */
  best: Record<string, number>;
}

// ------------------------------------------------------------------ menu

const TABS = [
  {
    id: 'radar',
    label: 'Radar training',
    hint: 'Start here: guide arrivals onto the ILS, one short lesson at a time.',
  },
  { id: 'tower', label: 'Tower', hint: 'Clear aircraft to land and take off, from the tower cab.' },
  {
    id: 'free',
    label: 'Free play',
    hint: hasTower(AIRPORT)
      ? 'No penalties: play radar or tower for as long as you like.'
      : 'No penalties: play for as long as you like.',
  },
  { id: 'pro', label: 'Professional', hint: 'Real separation rules and penalties, scored.' },
] as const;

/**
 * The tabs that have something to show at this airport: radar training needs a lesson or a drill, tower a lesson or
 * a Pro scenario, and free play and Pro a non-tower beginner or Pro scenario. Order follows TABS.
 */
export function menuTabs(list: Scenario[]): (typeof TABS)[number][] {
  return TABS.filter((t) => {
    switch (t.id) {
      case 'radar':
        return list.some((s) => !s.view && (s.lesson || s.drill));
      case 'tower':
        return list.some((s) => s.view === 'tower' && (s.lesson || s.mode === 'pro'));
      case 'free':
        return list.some((s) => !s.lesson && !s.drill && s.mode === 'beginner');
      case 'pro':
        return list.some((s) => !s.lesson && !s.view && s.mode === 'pro');
    }
  });
}

/** What this airport can play; computed once, as the airport needs a reload to change. */
const PLAYABLE = scenariosFor(AIRPORT);

export function Menu({
  progress,
  onStart,
  onSettings,
  onLearn,
  sound,
  onSound,
}: {
  progress: Progress;
  onStart: (s: Scenario) => void;
  onSettings: () => void;
  onLearn: () => void;
  sound: boolean;
  onSound: (on: boolean) => void;
}) {
  const ref = useDialog();
  const tabs = menuTabs(PLAYABLE);
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>(tabs[0]?.id ?? 'radar');
  const group = (title: string, list: Scenario[]) => {
    if (list.length === 0) return null;
    const lessons = list.filter((s) => s.lesson);
    const done = lessons.filter((s) => progress.lessons.includes(s.lesson!)).length;
    return (
      <>
        <h2>
          {title}
          {lessons.length > 0 && (
            <span class="menu-progress">
              {done} of {lessons.length} done
              <progress value={done} max={lessons.length} aria-hidden="true" />
            </span>
          )}
        </h2>
        <div class="cards">
          {list.map((s) => {
            const best = progress.best[bestKey(AIRPORT, s.id)];
            return (
              <button type="button" class="card" key={s.id} onClick={() => onStart(s)}>
                <b>
                  {s.name}
                  {s.lesson && progress.lessons.includes(s.lesson) ? ' ✓' : ''}
                </b>
                <span>{s.blurb}</span>
                {s.minutes && <span class="mono">About {s.minutes} min</span>}
                {best !== undefined && <span class="mono">Best {best.toLocaleString('en')}</span>}
              </button>
            );
          })}
        </div>
      </>
    );
  };
  // one obvious first click: the next unfinished lesson, then free play
  const lessons = PLAYABLE.filter((s) => s.lesson && !s.view);
  const next = lessons.find((s) => !progress.lessons.includes(s.lesson!));
  const start = next ?? PLAYABLE.find((s) => s.id === 'free')!;
  const startLabel = !next
    ? 'Play: Radar free play'
    : `${next === lessons[0] ? 'Start the tutorial' : 'Continue'}: ${next.name.replace(/^\d+ · /, '')}, about ${next.minutes} min`;
  return (
    <div
      class="overlay menu-backdrop"
      onMouseMove={(e) => {
        // -1…1 from the centre of the screen; CSS turns it into a small shift of the backdrop
        const el = e.currentTarget;
        el.style.setProperty('--px', ((e.clientX / innerWidth) * 2 - 1).toFixed(3));
        el.style.setProperty('--py', ((e.clientY / innerHeight) * 2 - 1).toFixed(3));
      }}
    >
      <div ref={ref} class="dialog menu" role="dialog" aria-modal="true" aria-labelledby="menu-title">
        <div class="menu-head">
          <div>
            <h1 id="menu-title" class="menu-title">
              Glideslope
            </h1>
            <div class="menu-sub">
              {AIRPORT.frequencies.approach.name}
              {hasTower(AIRPORT) ? ' & Tower' : ''}
            </div>
          </div>
          <button
            type="button"
            class="btn menu-sound"
            aria-pressed={sound}
            title="Radar room sounds on the menu"
            onClick={() => onSound(!sound)}
          >
            <span aria-hidden="true">{sound ? '🔊' : '🔈'}</span> Sound {sound ? 'on' : 'off'}
          </button>
        </div>
        <p class="menu-tagline">Bring them in to {stationPlace(AIRPORT)}, by voice.</p>
        <p class="menu-about">
          Guide aircraft through your airspace on the radar
          {hasTower(AIRPORT) ? ', or watch them land and take off from the tower' : ''}. Talk to pilots by
          voice (hold Space) or type. Everything stays in your browser.
        </p>
        <p class="menu-start">
          <button type="button" class="btn primary" onClick={() => onStart(start)}>
            {startLabel} →
          </button>
          <span class="dim">or choose below</span>
        </p>
        <label class="form-row menu-airport">
          <span>Airport</span>
          <select
            value={AIRPORT.icao}
            onChange={(e) => {
              saveAirport((e.target as HTMLSelectElement).value);
              location.reload();
            }}
          >
            {Object.values(AIRPORTS).map((ap) => (
              <option value={ap.icao}>
                {ap.name} ({ap.icao})
              </option>
            ))}
          </select>
        </label>
        <div class="seg menu-tabs" role="group" aria-label="What to play">
          {tabs.map((t) => (
            <button type="button" key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <p class="dim">{tabs.find((t) => t.id === tab)?.hint ?? ''}</p>
        {tab === 'radar' && (
          <>
            {group(
              'Lessons',
              PLAYABLE.filter((s) => s.lesson && !s.view),
            )}
            {group(
              'Practice',
              PLAYABLE.filter((s) => s.drill),
            )}
          </>
        )}
        {tab === 'tower' && (
          <>
            {group(
              'Lessons',
              PLAYABLE.filter((s) => s.view === 'tower' && s.lesson),
            )}
            {group(
              'Professional scenarios',
              PLAYABLE.filter((s) => s.view === 'tower' && !s.lesson && s.mode === 'pro'),
            )}
          </>
        )}
        {tab === 'free' &&
          group(
            'Free play',
            PLAYABLE.filter((s) => !s.lesson && !s.drill && s.mode === 'beginner'),
          )}
        {tab === 'pro' &&
          group(
            'Professional scenarios',
            PLAYABLE.filter((s) => !s.lesson && !s.view && s.mode === 'pro'),
          )}
        <div style="display:flex;gap:8px;justify-content:space-between;align-items:center">
          <span style="display:flex;gap:8px">
            <button type="button" class="btn" onClick={onLearn}>
              Learn the radio
            </button>
            <button type="button" class="btn" onClick={onSettings}>
              Settings
            </button>
          </span>
        </div>
        <details class="credits">
          <summary>About and credits</summary>
          <p>Free and open source (GPL-3.0). A game, not for real-world training.</p>
          <ul>
            <li>Airport and surroundings: © OpenStreetMap contributors (ODbL 1.0)</li>
            <li>Airport data: openScope (MIT) and OurAirports (public domain)</li>
            <li>Pilot voices: Piper, trained on the VCTK corpus (University of Edinburgh, CC BY 4.0)</li>
            <li>Phonemizer: espeak-ng (GPL-3.0)</li>
            <li>
              Speech recognition: OpenAI Whisper via Transformers.js (Apache-2.0) and ONNX Runtime (MIT)
            </li>
            <li>Pavement textures: Poly Haven (CC0)</li>
            <li>
              3D: three.js (MIT) · UI: Preact (MIT) · Fonts: Atkinson Hyperlegible Next and Mono (SIL OFL 1.1)
            </li>
          </ul>
          <p>
            Full list and licences: THIRD_PARTY.md in the{' '}
            <a href="https://github.com/omeiirr/glideslope" target="_blank" rel="noopener">
              source code
            </a>
            .
          </p>
        </details>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ settings

interface SettingsProps {
  settings: Settings;
  voice: VoiceState;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
}

export function SettingsDialog({ settings: s, voice, onChange, onClose }: SettingsProps) {
  const ref = useDialog(onClose);
  const select = <K extends keyof Settings>(
    key: K,
    label: string,
    options: [Settings[K] & string, string][],
    hint?: string,
  ) => (
    <label class="form-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <select
        value={s[key] as string}
        onChange={(e) => onChange({ [key]: (e.target as HTMLSelectElement).value } as Partial<Settings>)}
      >
        {options.map(([v, l]) => (
          <option value={v}>{l}</option>
        ))}
      </select>
    </label>
  );
  const toggle = (
    key: 'voice' | 'radioFx' | 'showTrails' | 'showIntent' | 'autoCab',
    label: string,
    hint?: string,
  ) => (
    <label class="form-row">
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input
        type="checkbox"
        checked={s[key]}
        onChange={(e) => onChange({ [key]: (e.target as HTMLInputElement).checked })}
      />
    </label>
  );
  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        style="width:min(560px,100%)"
      >
        <h1 id="settings-title">Settings</h1>

        <h2>Voice input</h2>
        {toggle(
          'voice',
          'Voice input (push-to-talk)',
          'Downloads a speech model on first use (about 75–150 MB), then works offline.',
        )}
        {select(
          'asr',
          'Speech recognition',
          [
            ['whisper-base', 'Whisper base (WebGPU, best)'],
            ['whisper-tiny', 'Whisper tiny (works without WebGPU)'],
            ['webspeech', 'Browser speech API (may use a cloud service)'],
          ],
          s.asr === 'webspeech'
            ? 'Warning: in some browsers this sends your audio to a cloud service.'
            : s.asr === 'whisper-base' && voice.fellBack
              ? webGpuHint(voice.fellBack, navigator.userAgent, voice.model)
              : 'Runs entirely on your machine. Without WebGPU it runs on the processor (base on fast machines, else tiny).',
        )}
        <div class="form-row">
          <span>
            Push-to-talk key<small>Click, then press the key you want.</small>
          </span>
          <input
            type="text"
            readOnly
            value={s.pttKey}
            aria-label="Push-to-talk key"
            style="width:110px;background:var(--card);border:1px solid var(--line);border-radius:6px;padding:5px 8px"
            onKeyDown={(e) => {
              e.preventDefault();
              if (e.code !== 'Tab' && e.code !== 'Enter' && e.code !== 'Escape') onChange({ pttKey: e.code });
            }}
          />
        </div>
        <MicTest />
        {voice.status !== 'off' && (
          <p class="dim" style="font-size:12px">
            Voice status: {voice.status}
            {voice.message ? ` · ${voice.message}` : ''}
          </p>
        )}

        <h2>Pilot voices</h2>
        {select('tts', 'Pilot speech', [
          ['piper', 'Piper voices (downloads about 60 MB per voice)'],
          ['system', 'Browser voices (no download)'],
          ['off', 'Off (text only)'],
        ])}
        <label class="form-row">
          <span>Volume</span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={s.ttsVolume}
            onInput={(e) => onChange({ ttsVolume: +(e.target as HTMLInputElement).value })}
          />
        </label>
        {toggle('radioFx', 'Radio effect', 'Band-pass, light distortion, noise and squelch clicks.')}

        <h2>Sounds</h2>
        <label class="form-row">
          <span>
            Sound effects
            <small>
              Engines and the cab in the tower view; the room, conflict alerts and the landline at the radar.
              0 is off.
            </small>
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={s.sfxVolume}
            onInput={(e) => onChange({ sfxVolume: +(e.target as HTMLInputElement).value })}
          />
        </label>

        <h2>Game</h2>
        {select('display', 'Display', [
          ['modern', 'Modern'],
          ['realistic', 'Realistic (STARS-like)'],
        ])}
        {select(
          'graphics',
          'Tower graphics',
          [
            ['auto', 'Auto'],
            ['high', 'High'],
            ['medium', 'Medium'],
            ['low', 'Low'],
          ],
          'Auto starts at High and steps down if the 3D view runs slowly. Medium and High add glow round the lights at dusk and night; High draws at full screen resolution.',
        )}
        {select('mode', 'Rules for free play', [
          ['beginner', 'Beginner'],
          ['pro', 'Professional'],
        ])}
        {select('feedback', 'Phraseology feedback', [
          ['all', 'All notes'],
          ['errors', 'Errors only'],
          ['off', 'Off'],
        ])}
        <label class="form-row">
          <span>
            Readback error rate<small>Professional mode: how often a pilot reads back a wrong value.</small>
          </span>
          <span>
            <input
              type="number"
              min="0"
              max="30"
              step="1"
              value={Math.round(s.readbackErrorRate * 100)}
              style="width:64px"
              onChange={(e) =>
                onChange({
                  readbackErrorRate:
                    Math.max(0, Math.min(30, +(e.target as HTMLInputElement).value || 0)) / 100,
                })
              }
            />{' '}
            %
          </span>
        </label>
        <label class="form-row">
          <span>
            Free play traffic<small>Arrivals per hour (takes effect on the next start).</small>
          </span>
          <input
            type="number"
            min="2"
            max="40"
            step="2"
            value={s.freeRate}
            style="width:64px"
            onChange={(e) =>
              onChange({ freeRate: Math.max(2, Math.min(40, +(e.target as HTMLInputElement).value || 12)) })
            }
          />
        </label>
        {toggle(
          'autoCab',
          'Tower: switch cab on select',
          'Selecting an aircraft moves you to the cab that sees its runway (Tower West for arrivals, Centre for departures).',
        )}
        {toggle('showTrails', 'Trails')}
        {toggle(
          'showIntent',
          'Intent lines',
          'Dashed line showing each cleared heading or route (Modern display).',
        )}

        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="btn primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** Microphone check: a live input level, so a quiet or wrong microphone shows up before a session. Audio stays local. */
function MicTest() {
  const [level, setLevel] = useState<number | null>(null);
  const [error, setError] = useState('');
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const start = async () => {
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Float32Array(an.fftSize);
      let raf = 0;
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        setLevel(Math.sqrt(buf.reduce((s, v) => s + v * v, 0) / buf.length));
        raf = requestAnimationFrame(tick);
      };
      tick();
      stop.current = () => {
        cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
        stop.current = null;
        setLevel(null);
      };
    } catch {
      setError('No microphone, or permission was refused.');
    }
  };
  // log scale: speech is about 0.01–0.2 RMS
  const pct = level === null ? 0 : Math.max(0, Math.min(100, ((Math.log10(level) + 3) / 2.5) * 100));
  const quiet = level !== null && level < SILENT_RMS;
  return (
    <div class="form-row">
      <span>
        Microphone test
        <small>
          {level === null
            ? error || 'Speak and watch the level. Nothing is recorded or sent.'
            : quiet
              ? 'Too quiet: this would be dropped as silence. Speak up or pick another microphone.'
              : 'Good level.'}
        </small>
      </span>
      <span style="display:flex;align-items:center;gap:8px">
        {level !== null && (
          <span
            class="mic-meter"
            role="meter"
            aria-label="Microphone level"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(pct)}
          >
            <span style={{ width: `${pct}%`, background: quiet ? 'var(--amber)' : 'var(--green)' }} />
          </span>
        )}
        <button
          type="button"
          class="btn small"
          onClick={() => (stop.current ? stop.current() : void start())}
        >
          {level === null ? 'Test' : 'Stop'}
        </button>
      </span>
    </div>
  );
}

// ------------------------------------------------------------------ debrief

/** Replay map radius (NM around the airport): the tower's final and runways, or the approach airspace. */
const replayRange = (tower: boolean) => (tower ? 14 : 45);

/** The session on a small map with a timeline; each fault is a button that jumps to it. */
function Replay({ session }: { session: Session }) {
  const frames = session.replay;
  const marks = session.replayMarks;
  const [i, setI] = useState(() => {
    const first = marks[0];
    return first ? frameAt(frames, first.t) : frames.length - 1;
  });
  const [mark, setMark] = useState<number | null>(marks.length ? 0 : null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const f = frames[Math.min(i, frames.length - 1)]!;
  const t0 = frames[0]!.t;
  const t1 = frames.at(-1)!.t;
  const focus = mark === null ? '' : marks[mark]!.text;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0a0f1a';
    g.fillRect(0, 0, w, h);
    const k = Math.min(w, h) / 2 / replayRange(session.tower);
    const px = (p: { x: number; y: number }) => ({ x: w / 2 + p.x * k, y: h / 2 - p.y * k });
    g.strokeStyle = '#5a6a84';
    g.lineWidth = 2;
    for (const r of AIRPORT.runways) {
      const a = px(r.pos);
      const len = r.lengthFt / 6076;
      const b = px({
        x: r.pos.x + Math.sin(r.heading * DEG) * len,
        y: r.pos.y + Math.cos(r.heading * DEG) * len,
      });
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
    }
    // the last 30 s as a fading trail
    for (let j = Math.max(0, i - 15); j < i; j++)
      for (const a of frames[j]!.ac) {
        const p = px(a);
        g.fillStyle = `rgba(139,151,171,${(0.5 * (j - i + 16)) / 16})`;
        g.fillRect(p.x - 1, p.y - 1, 2, 2);
      }
    g.font = '10px "Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';
    g.textBaseline = 'middle';
    for (const a of f.ac) {
      const p = px(a);
      const hot = !!focus && focus.includes(a.cs);
      g.fillStyle = hot ? '#ff6b6b' : a.dep ? '#9adcff' : '#e6ebf2';
      if (a.dep) {
        g.beginPath();
        g.moveTo(p.x - 4, p.y - 3);
        g.lineTo(p.x + 4, p.y - 3);
        g.lineTo(p.x, p.y + 4);
        g.fill();
      } else g.fillRect(p.x - 3, p.y - 3, 6, 6);
      if (hot) {
        g.strokeStyle = '#ff6b6b';
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(p.x, p.y, 9, 0, Math.PI * 2);
        g.stroke();
      }
      g.fillText(`${a.cs} ${Math.round(a.alt / 100)}`, p.x + 7, p.y - 7);
    }
  }, [i, focus]);
  const jump = (m: number) => {
    setMark(m);
    setI(frameAt(frames, marks[m]!.t));
  };
  return (
    <section class="replay" aria-label="Replay">
      <h2>Replay</h2>
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Traffic at ${session.clockAt(f.t)}: ${f.ac.length} aircraft.${focus ? ' ' + focus : ''}`}
      />
      <div class="replay-time">
        <span class="mono">{session.clockAt(f.t)}</span>
        <span class="replay-track">
          {marks.map((m, j) => (
            <span
              aria-hidden="true"
              class={`replay-tick ${m.tone}`}
              style={{ left: `${((m.t - t0) / Math.max(1, t1 - t0)) * 100}%` }}
              onClick={() => jump(j)}
            />
          ))}
          <input
            type="range"
            min={0}
            max={frames.length - 1}
            value={i}
            aria-label="Replay time"
            aria-valuetext={session.clockAt(f.t)}
            onInput={(e) => {
              setI(+(e.target as HTMLInputElement).value);
              setMark(null);
            }}
          />
        </span>
      </div>
      {marks.length > 0 ? (
        <ul class="replay-marks">
          {marks.map((m, j) => (
            <li>
              <button type="button" aria-pressed={mark === j} class={m.tone} onClick={() => jump(j)}>
                <span class="mono">{session.clockAt(m.t)}</span> {m.text}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="dim">Nothing went wrong: no faults to replay.</p>
      )}
    </section>
  );
}

/** The replay frame at or just before sim time `t`. */
function frameAt(frames: readonly ReplayFrame[], t: number): number {
  let j = 0;
  while (j + 1 < frames.length && frames[j + 1]!.t <= t) j++;
  return j;
}

export function Debrief({
  session,
  onMenu,
  onAgain,
  onNext,
}: {
  session: Session;
  onMenu: () => void;
  onAgain: () => void;
  onNext?: () => void;
}) {
  const ref = useDialog();
  const s = session.stats;
  const w = weightsFor(session.mode, session.tower);
  const missed = session.log.filter((e) => e.kind === 'pilot' && e.rb === 'missed');
  const rules = Object.entries(s.rules).sort((a, b) => b[1] - a[1]);
  const pts = (n: number) => (n ? `${n > 0 ? '+' : ''}${Math.round(n)}` : '0');
  const delay: [string, string | number, number] = session.tower
    ? [
        'Average wait at the holding point',
        s.departed ? `${(s.depDelaySum / s.departed / 60).toFixed(1)} min` : '—',
        (s.depDelaySum / 10) * w.depDelayPer10s,
      ]
    : [
        'Average arrival delay',
        s.landed ? `${(s.delaySum / s.landed / 60).toFixed(1)} min` : '—',
        (s.delaySum / 10) * w.delayPer10s,
      ];
  const all: ([string, string | number, number] | false)[] = [
    ['Landings', s.landed, s.landed * w.landed],
    [session.tower ? 'Departures' : 'Departures handed off', s.departuresOut, s.departuresOut * w.departure],
    delay,
    session.tower && ['Runway incursions', s.runwayIncursions, s.runwayIncursions * w.incursion],
    !session.tower && ['Separation losses', s.separationLosses, s.separationLosses * w.separation],
    ['Wake turbulence infringements', s.wakeInfringements, s.wakeInfringements * w.wake],
    ['Missed handoffs', s.missedHandoffs, s.missedHandoffs * w.missedHandoff],
    ['Go-arounds', s.goArounds, s.goArounds * w.goAround],
    s.priorityGoArounds > 0 && [
      'Go-arounds of priority arrivals',
      s.priorityGoArounds,
      s.priorityGoArounds * w.priorityGoAround,
    ],
    !session.tower &&
      s.priorityDelaySum > 0 && [
        'Delay to priority arrivals',
        `${(s.priorityDelaySum / 60).toFixed(1)} min`,
        (s.priorityDelaySum / 10) * w.priorityDelayPer10s,
      ],
    session.tower && [
      'Go-arounds with the runway free',
      s.unnecessaryGoArounds,
      s.unnecessaryGoArounds * w.unnecessaryGoAround,
    ],
    !session.tower && ['Aircraft that left the airspace', s.leftAirspace, s.leftAirspace * w.leftAirspace],
    s.pilotRequests > 0 && [
      'Pilot requests answered',
      `${s.requestsAnswered} of ${s.pilotRequests}`,
      s.requestsIgnored * w.ignoredRequest,
    ],
    [
      'Readback errors caught',
      `${s.readbackCaught} of ${s.readbackErrors}`,
      s.readbackCaught * w.caughtReadback + (s.readbackErrors - s.readbackCaught) * w.uncaughtReadback,
    ],
    [
      'Phraseology',
      `${phraseologyPct(s)} % over ${s.transmissions} transmissions`,
      (s.phraseSum / 100) * w.phraseBonus,
    ],
  ];
  const rows = all.filter((r): r is [string, string | number, number] => !!r);
  return (
    <div class="overlay">
      <div ref={ref} class="dialog" role="dialog" aria-modal="true" aria-labelledby="debrief-title">
        <h1 id="debrief-title">
          {session.lesson ? `Lesson complete: ${session.lesson.title}` : `Debrief · ${session.scenario.name}`}
        </h1>
        {!session.lesson && (
          <>
            <table class="score">
              <tbody>
                {rows.map(([label, value, points]) => (
                  <tr>
                    <td>{label}</td>
                    <td>{value}</td>
                    <td>{pts(points)}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <b>Score</b>
                  </td>
                  <td />
                  <td>
                    <b>{session.score.toLocaleString('en')}</b>
                  </td>
                </tr>
              </tbody>
            </table>
            {session.replay.length > 1 && <Replay session={session} />}
            {missed.length > 0 && (
              <>
                <h2>Readback errors you missed</h2>
                {missed.map(
                  (e) =>
                    e.kind === 'pilot' && (
                      <p>
                        ✕ {e.callsign}: {e.detail}. The pilot said: “{e.text}”
                      </p>
                    ),
                )}
              </>
            )}
          </>
        )}
        {session.lesson && (
          <p>
            Phraseology: {phraseologyPct(s)} % over {s.transmissions} transmissions.
          </p>
        )}
        {rules.length > 0 && (
          <>
            <h2>Phraseology notes</h2>
            {rules.slice(0, 6).map(([rule, n]) => (
              <p>
                {n}× {RULE_TEXT[rule] ?? rule}
              </p>
            ))}
          </>
        )}
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" class="btn" onClick={onMenu}>
            Menu
          </button>
          <button type="button" class="btn" onClick={onAgain}>
            Play again
          </button>
          {onNext && (
            <button type="button" class="btn primary" onClick={onNext}>
              Next lesson
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ in-scope cards

export function TutorialCard({ session, onInsert }: { session: Session; onInsert: (text: string) => void }) {
  const lesson = session.lesson!;
  const step = lesson.steps[session.lessonStep];
  if (!step) return null;
  return (
    <div class="tutorial" role="status" aria-live="polite">
      <div class="panel-title" style="padding:0">
        <span>LESSON · {lesson.title.toUpperCase()}</span>
        <span>
          Step {session.lessonStep + 1} of {lesson.steps.length}
        </span>
      </div>
      <div>{step.text}</div>
      {step.say && (
        <>
          <div class="say">{step.say}</div>
          <button
            type="button"
            class="btn small"
            style="align-self:flex-start"
            onClick={() => onInsert(step.say!)}
          >
            Type it for me
          </button>
        </>
      )}
      <div class="dim" style="font-size:11.5px">
        {step.say ? 'Send it (Enter), then watch the aircraft. ' : ''}The next step appears by itself once
        it's done.
      </div>
    </div>
  );
}

/** Beginner command help: example phrases for the selected aircraft. */
/** Approach example phrases for the aircraft's state. */
/** Tower example phrases for the aircraft's state, in the standard form the feedback expects. */
export function towerTips(session: Session, ac: Readonly<Aircraft>): string[] {
  const ctx = session.parseContext(false);
  const say = (...cmds: Command[]) => canonicalTransmission(ac.callsign, cmds, ctx);
  const { landing, departure } = AIRPORT.config;
  // the middle exit: a sensible turn-off for a typical airliner (V3 on 18R)
  const exits = runwayById(AIRPORT, landing).exits ?? [];
  const mid = exits[Math.floor(exits.length / 2)];
  const vacate: Command = mid
    ? { type: 'vacate', exit: mid.name, side: mid.side === 'L' ? 'left' : 'right' }
    : { type: 'vacate' };
  const n = ac.nav;
  if (ac.kind === 'arrival') {
    if (isOnGround(ac))
      return [
        say(vacate, { type: 'handoff', to: 'ground' }),
        say({ type: 'expediteVacate' }),
        say({ type: 'handoff', to: 'ground' }),
      ];
    if (!ac.landClear)
      return [
        say({ type: 'land', runway: landing }),
        say({ type: 'continueApproach' }),
        say({ type: 'goAround' }),
      ];
    return [say(vacate, { type: 'handoff', to: 'ground' }), say({ type: 'goAround' })];
  }
  if (n.mode === 'holding' || (n.mode === 'taxi' && n.then === 'hold')) {
    // another departure on the runway: line up behind it (conditional), not onto it
    const ahead = session.sim.aircraft.find(
      (o) => o !== ac && o.kind === 'departure' && (o.nav.mode === 'lineup' || o.nav.mode === 'takeoff'),
    );
    if (ahead)
      return [
        say({
          type: 'lineUp',
          runway: departure,
          behind: { traffic: 'departing', desc: typeName(ahead.type) },
        }),
        say({ type: 'lineUp', runway: departure }),
      ];
    return [say({ type: 'lineUp', runway: departure }), say({ type: 'takeoff', runway: departure })];
  }
  if (n.mode === 'lineup' || n.mode === 'taxi')
    return [
      say({ type: 'takeoff', runway: departure }),
      say({ type: 'takeoff', runway: departure, immediate: true }),
      say({ type: 'cancelTakeoff' }),
    ];
  if (n.mode === 'takeoff') return [say({ type: 'cancelTakeoff' })];
  return [say({ type: 'handoff', to: 'departure' })];
}

export function HelpCard({ session, onInsert }: { session: Session; onInsert: (text: string) => void }) {
  const ac = session.selected;
  if (!ac || ac.comms !== session.mine) {
    return (
      <div class="help">
        <b>Command help</b>
        <span class="dim">
          Click an aircraft or a strip to see example phrases. Aircraft marked “calling” are waiting for you
          to answer.
        </span>
      </div>
    );
  }
  let why: string | undefined;
  let tips: string[];
  if (session.tower) tips = towerTips(session, ac);
  else {
    const ctx = session.parseContext(false);
    const next = approachAdvice(ac, session.sim.env.landing, {
      contacted: session.wasContacted(ac.callsign),
      qnh: session.sim.qnh,
      airport: AIRPORT,
    });
    why = next.why;
    tips = next.say.map((cmds) => canonicalTransmission(ac.callsign, cmds, ctx));
  }
  return (
    <div class="help">
      <b>{why ? `Next for ${ac.callsign}` : 'Try saying'}</b>
      {why && <span>{why}</span>}
      {tips.slice(0, 4).map((t) => (
        <button type="button" onClick={() => onInsert(t)}>
          {t}
        </button>
      ))}
    </div>
  );
}
