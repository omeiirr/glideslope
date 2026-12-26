import {
  RAIN_VIS_M,
  Rng,
  Sim,
  TICK,
  dist,
  isOnGround,
  norm360,
  runwayFrame,
  topLevel,
  transitionLevel,
  type Aircraft,
  type Command,
  type SimEvent,
} from '../core';
import {
  parse,
  type AcContext,
  type Issue,
  type ParseContext,
  type ParseResult,
} from '../phraseology/parser';
import {
  canonicalTransmission,
  checkIn,
  chip,
  readback,
  towerCheckIn,
  type Phrase,
} from '../phraseology/phrases';
import { corruptReadback } from '../phraseology/readbackError';
import { spokenCallsign } from '../phraseology/callsign';
import { Frequency, type Transmission } from '../radio/frequency';
import { AIRPORT } from './airport';
import type { Scenario } from './scenarios';
import { emptyStats, phraseScore, totalScore, type Stats } from './scoring';
import type { Settings } from './settings';
import { LESSONS, type Lesson } from './tutorials';

export type LogEntry =
  | {
      kind: 'you';
      id: number;
      time: number;
      text: string;
      callsign: string | null;
      chips: string[];
      issues: Issue[];
      understood: boolean;
      confidence: number;
      /** Canonical ICAO wording, shown when the phrasing was non-standard. */
      expected?: string;
      score: number;
    }
  | {
      kind: 'pilot';
      id: number;
      time: number;
      callsign: string;
      text: string;
      speech: string;
      /** Readback state. 'hidden' errors look like a normal readback until caught or revealed in the debrief. */
      rb?: 'ok' | 'hidden' | 'caught' | 'missed';
      detail?: string;
    }
  | { kind: 'system'; id: number; time: number; text: string; tone: 'info' | 'good' | 'warn' | 'bad' };

export interface ReplayFrame {
  t: number;
  ac: { id: number; cs: string; x: number; y: number; alt: number; dep: boolean }[];
}
/** A moment the debrief replay can jump to. */
export interface ReplayMark {
  t: number;
  text: string;
  tone: 'warn' | 'bad';
}

interface PendingError {
  entryId: number;
  callsign: string;
  correct: Command[];
  index: number;
  /** Sim time after which the error counts as uncaught. */
  deadline: number;
}

/** Clock at the start, by the scenario's time of day (an autumn evening at Schiphol for dusk and night). */
const START_UTC = { day: 14 * 3600, dusk: 16.5 * 3600, night: 21 * 3600 };
/** Visibility shown as "10 km+" (and no fog beyond the usual haze in the tower view). */
export const CLEAR_VIS = 10000;
/** As on a weather report: "10 km+", "3 km", "600 m". */
export const visibilityText = (m: number) =>
  m >= CLEAR_VIS
    ? '10 km+'
    : m >= 5000
      ? `${Math.round(m / 1000)} km`
      : m >= 1500
        ? `${(m / 1000).toFixed(1).replace(/\.0$/, '')} km`
        : `${m} m`;
/** Cloud as on a weather report: "BKN025", "OVC004"; "no ceiling" without a base. */
export const cloudText = (ft: number | null) =>
  ft === null
    ? 'no ceiling'
    : `${ft >= 2000 ? 'BKN' : 'OVC'}${String(Math.round(ft / 100)).padStart(3, '0')}`;
const LESSON_END_PAUSE_MS = 1500;

/** One game: the sim, the radio, the log and the score. The UI reads it and calls its methods. */
/** Tower: a departure still on the Tower frequency at this height above the field is a late handoff. */
const LATE_DEP_HANDOFF_FT = 2000;

/** A pilot request left this long without an answer counts as ignored (Pro). */
const REQUEST_S = 90;
/** Readback drill: about one readback in three has a wrong value. */
export const DRILL_ERROR_RATE = 0.3;

export class Session {
  readonly sim: Sim;
  /** The player is Schiphol Tower (tower scenarios), else Schiphol Approach. */
  readonly tower: boolean;
  /** The player's frequency, as aircraft comms. */
  readonly mine: Aircraft['comms'];
  readonly radio = new Frequency();
  readonly mode: 'beginner' | 'pro';
  readonly lesson?: Lesson;
  stats: Stats = emptyStats();
  log: LogEntry[] = [];
  /** Debrief replay: every aircraft's position every 2 s of sim time (NM, ft). */
  replay: ReplayFrame[] = [];
  selectedId: number | null = null;
  /** Aircraft whose callsign was just recognised from speech (scope highlight). */
  heardId: number | null = null;
  paused = false;
  speed = 1;
  finished = false;
  lessonStep = 0;
  /** Prevailing visibility (m); the scenario's, or the player's choice in scenarios without one. */
  visibilityM: number;
  /** Cloud base (ft above the field) or null for none; the scenario's, or the player's choice. */
  ceilingFt: number | null;
  /** Bumps on every change the panels should re-render for. */
  version = 0;
  private acc = 0;
  /** Real time (ms) since the frequency went quiet after the last lesson step. */
  private quietSince: number | null = null;
  private nextEntry = 1;
  private rng: Rng;
  private pendingErrors: PendingError[] = [];
  private lastSaid = new Map<string, Phrase>();
  private contacted = new Set<string>();
  private spawnsLeft: NonNullable<Scenario['spawns']>;
  private requested = new Set<number>();
  private listeners = new Set<() => void>();

  constructor(
    readonly scenario: Scenario,
    public settings: Settings,
  ) {
    this.mode = scenario.mode;
    this.tower = scenario.view === 'tower';
    this.mine = this.tower ? 'tower' : 'app';
    const seed = scenario.seed || Date.now() & 0xffff;
    this.sim = new Sim(AIRPORT, {
      seed,
      traffic: scenario.traffic,
      strictIls: this.mode === 'pro',
      wind: scenario.wind,
      qnh: scenario.qnh,
      tower: this.tower,
    });
    this.rng = new Rng(seed ^ 0x5eed);
    // weather and pilot requests draw from their own stream, so they don't shift readback errors and the rest
    this.events = new Rng(seed ^ 0x77e7);
    const free = !this.tower && !scenario.lesson && !scenario.drill;
    // changing weather in radar free play and the Pro scenarios: lessons and drills keep theirs
    if (free) this.nextWeatherAt = (8 + this.events.next() * 6) * 60;
    if (free && this.mode === 'pro') this.nextRequestAt = 150 + this.events.next() * 150;
    this.radio.blocking = this.mode === 'pro';
    this.visibilityM = scenario.visibilityM ?? CLEAR_VIS;
    this.sim.setWet(this.visibilityM < RAIN_VIS_M);
    this.ceilingFt = scenario.ceilingFt ?? null;
    this.spawnsLeft = [...(scenario.spawns ?? [])].sort((a, b) => a.at - b.at);
    this.lesson = scenario.lesson ? LESSONS[scenario.lesson] : undefined;
    this.spawnDue();
    if (this.lesson) this.selectedId = this.sim.aircraft[0]?.id ?? null;
  }

  // ------------------------------------------------------------ plumbing

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  /** The player's visibility choice (tower view); only in scenarios that don't set their own weather. */
  setVisibility(m: number) {
    if (this.weatherFixed) return;
    this.visibilityM = m;
    this.sim.setWet(m < RAIN_VIS_M);
    this.changed();
  }
  /** Scenarios that set their own weather keep it. */
  get weatherFixed() {
    return this.scenario.visibilityM !== undefined || this.scenario.ceilingFt !== undefined;
  }
  /** The player's cloud base choice (tower view). */
  setCeiling(ft: number | null) {
    if (this.weatherFixed) return;
    this.ceilingFt = ft;
    this.changed();
  }
  private changed() {
    this.version++;
    for (const fn of this.listeners) fn();
  }
  get clock(): string {
    return this.clockAt(this.sim.time);
  }
  /** UTC time of day at a sim time, hh:mm:ss. */
  clockAt(simTime: number): string {
    const t = Math.floor(START_UTC[this.scenario.timeOfDay ?? 'day'] + simTime);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(Math.floor(t / 3600) % 24)}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}`;
  }
  get score(): number {
    return totalScore(this.stats, this.mode, this.tower);
  }
  get remainingSec(): number | null {
    return this.scenario.durationMin ? Math.max(0, this.scenario.durationMin * 60 - this.sim.time) : null;
  }
  /** The player's station: name and frequency. */
  get station() {
    return this.tower ? AIRPORT.frequencies.tower : AIRPORT.frequencies.approach;
  }
  /** Where the player hands aircraft on to: Ground and Departure in the tower, Tower and Radar at Approach. */
  get handoffs() {
    const f = AIRPORT.frequencies;
    return (this.tower ? [f.ground, f.departure] : [f.tower, f.radar]).map((x) => ({
      ...x,
      short: x.name.replace(/^\S+ /, ''), // "Schiphol Ground" → "Ground"
    }));
  }
  get selected(): Readonly<Aircraft> | undefined {
    return this.selectedId === null ? undefined : this.sim.byId(this.selectedId);
  }
  select(id: number | null) {
    this.selectedId = id;
    this.changed();
  }
  /** Aircraft with a 3 NM ring on the scope (display only). */
  readonly halos = new Set<number>();
  toggleHalo(id: number) {
    if (!this.halos.delete(id)) this.halos.add(id);
    this.changed();
  }
  setPaused(p: boolean) {
    this.paused = p;
    this.changed();
  }
  setSpeed(s: number) {
    this.speed = s;
    this.changed();
  }
  /** The player has spoken to this aircraft at least once. */
  wasContacted(callsign: string): boolean {
    return this.contacted.has(callsign);
  }

  private add(entry: LogEntry): LogEntry {
    this.log.push(entry);
    if (this.log.length > 300) this.log.shift();
    this.changed();
    return entry;
  }
  /** What went wrong, in order, for the debrief replay: warnings, faults and readback errors not caught. */
  get replayMarks(): ReplayMark[] {
    return this.log.flatMap((e): ReplayMark[] =>
      e.kind === 'system' && (e.tone === 'warn' || e.tone === 'bad')
        ? [{ t: e.time, text: e.text, tone: e.tone }]
        : e.kind === 'pilot' && e.rb === 'missed'
          ? [
              {
                t: e.time,
                text: `Readback error missed: ${e.callsign}, ${e.detail ?? 'wrong value'}.`,
                tone: 'bad',
              },
            ]
          : [],
    );
  }

  private system(text: string, tone: 'info' | 'good' | 'warn' | 'bad' = 'info') {
    this.add({ kind: 'system', id: this.nextEntry++, time: this.sim.time, text, tone });
  }

  // ------------------------------------------------------------ main loop

  private lastFrame: number | null = null;
  /**
   * Advance to an animation-frame timestamp. Every view calls this from its own frame loop;
   * only the first call in a frame moves time, so two views never run the sim at double speed.
   */
  frame(now: number) {
    const dt = this.lastFrame === null ? 0 : now - this.lastFrame;
    this.lastFrame = now;
    if (dt > 0) this.update(dt);
  }

  /** Advance by real elapsed milliseconds. */
  update(realMs: number) {
    this.radio.update();
    if (this.paused || this.finished) return;
    this.acc += (Math.min(realMs, 250) / 1000) * this.speed;
    let steps = 0;
    while (this.acc >= TICK && steps++ < 64) {
      this.acc -= TICK;
      this.spawnDue();
      for (const e of this.sim.step()) {
        this.onEvent(e);
        for (const l of this.eventListeners) l(e);
      }
      if (Math.round(this.sim.time / TICK) % 4 === 0) this.housekeeping();
    }
    if (steps) this.changed();
  }

  /** Fraction of a tick elapsed since the last step, for smooth rendering. */
  get tickFraction(): number {
    return this.paused ? 0 : this.acc / TICK;
  }

  private spawnDue() {
    while (this.spawnsLeft.length && this.spawnsLeft[0]!.at <= this.sim.time) {
      const { at: _at, ...spec } = this.spawnsLeft.shift()!;
      const ac = this.sim.spawn(spec);
      // tower mode: aircraft "on frequency" are with the stand-in Approach, and call Tower themselves
      if (spec.onFrequency && !this.tower) this.contacted.add(ac.callsign);
    }
  }

  /** Sim time of the next ATIS update (new QNH and wind). */
  private nextWeatherAt = Infinity;
  private events: Rng;
  /** Pro: pilot requests waiting for an answer, by callsign. */
  private requests = new Map<string, { kind: 'higher' | 'lower' | 'direct'; fix?: string; at: number }>();
  private nextRequestAt = Infinity;

  /**
   * Pro: now and then a pilot asks for something: a departure that has levelled off for higher, a vectored
   * departure for direct to its exit fix, an arrival still high and far out for descent.
   */
  private pilotRequest() {
    const sim = this.sim;
    if (this.radio.current || this.radio.waiting) {
      this.nextRequestAt = sim.time + 20;
      return;
    }
    this.nextRequestAt = sim.time + 180 + this.events.next() * 120;
    type Ask = { ac: Readonly<Aircraft>; kind: 'higher' | 'lower' | 'direct'; fix?: string };
    const asks = sim.aircraft.flatMap((ac): Ask[] => {
      if (ac.comms !== 'app' || !this.contacted.has(ac.callsign) || this.requests.has(ac.callsign)) return [];
      if (ac.kind === 'departure' && !isOnGround(ac)) {
        if (ac.nav.mode === 'heading') return [{ ac, kind: 'direct', fix: ac.route }];
        if (ac.tgtAlt < topLevel(AIRPORT).altitude && ac.alt >= ac.tgtAlt - 300)
          return [{ ac, kind: 'higher' }];
      }
      return [];
    });
    const a = asks[Math.floor(this.events.next() * asks.length)];
    if (a) this.ask(a.ac.callsign, a.kind, a.fix);
  }

  /** A pilot asks for something; it waits REQUEST_S for an answer. */
  private ask(cs: string, kind: 'higher' | 'lower' | 'direct', fix?: string) {
    const sim = this.sim;
    const what = { higher: 'request higher', lower: 'request descent', direct: `request direct ${fix}` }[
      kind
    ];
    const said = fix ? what.replace(fix, fix[0] + fix.slice(1).toLowerCase()) : what;
    this.requests.set(cs, { kind, fix, at: sim.time });
    this.stats.pilotRequests++;
    this.pilotSays(cs, { text: `${cs}, ${what}`, speech: `${this.spoken(cs)}, ${said}` }, 0);
  }

  /** A new ATIS: the QNH moves by 1–2 hPa (7 times in 10), the wind veers or backs up to 25° and changes speed. */
  private changeWeather() {
    const r = () => this.events.next();
    const sim = this.sim;
    const tl = transitionLevel(AIRPORT, sim.qnh);
    const dq = r() < 0.7 ? (r() < 0.5 ? -1 : 1) * (r() < 0.6 ? 1 : 2) : 0;
    const w = sim.env.wind;
    const dir = norm360(Math.round((w.dir + (r() - 0.5) * 50) / 10) * 10) || 360;
    const speed = Math.min(25, Math.max(3, Math.round(w.speed + (r() - 0.5) * 10)));
    sim.updateWeather({ qnh: sim.qnh + dq, wind: { dir, speed } });
    const tl2 = transitionLevel(AIRPORT, sim.qnh);
    const wind = `wind ${String(dir).padStart(3, '0')}/${speed}`;
    this.system(
      dq
        ? `New ATIS, information ${sim.atis}: QNH ${sim.qnh}${tl2 !== tl ? `, transition level FL${String(tl2).padStart(3, '0')}` : ''}, ${wind}. Give the new QNH with the next clearance to an altitude, and to aircraft already at or below ${AIRPORT.transitionAltitudeFt} ft (“QNH ${sim.qnh}”).`
        : `New ATIS, information ${sim.atis}: QNH ${sim.qnh} unchanged, ${wind}.`,
    );
    this.nextWeatherAt = sim.time + (12 + r() * 8) * 60;
  }

  private housekeeping() {
    const sim = this.sim;
    this.replay.push({
      t: sim.time,
      ac: sim.aircraft.map((a) => ({
        id: a.id,
        cs: a.callsign,
        x: a.pos.x,
        y: a.pos.y,
        alt: a.alt,
        dep: a.kind === 'departure',
      })),
    });
    if (sim.time >= this.nextWeatherAt) this.changeWeather();
    if (sim.time >= this.nextRequestAt) this.pilotRequest();
    for (const [cs, q] of this.requests) {
      const ac = sim.byCallsign(cs);
      if (ac?.comms === 'app' && sim.time - q.at < REQUEST_S) continue;
      this.requests.delete(cs);
      // handed off or gone: the request no longer matters
      if (ac?.comms === 'app') this.stats.requestsIgnored++;
    }
    // Uncaught readback errors
    for (const p of this.pendingErrors.filter((x) => sim.time > x.deadline)) {
      this.pendingErrors = this.pendingErrors.filter((x) => x !== p);
      const entry = this.log.find((e) => e.id === p.entryId);
      if (entry?.kind === 'pilot') {
        entry.rb = 'missed';
        // the drill says so at once (in both displays); elsewhere the debrief reveals it
        if (this.scenario.drill) this.system(`Missed readback error, ${p.callsign}: ${entry.detail}.`, 'bad');
      }
    }
    if (this.tower) this.towerHousekeeping();
    for (const ac of sim.aircraft) {
      // tower mode: aircraft with Approach are the stand-in Approach's (in the sim)
      if (ac.comms !== 'app' || this.tower) continue;
      if (this.mode === 'beginner') {
        // Beginner: handoffs happen automatically.
        if (ac.kind === 'arrival' && ac.locEstablished && runwayFrame(ac.pos, sim.env.landing).along < 8) {
          sim.command(ac.callsign, [{ type: 'handoff', to: 'tower' }]);
          this.system(`${ac.callsign} handed to Tower automatically (Beginner).`, 'good');
        } else if (ac.kind === 'departure' && ac.alt >= AIRPORT.departures.initialClimbFt - 500) {
          sim.command(ac.callsign, [{ type: 'handoff', to: 'radar' }]);
          this.system(
            `${ac.callsign} handed to ${AIRPORT.frequencies.radar.name} automatically (Beginner).`,
            'good',
          );
        }
      } else if (
        // Pro: a pilot kept high close in asks for descent, once.
        ac.kind === 'arrival' &&
        !this.requested.has(ac.id) &&
        ac.alt >= 6000 &&
        ac.tgtAlt >= 6000 &&
        ac.nav.mode !== 'hold' &&
        dist(ac.pos, { x: 0, y: 0 }) < 18 &&
        this.rng.next() < 0.05
      ) {
        this.requested.add(ac.id);
        this.ask(ac.callsign, 'lower');
      }
    }
    if (
      this.lesson &&
      this.lessonStep < this.lesson.steps.length &&
      this.lesson.steps[this.lessonStep]!.done(this)
    ) {
      this.lessonStep++;
      this.changed();
    }
    // Lesson complete: let the last readback play out, then a short pause, before the debrief.
    if (this.lesson && this.lessonStep >= this.lesson.steps.length) {
      const now = performance.now();
      if (this.radio.current || this.radio.waiting) this.quietSince = null;
      else if (this.quietSince === null) this.quietSince = now;
      else if (now - this.quietSince >= LESSON_END_PAUSE_MS) this.finish();
    }
    const left = this.remainingSec;
    if (left !== null && left <= 0) this.finish();
  }

  /** Tower: handoffs the player is late with (Pro: penalty) or doesn't have to make (Beginner). */
  private towerHousekeeping() {
    const sim = this.sim;
    for (const ac of sim.aircraft) {
      if (ac.comms !== 'tower') continue;
      if (ac.kind === 'departure' && !isOnGround(ac) && ac.alt >= AIRPORT.elevationFt + LATE_DEP_HANDOFF_FT) {
        sim.command(ac.callsign, [{ type: 'handoff', to: 'departure' }]);
        this.stats.departuresOut++;
        if (this.mode === 'pro') {
          this.stats.missedHandoffs++;
          this.system(`${ac.callsign} passed 2000 ft without a handoff to Departure.`, 'warn');
        } else this.system(`${ac.callsign} handed to Departure automatically (Beginner).`, 'good');
      } else if (this.mode === 'beginner' && ac.nav.mode === 'taxi' && ac.nav.then === 'vacate') {
        sim.command(ac.callsign, [{ type: 'handoff', to: 'ground' }]);
        this.system(`${ac.callsign} handed to Ground automatically (Beginner).`, 'good');
      }
    }
  }

  /**
   * Beginner safety net: a landing or take-off clearance onto a runway someone else is on, before it is sent.
   * Text, not colour: shown in the PTT bar.
   */
  warning(r: ParseResult): string | null {
    if (!this.tower || this.mode !== 'beginner' || !r.callsign) return null;
    for (const c of r.commands) {
      if (c.type !== 'land' && c.type !== 'takeoff') continue;
      // a half-said or misheard runway ("runway 1…") is no runway at all yet
      if (c.runway !== this.sim.env.landing.id && c.runway !== this.sim.env.departure.id) continue;
      const other = this.sim.runwayOccupants(c.runway).find((a) => a.callsign !== r.callsign);
      if (other) return `${other.callsign} is still on runway ${c.runway}`;
    }
    return null;
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    for (const p of this.pendingErrors) {
      const entry = this.log.find((e) => e.id === p.entryId);
      if (entry?.kind === 'pilot') entry.rb = 'missed';
    }
    this.pendingErrors = [];
    this.radio.reset();
    this.changed();
  }

  private eventListeners: ((e: SimEvent) => void)[] = [];
  /** Hear every sim event after the session has handled it (sounds); returns the unsubscribe. */
  listen(fn: (e: SimEvent) => void): () => void {
    this.eventListeners.push(fn);
    return () => (this.eventListeners = this.eventListeners.filter((l) => l !== fn));
  }

  private spoken(cs: string) {
    return spokenCallsign(cs, AIRPORT.airlines);
  }

  private onEvent(e: SimEvent) {
    const s = this.stats;
    switch (e.type) {
      case 'spawned':
        break;
      case 'checkIn':
        // tower: Approach has already been told, and passes it on before the pilot calls
        if (this.tower && e.ac.priority)
          this.system(
            `Approach (landline): ${e.ac.callsign} ${e.ac.priority === 'medical' ? 'is PAN PAN, medical emergency on board' : 'has declared minimum fuel'}, priority landing please.`,
            'warn',
          );
        this.pilotSays(e.ac.callsign, this.tower ? towerCheckIn(e.ac, this.sim) : checkIn(e.ac, this.sim), 0);
        break;
      case 'established':
        if (this.mode === 'beginner')
          this.system(`${e.ac.callsign} is established on the localizer.`, 'good');
        break;
      case 'landed': {
        s.landed++;
        // tower: arrival delay is the stand-in Approach's; holding-point delay is counted instead
        if (!this.tower) {
          const delay = Math.max(0, this.sim.time - e.ac.spawnTime - this.nominalTime(e.ac));
          s.delaySum += delay;
          if (e.ac.priority) s.priorityDelaySum += delay;
        }
        if (!e.handedOff && this.mode === 'pro' && !this.tower) {
          s.missedHandoffs++;
          this.system(`${e.ac.callsign} landed without being handed to Tower.`, 'warn');
        } else this.system(`${e.ac.callsign} landed.`, 'good');
        break;
      }
      case 'vacated':
        this.gone(e.ac);
        if (this.tower && this.mode === 'pro' && e.ac.comms !== 'ground') {
          s.missedHandoffs++;
          this.system(`${e.ac.callsign} vacated without being sent to Ground.`, 'warn');
        }
        break;
      case 'removed':
        this.gone(e.ac);
        // a go-around comes back later under the same callsign and calls in again
        this.contacted.delete(e.ac.callsign);
        this.lastSaid.delete(e.ac.callsign);
        this.pendingErrors = this.pendingErrors.filter((p) => p.callsign !== e.ac.callsign);
        break;
      case 'incursion': {
        s.runwayIncursions++;
        const rwy = e.what === 'landing' ? this.sim.env.landing.id : this.sim.env.departure.id;
        this.system(
          e.what === 'landing'
            ? `Runway incursion: ${e.ac.callsign} was cleared to land with ${e.other.callsign} still on runway ${rwy}. It went around.`
            : `Runway incursion: ${e.ac.callsign} started its take-off roll with ${e.other.callsign} still on runway ${rwy}.`,
          'bad',
        );
        break;
      }
      case 'takeoff':
        s.departed++;
        s.depDelaySum += e.waited;
        break;
      case 'wakeDeparture':
        s.wakeInfringements++;
        this.system(
          `Wake turbulence: ${e.b.callsign} lifted off ${Math.round(e.gap)} s after ${e.a.callsign} (${e.a.type}); ${e.required / 60} min required.`,
          'warn',
        );
        break;
      case 'goAround':
        s.goArounds++;
        if (e.ac.priority) {
          s.priorityGoArounds++;
          this.system(`${e.ac.callsign} had priority and went around.`, 'bad');
        }
        // Approach: the Tower coordinates a missed approach on the landline before the pilot calls back
        if (!this.tower && e.ac.kind === 'arrival')
          this.system(
            `Tower (landline): ${e.ac.callsign} going around, runway heading, ${AIRPORT.missedApproachAltFt} feet.`,
          );
        this.pilotSays(
          e.ac.callsign,
          { text: `Going around, ${e.ac.callsign}`, speech: `Going around, ${this.spoken(e.ac.callsign)}` },
          400,
        );
        if (e.reason === 'unstable')
          this.system(`${e.ac.callsign} went around: approach not stable.`, 'warn');
        else if (e.reason === 'noClearance')
          this.system(`${e.ac.callsign} went around: no landing clearance.`, 'bad');
        // runwayOccupied: the incursion message explains it
        break;
      case 'leftAirspace':
        this.gone(e.ac);
        if (e.ac.kind === 'departure') {
          if (e.handedOff) s.departuresOut++;
          else {
            s.missedHandoffs++;
            this.system(`${e.ac.callsign} left your airspace without a handoff.`, 'warn');
          }
        } else {
          s.leftAirspace++;
          this.system(`${e.ac.callsign} left your airspace.`, 'bad');
        }
        break;
      case 'conflict':
        if (e.kind === 'loss') {
          s.separationLosses++;
          this.system(
            `Separation lost: ${e.a.callsign} / ${e.b.callsign}${this.mode === 'beginner' ? ' (no penalty in Beginner)' : ''}.`,
            'bad',
          );
        } else {
          s.wakeInfringements++;
          this.system(
            `Wake turbulence spacing: ${e.a.callsign} / ${e.b.callsign}${this.mode === 'beginner' ? ' (no penalty in Beginner)' : ''}.`,
            'warn',
          );
        }
        break;
    }
  }

  private gone(ac: Aircraft) {
    this.radio.drop(ac.callsign);
    if (this.selectedId === ac.id) this.selectedId = null;
    if (this.heardId === ac.id) this.heardId = null;
  }

  /** Rough unimpeded flying time from spawn to touchdown, for the delay statistic. */
  private nominalTime(ac: Aircraft): number {
    if (ac.kind !== 'arrival') return 0;
    const iaf = AIRPORT.fixes[AIRPORT.stars.find((s) => s.id === ac.route)?.iaf ?? '']!;
    if (!iaf) return 0;
    const nm = 12 + dist(iaf, this.sim.env.landing.pos) + 6;
    return (nm / 215) * 3600;
  }

  // ------------------------------------------------------------ radio

  private pilotSays(
    callsign: string,
    p: Phrase,
    delayMs: number,
    extra: {
      rb?: 'ok' | 'hidden';
      detail?: string;
      onStart?: () => void;
      onLogged?: (id: number) => void;
    } = {},
  ) {
    const t: Transmission = {
      from: callsign,
      text: p.text,
      speech: p.speech,
      onStart: () => {
        extra.onStart?.();
        this.lastSaid.set(callsign, p);
        const entry = this.add({
          kind: 'pilot',
          id: this.nextEntry++,
          time: this.sim.time,
          callsign,
          text: p.text,
          speech: p.speech,
          rb: extra.rb,
          detail: extra.detail,
        });
        extra.onLogged?.(entry.id);
      },
      onEnd: (blocked) => {
        if (blocked) this.system(`You talked over ${callsign}: transmission blocked.`, 'warn');
        this.changed();
      },
    };
    this.radio.enqueue(t, delayMs);
  }

  parseContext(defaultToSelected: boolean): ParseContext {
    const aircraft: AcContext[] = this.sim.aircraft
      .filter((a) => a.comms === this.mine)
      .map((a) => ({
        callsign: a.callsign,
        alt: a.alt,
        hdg: a.hdg,
        ias: a.ias,
        qnhGiven: a.qnhGiven,
        tgtAlt: a.tgtAlt,
      }));
    const sel = this.selected;
    return {
      airport: AIRPORT,
      qnh: this.sim.qnh,
      aircraft,
      defaultCallsign: defaultToSelected && sel?.comms === this.mine ? sel.callsign : undefined,
      role: this.tower ? 'tower' : 'approach',
      wind: this.sim.env.wind,
    };
  }

  /** Live transcript while the player is still talking: highlight the aircraft as soon as its callsign is clear. */
  hear(partial: string): ParseResult {
    const r = parse(partial, this.parseContext(false));
    const id = r.callsign ? (this.sim.byCallsign(r.callsign)?.id ?? null) : null;
    if (id !== this.heardId) {
      this.heardId = id;
      this.changed();
    }
    return r;
  }

  /** Player keys / releases the mic (voice). Typed commands call transmit() directly. */
  keyDown() {
    this.radio.keyDown();
    this.changed();
  }
  keyUp(): boolean {
    const blocked = this.radio.keyUp();
    this.changed();
    return blocked;
  }

  /** The player's complete transmission, from voice or keyboard. */
  transmit(text: string, source: 'voice' | 'typed', blocked = false): ParseResult | null {
    if (this.finished || !text.trim()) return null;
    if (source === 'typed') {
      // Typing is an instant key-down / key-up on the frequency.
      this.radio.keyDown();
      blocked = this.radio.keyUp();
    }
    const ctx = this.parseContext(source === 'typed');
    const r = parse(text, ctx);
    this.heardId = null;
    const s = this.stats;

    if (blocked) {
      this.add({
        kind: 'you',
        id: this.nextEntry++,
        time: this.sim.time,
        text,
        callsign: r.callsign,
        chips: [],
        issues: [],
        understood: false,
        confidence: r.confidence,
        score: 0,
      });
      this.system('Blocked: you transmitted while a pilot was talking. Say again.', 'warn');
      return r;
    }

    const understood = !!r.callsign && (r.commands.length > 0 || r.negative);
    const sc = phraseScore(r.issues);
    s.transmissions++;
    s.phraseSum += sc;
    if (!understood) s.notUnderstood++;
    for (const i of r.issues) if (i.rule !== 'unknown-words') s.rules[i.rule] = (s.rules[i.rule] ?? 0) + 1;
    const nonStandard = understood && r.issues.some((i) => i.rule !== 'unknown-words');
    this.add({
      kind: 'you',
      id: this.nextEntry++,
      time: this.sim.time,
      text,
      callsign: r.callsign,
      chips: r.commands.map(chip),
      issues: r.issues,
      understood,
      confidence: r.confidence,
      expected: nonStandard && r.callsign ? canonicalTransmission(r.callsign, r.commands, ctx) : undefined,
      score: sc,
    });

    if (!r.callsign) {
      // Somebody answers, as on a real frequency.
      const anyone = ctx.aircraft[Math.floor(this.rng.next() * ctx.aircraft.length)];
      if (anyone) {
        const station = this.station.name;
        this.pilotSays(
          anyone.callsign,
          { text: `Station calling ${station}, say again?`, speech: `Station calling ${station}, say again` },
          700,
        );
      }
      return r;
    }
    const cs = r.callsign;
    this.contacted.add(cs);
    const ac = this.sim.byCallsign(cs)!;
    this.selectedId = ac.id;
    const acCtx = ctx.aircraft.find((a) => a.callsign === cs);

    if (!r.commands.length && !r.negative) {
      this.pilotSays(cs, { text: `Say again, ${cs}`, speech: `Say again, ${this.spoken(cs)}` }, 700);
      return r;
    }

    // Catching a readback error: "negative", or repeating the instruction that was read back wrong.
    const pending = this.pendingErrors.find((p) => p.callsign === cs);
    if (pending) {
      const fixed = pending.correct[pending.index]!;
      const repeats = r.commands.some(
        (c) => JSON.stringify(c) === JSON.stringify(fixed) || (c.type === fixed.type && sameValue(c, fixed)),
      );
      if (r.negative || repeats) {
        this.pendingErrors = this.pendingErrors.filter((p) => p !== pending);
        s.readbackCaught++;
        const entry = this.log.find((e) => e.id === pending.entryId);
        if (entry?.kind === 'pilot') entry.rb = 'caught';
        if (!repeats) r.commands.push(fixed);
      }
    } else if (r.negative && !r.commands.length && this.requests.has(cs)) {
      // "unable" / "negative" to a request: refused, and that is an answer too
      this.requests.delete(cs);
      s.requestsAnswered++;
      this.pilotSays(cs, { text: `Roger, ${cs}`, speech: `Roger, ${this.spoken(cs)}` }, 700);
      return r;
    } else if (r.negative && !r.commands.length) {
      this.pilotSays(cs, { text: `Say again, ${cs}`, speech: `Say again, ${this.spoken(cs)}` }, 700);
      return r;
    }

    if (r.commands.some((c) => c.type === 'sayAgain')) {
      const last = this.lastSaid.get(cs);
      if (last)
        this.pilotSays(cs, { text: `I say again: ${last.text}`, speech: `I say again, ${last.speech}` }, 700);
      r.commands = r.commands.filter((c) => c.type !== 'sayAgain');
      if (!r.commands.length) return r;
    }

    // Pilot checks what they can do, reads back, and starts flying it as they speak.
    const refusals = r.commands.map((c) => {
      const v = this.sim.validate(cs, c);
      return v.ok ? undefined : v.reason;
    });
    const accepted = r.commands.filter((_, i) => !refusals[i]);
    const req = this.requests.get(cs);
    if (
      req &&
      accepted.some((c) =>
        req.kind === 'direct'
          ? c.type === 'direct'
          : c.type === 'altitude' &&
            (req.kind === 'higher' ? c.altitude > ac.alt + 100 : c.altitude < ac.alt - 100),
      )
    ) {
      this.requests.delete(cs);
      s.requestsAnswered++;
    }
    let flown = accepted;
    let rbCmds: readonly Command[] = r.commands;
    let error: ReturnType<typeof corruptReadback> = null;
    const drill = this.scenario.drill === 'readback';
    if (
      ((this.mode === 'pro' && !this.lesson) || drill) &&
      !refusals.some(Boolean) &&
      !pending &&
      this.rng.next() < (drill ? DRILL_ERROR_RATE : this.settings.readbackErrorRate)
    ) {
      const exits = (this.sim.env.landing.exits ?? []).map((e) => e.name);
      error = corruptReadback(r.commands, AIRPORT.transitionAltitudeFt, () => this.rng.next(), exits);
      if (error && error.flown.every((c) => this.sim.validate(cs, c).ok)) {
        flown = error.flown;
        rbCmds = error.commands;
        s.readbackErrors++;
      } else error = null;
    }
    const rb = readback(cs, rbCmds, this.sim, acCtx, refusals);
    const correct = r.commands;
    if (
      this.tower &&
      accepted.some((c) => c.type === 'goAround') &&
      !this.sim.runwayOccupants(this.sim.env.landing.id).length
    ) {
      s.unnecessaryGoArounds++;
      this.system(`${cs}: go-around with the runway free.`, 'warn');
    }
    // A landing clearance counts once given, not when the readback starts: a late one still beats the go-around.
    const now = flown.filter((c) => c.type === 'land');
    if (now.length) {
      this.sim.command(cs, now);
      flown = flown.filter((c) => c.type !== 'land');
    }
    this.pilotSays(cs, rb, 500 + this.rng.next() * 700, {
      // In Pro nothing marks a readback as right or wrong: the player has to listen.
      rb: error ? 'hidden' : this.mode === 'beginner' && !drill && accepted.length ? 'ok' : undefined,
      detail: error?.detail,
      onStart: () => {
        const ac = this.sim.byCallsign(cs);
        if (!ac) return;
        const before = ac.comms;
        this.sim.command(cs, flown);
        // tower: a departure counts once handed to Departure
        if (this.tower && before !== 'departure' && ac.comms === 'departure') s.departuresOut++;
      },
      onLogged: (entryId) => {
        if (error)
          this.pendingErrors.push({
            entryId,
            callsign: cs,
            correct,
            index: error.index,
            deadline: this.sim.time + 45,
          });
      },
    });
    return r;
  }
}

function sameValue(a: Command, b: Command): boolean {
  if (a.type === 'heading' && b.type === 'heading')
    return a.by !== undefined && b.by !== undefined
      ? a.by === b.by && a.turn === b.turn
      : a.heading === b.heading;
  if (a.type === 'altitude' && b.type === 'altitude') return a.altitude === b.altitude;
  if (a.type === 'speed' && b.type === 'speed') return a.speed === b.speed;
  if ((a.type === 'land' || a.type === 'lineUp' || a.type === 'takeoff') && a.type === b.type)
    return a.runway === b.runway;
  if (a.type === 'vacate' && b.type === 'vacate') return a.exit === b.exit;
  return false;
}
