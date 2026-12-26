import type { ComponentChild, Ref } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { dist, isOnGround, priorityTag, runwayById, type Aircraft } from '../core';
import { AIRPORT } from '../game/airport';
import type { Session } from '../game/session';
import { sounds } from '../sound/sounds';
import { RADAR_RANGE_NM, type RadarTarget } from '../render/groundradar';

type Ac = Readonly<Aircraft>;

/** An arrival this close without a landing clearance is flagged (it goes around at half a mile). */
const NO_CLR_NM = 2;

/** Colour class per strip state on the runway: waiting, rolling, landing roll, vacating. */
function stateClass(state: string): string {
  if (state === 'lined up' || state === 'lining up') return 'st-wait';
  if (state === 'rolling') return 'st-roll';
  if (state === 'rollout') return 'st-land';
  if (state.startsWith('vacating')) return 'st-vacate';
  return '';
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Who the aircraft is talking to when it is not the player. */
const AWAY: Record<string, string> = {
  app: 'with APP',
  radar: 'with APP',
  ground: '→ GND',
  departure: '→ DEP',
};

/** The three desk bays, as on the design board: arrivals, on runway, departures. */
export function towerBays(session: Session) {
  const sim = session.sim;
  const { landing, departure } = AIRPORT.config;
  const occupants = new Set(
    [...sim.runwayOccupants(landing), ...sim.runwayOccupants(departure)].map((a) => a.id),
  );
  const land = runwayById(AIRPORT, landing);
  const dep = runwayById(AIRPORT, departure);
  const onRunway = sim.aircraft.filter((a) => occupants.has(a.id));
  const arrivals = sim.aircraft
    .filter((a) => a.kind === 'arrival' && !occupants.has(a.id) && !isOnGround(a))
    .sort((a, b) => dist(a.pos, land.pos) - dist(b.pos, land.pos));
  // the queue in order (holding point first), then departures already airborne
  const departures = sim.aircraft
    .filter((a) => a.kind === 'departure' && !occupants.has(a.id))
    .sort(
      (a, b) =>
        Number(!isOnGround(a)) - Number(!isOnGround(b)) ||
        dist(a.pos, dep.entry?.path.at(-1) ?? dep.pos) - dist(b.pos, dep.entry?.path.at(-1) ?? dep.pos),
    );
  return { arrivals, onRunway, departures, land, dep };
}

function stripState(ac: Ac, session: Session): string {
  if (ac.comms !== session.mine)
    return ac.comms === 'none'
      ? ac.kind === 'arrival'
        ? 'with APP'
        : 'taxiing'
      : (AWAY[ac.comms] ?? ac.comms);
  const m = ac.nav.mode;
  if (m === 'takeoff') return 'rolling';
  if (ac.takeoffClear) return 'cleared take-off';
  if (ac.landClear) return 'cleared land';
  if (!session.wasContacted(ac.callsign)) return 'calling';
  if (m === 'rollout') return 'rollout';
  if (m === 'taxi' && ac.nav.then === 'vacate')
    return `vacating${ac.vacate?.exit ? ' ' + ac.vacate.exit : ''}`;
  if (m === 'taxi' && ac.nav.then === 'lineup') return 'lining up';
  if (m === 'lineup') return ac.nav.ready ? 'lined up' : 'lining up';
  if (m === 'holding') return 'ready';
  if (m === 'taxi') return 'in queue';
  if (ac.kind === 'departure') return 'airborne';
  return ac.nav.mode === 'loc' ? 'ILS' : '';
}

function stripWhere(
  ac: Ac,
  land: { pos: { x: number; y: number }; id: string },
  depId: string,
  holdName?: string,
) {
  const m = ac.nav.mode;
  if (!isOnGround(ac))
    return ac.kind === 'arrival'
      ? `${dist(ac.pos, land.pos).toFixed(1)} NM`
      : `${Math.round(ac.alt / 100) * 100} ft`;
  if (m === 'holding') return holdName ?? 'HOLD';
  if (m === 'taxi' && ac.nav.then === 'hold') return 'queue';
  return `RWY ${ac.kind === 'arrival' ? land.id : depId}`;
}

/** Radar targets: everything within range, styled like the labels in the window. */
export function radarTargets(session: Session): RadarTarget[] {
  const land = runwayById(AIRPORT, AIRPORT.config.landing);
  return session.sim.aircraft
    .filter((a) => Math.hypot(a.pos.x, a.pos.y) < RADAR_RANGE_NM)
    .map((a) => ({
      id: a.id,
      pos: a.pos,
      label: `${a.callsign.slice(3)} ${a.kind === 'arrival' ? dist(a.pos, land.pos).toFixed(1) : ''}`.trim(),
      airborne: !isOnGround(a),
      style:
        a.id === session.selectedId || a.id === session.heardId
          ? 'selected'
          : a.landClear || a.takeoffClear
            ? 'cleared'
            : a.comms !== session.mine
              ? 'pending'
              : 'plain',
    }));
}

/** Desk below the tower window: strip bays and the ground radar. Strips are buttons, so the keyboard can do it all. */
export function TowerDesk({
  session,
  radarRef,
  onRadarClick,
  onRadarZoom,
  onLook,
}: {
  session: Session;
  radarRef: Ref<HTMLCanvasElement>;
  onRadarClick: (x: number, y: number, look: boolean) => void;
  /** Zoom the ground radar by `k` about a point (CSS px), or about the centre; 0 fits the whole aerodrome. */
  onRadarZoom: (k: number, x?: number, y?: number) => void;
  /** Turn the cab view to an aircraft. */
  onLook: (id: number) => void;
}) {
  const { arrivals, onRunway, departures, land, dep } = towerBays(session);
  const hold = dep.entry?.name;
  // a strip moving to another bay clicks
  const bayOf = new Map([
    ...arrivals.map((a) => [a.id, 0] as const),
    ...onRunway.map((a) => [a.id, 1] as const),
    ...departures.map((a) => [a.id, 2] as const),
  ]);
  const lastBays = useRef(bayOf);
  useEffect(() => {
    if ([...bayOf].some(([id, b]) => lastBays.current.has(id) && lastBays.current.get(id) !== b))
      sounds.click();
    lastBays.current = bayOf;
  });

  const strip = (ac: Ac) => {
    const state = stripState(ac, session);
    const where = stripWhere(ac, land, dep.id, hold);
    const noClr =
      ac.kind === 'arrival' && !ac.landClear && !isOnGround(ac) && dist(ac.pos, land.pos) < NO_CLR_NM;
    // the exit and the Ground handoff already given, before the aircraft starts to vacate
    const vacating = ac.nav.mode === 'taxi' && ac.nav.then === 'vacate';
    const exit = ac.kind === 'arrival' && !vacating && (ac.vacate?.exit ?? ac.vacate?.side?.toUpperCase());
    const cls = [
      'strip',
      session.selectedId === ac.id ? 'selected' : ac.landClear || ac.takeoffClear ? 'est' : '',
      ac.comms === 'none' ? 'pending' : '',
      ac.kind === 'arrival' ? 'arr' : 'dep',
      noClr ? 'noclr' : '',
    ].join(' ');
    return (
      <button
        type="button"
        key={ac.id}
        class={cls}
        aria-pressed={session.selectedId === ac.id}
        aria-label={`${ac.callsign}, ${ac.type}, ${where}${state ? ', ' + state : ''}${noClr ? ', no landing clearance' : ''}${exit ? ', vacate ' + exit : ''}${ac.groundPending ? ', Ground given' : ''}`}
        title="Double-click to look at it"
        onClick={() => session.select(ac.id)}
        onDblClick={() => onLook(ac.id)}
      >
        <span class="col">
          <span class="row">
            <span class="cs">{ac.callsign}</span>
            {ac.priority && <span class="prio">{priorityTag(ac.priority)}</span>}
            {noClr && <span class="badge-noclr">NO CLR</span>}
            <span class={`dim ${stateClass(state)}`}>{state}</span>
          </span>
          <span class="row sub">
            <span>
              {ac.type}/{ac.perf.wake}
              {exit && <span class="badge-tag">→ {exit}</span>}
              {ac.groundPending && <span class="badge-tag">GND</span>}
            </span>
            <span>{where}</span>
          </span>
        </span>
      </button>
    );
  };

  // wake turbulence wait for the first departure in the queue, behind the last one to lift off
  const nextDep = departures.find((a) => isOnGround(a));
  const wake = nextDep && session.sim.departureWakeLeft(nextDep);
  const wakeNote = wake && (
    <span
      class="badge-wake"
      title={`Wake turbulence: ${nextDep.callsign} must wait behind ${wake.behind.callsign}`}
    >
      Wake {mmss(wake.s)} · {wake.behind.type}
    </span>
  );

  const bay = (title: string, note: ComponentChild, list: Ac[], empty: string) => (
    <section class="bay" aria-label={`${title}, ${list.length}`}>
      <div class="panel-title">
        <span>{title}</span>
        <span>{note}</span>
      </div>
      <div class="strips">
        {list.map(strip)}
        {!list.length && <span class="dim bay-empty">{empty}</span>}
      </div>
    </section>
  );

  return (
    <section class="desk" aria-label="Flight strips and ground radar">
      {bay(`ARRIVALS ${land.id}`, String(arrivals.length), arrivals, 'No arrivals yet.')}
      {bay('ON RUNWAY', onRunway.length ? 'OCCUPIED' : 'clear', onRunway, 'Runways clear.')}
      {bay(
        `DEPARTURES ${dep.id}`,
        <>
          {wakeNote} {departures.length}
        </>,
        departures,
        'None waiting.',
      )}
      <section class="bay radar-bay" aria-label="Ground radar">
        <div class="panel-title">
          <span>GROUND RADAR</span>
          <span role="group" aria-label="Ground radar zoom" class="radar-zoom">
            <button type="button" aria-label="Zoom out" onClick={() => onRadarZoom(1 / 1.5)}>
              −
            </button>
            <button type="button" aria-label="Zoom in" onClick={() => onRadarZoom(1.5)}>
              +
            </button>
            <button type="button" aria-label="Fit the whole aerodrome" onClick={() => onRadarZoom(0)}>
              Fit
            </button>
          </span>
        </div>
        {/* the canvas sits absolutely in its box, so its pixel size never feeds back into the layout */}
        <div class="ground-radar">
          <canvas
            ref={radarRef}
            role="img"
            aria-label={`Ground radar: ${onRunway.length} on the runways, ${arrivals.length} arriving, ${departures.length} departing. Click to select, double-click to look, wheel to zoom. Use the strips to select with the keyboard.`}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
              onRadarClick(e.clientX - r.left, e.clientY - r.top, false);
            }}
            onDblClick={(e) => {
              const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
              onRadarClick(e.clientX - r.left, e.clientY - r.top, true);
            }}
            onWheel={(e) => {
              e.preventDefault();
              const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
              onRadarZoom(e.deltaY < 0 ? 1.25 : 1 / 1.25, e.clientX - r.left, e.clientY - r.top);
            }}
          />
        </div>
      </section>
    </section>
  );
}
