import type { ComponentChild } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  DEG,
  FT_PER_NM,
  RAIN_VIS_M,
  TICK,
  dist,
  isOnGround,
  priorityTag,
  runwayById,
  type Aircraft,
} from '../core';
import { AIRPORT } from '../game/airport';
import { thrustOf } from '../sound/model';
import { sounds } from '../sound/sounds';
import { CLEAR_VIS, cloudText, visibilityText, type Session } from '../game/session';
import { aimAt, aircraftPose, eyePosition, toWorld } from '../render/tower3d/math';
import type { BuildingData, GroundData, LandData } from '../render/tower3d/ground';
import { buildingRings, orientStands, standFitter, type StandData } from '../render/tower3d/stands';
import { GroundTraffic, buildTaxiGraph } from '../render/tower3d/taxi';
import type { TimeOfDay } from '../render/tower3d/lights';
import { AutoQuality, type Quality } from '../render/tower3d/quality';
import type { Anchor, TowerRenderer } from '../render/tower3d/view';
import { GroundRadar } from '../render/groundradar';
import { TowerDesk, radarTargets } from './TowerDesk';
import { layoutLabels } from '../render/tower3d/labels';
import { dcbButton as B } from './realistic';

const CAB_FOV = 26;
const BINO_FOV = 2.6;
/** A shorter press of B toggles the binoculars; a longer one is hold-to-look (ms). */
const BINO_TAP_MS = 250;
/** Desk height limits when dragging its top edge (px). */
const DESK_MIN = 120;
const DESK_KEY = 'vectors.deskH';
const DEFAULT_DEPRESSION = 1.6;
/** Aircraft further than this from the cab get no label. */
const LABEL_RANGE_NM = 15;

type Status =
  { kind: 'loading'; done: number; total: number } | { kind: 'ready' } | { kind: 'error'; message: string };

const NEXT_TOD: Record<TimeOfDay, TimeOfDay> = { day: 'dusk', dusk: 'night', night: 'day' };
const TOD_LABEL: Record<TimeOfDay, string> = { day: 'Day', dusk: 'Dusk', night: 'Night' };
type LabelMode = 'all' | 'selected' | 'off';
const NEXT_LABELS: Record<LabelMode, LabelMode> = { all: 'selected', selected: 'off', off: 'all' };
const LABELS_TEXT: Record<LabelMode, string> = { all: 'All', selected: 'Selected', off: 'Off' };

/** Visibility steps for the toolbar button: clear, mist, fog, thick fog. */
const VIS_STEPS = [CLEAR_VIS, 3000, 1000, 400];
const nextVis = (v: number) => VIS_STEPS[(VIS_STEPS.indexOf(v) + 1) % VIS_STEPS.length]!;
const CEIL_STEPS = [null, 2500, 1000, 400];
/** The departure runway's holding point, and how far past it a departure must be before its stop bar relights (m). */
const DEP_HOLD = runwayById(AIRPORT, AIRPORT.config.departure).entry?.path.at(-1);
const STOP_BAR_CLEAR_M = 120;
const nextCeil = (c: number | null) => CEIL_STEPS[(CEIL_STEPS.indexOf(c) + 1) % CEIL_STEPS.length]!;

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as HTMLElement | null;
  return !!t?.closest?.('input, textarea, select, [contenteditable], .overlay');
};

const SPEEDS = [1, 2, 4, 8];
const LBL_SHORT: Record<LabelMode, string> = { all: 'ALL', selected: 'SEL', off: 'OFF' };
/** "Tower West" → "WEST", "Centre" → "CENTRE". */
const cabShort = (name: string) => name.replace(/^Tower /, '').toUpperCase();

/** Realistic display: the session buttons the top bar has in Modern. */
export interface TowerDcbActions {
  onModern: () => void;
  onSettings: () => void;
  onLearn: () => void;
  onEnd: () => void;
}

/**
 * The out-of-the-window view from a tower cab. Owns its frame loop; draws from sim state only.
 * Realistic: a black DCB bar instead of the toolbar, labels off (a bracket on the selected aircraft),
 * green status text and the terse radio log (`log`) in the window.
 */
export function TowerView({
  session,
  realistic = false,
  dcb,
  log,
}: {
  session: Session;
  realistic?: boolean;
  dcb?: TowerDcbActions;
  log?: ComponentChild;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const radarCanvas = useRef<HTMLCanvasElement>(null);
  const radar = useRef<GroundRadar | null>(null);
  const groundTraffic = useRef<GroundTraffic | null>(null);
  /** Parked scenery aircraft (world m): the nearest one's APU is heard in the cab. */
  const parkedRef = useRef<{ x: number; z: number }[]>([]);
  const [cabId, setCabId] = useState(
    () => (AIRPORT.towers.find((t) => t.runways.includes(AIRPORT.config.landing)) ?? AIRPORT.towers[0]!).id,
  );
  const [bino, setBino] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const toolsRef = useRef<HTMLDivElement>(null);
  const [deskH, setDeskH] = useState<number | null>(() => {
    try {
      const v = Number(localStorage.getItem(DESK_KEY));
      return v >= DESK_MIN ? v : null;
    } catch {
      return null;
    }
  });
  const [tod, setTod] = useState<TimeOfDay>(session.scenario.timeOfDay ?? 'day');
  const [labels, setLabels] = useState<LabelMode>(realistic ? 'off' : 'all');
  useEffect(() => setLabels(realistic ? 'off' : 'all'), [realistic]);
  const bracketRef = useRef<HTMLDivElement>(null);
  const [lightStage, setLightStage] = useState(4);
  const stageRef = useRef(lightStage);
  stageRef.current = lightStage;
  useEffect(() => rendererRef.current?.setLightStage(lightStage), [lightStage]);
  const rendererRef = useRef<TowerRenderer | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading', done: 0, total: 0 });
  const [attribution, setAttribution] = useState('');
  const cab = AIRPORT.towers.find((t) => t.id === cabId)!;
  // view state read by the frame loop without re-rendering
  // fov: the free zoom (mouse wheel), from the cab's 26° down to the binoculars' 2.6°; slew: turning to an aircraft
  const look = useRef({
    yaw: 0,
    depression: DEFAULT_DEPRESSION,
    bearing: cab.viewBearing,
    fov: CAB_FOV,
    slew: null as number | null,
  });
  const live = useRef({ session, cab, bino, labels, realistic });
  live.current = { session, cab, bino, labels, realistic };
  const todRef = useRef(tod);
  todRef.current = tod;
  useEffect(() => rendererRef.current?.setTimeOfDay(tod), [tod]);
  const vis = session.visibilityM;
  const visRef = useRef(vis);
  visRef.current = vis;
  useEffect(() => rendererRef.current?.setVisibility(vis), [vis]);
  const ceil = session.ceilingFt;
  const ceilRef = useRef(ceil);
  ceilRef.current = ceil;
  useEffect(() => rendererRef.current?.setCeiling(ceil), [ceil]);
  const anchors = useRef<Anchor[]>([]);
  /** Bottom of the view toolbar (px in the window): labels, the lesson card and notes go below it. */
  const toolsBottom = useRef(50);
  useEffect(() => {
    const tools = toolsRef.current;
    const scope = tools?.closest<HTMLElement>('.scope');
    if (!tools || !scope) return;
    const ro = new ResizeObserver(() => {
      toolsBottom.current = tools.hidden ? 8 : tools.offsetTop + tools.offsetHeight;
      // Realistic hides the toolbar: the lesson card keeps its usual place below the display control bar
      if (tools.hidden) scope.style.removeProperty('--tools-bottom');
      else scope.style.setProperty('--tools-bottom', `${toolsBottom.current}px`);
    });
    ro.observe(tools);
    return () => {
      ro.disconnect();
      scope.style.removeProperty('--tools-bottom');
    };
  }, []);
  // desk height: dragged by its top edge, kept for next time (a per-browser convenience)
  useEffect(() => {
    const scope = toolsRef.current?.closest<HTMLElement>('.scope');
    if (!scope) return;
    if (deskH === null) scope.style.removeProperty('--desk-h');
    else scope.style.setProperty('--desk-h', `${deskH}px`);
    try {
      if (deskH === null) localStorage.removeItem(DESK_KEY);
      else localStorage.setItem(DESK_KEY, String(deskH));
    } catch {
      /* storage unavailable: the height just isn't kept */
    }
    return () => scope.style.removeProperty('--desk-h');
  }, [deskH]);
  const maxDesk = () => Math.max(DESK_MIN, Math.round(window.innerHeight * 0.6));
  const resizeDesk = (h: number) => setDeskH(Math.max(DESK_MIN, Math.min(maxDesk(), Math.round(h))));
  const deskDrag = useRef<{ y: number; h: number } | null>(null);

  // optional: selecting an aircraft moves to the cab that sees its runway
  const autoCab = session.settings.autoCab;
  useEffect(() => {
    if (!autoCab || session.selectedId === null) return;
    const ac = session.sim.byId(session.selectedId);
    const rwy = ac && (ac.kind === 'arrival' ? AIRPORT.config.landing : AIRPORT.config.departure);
    const t = rwy && AIRPORT.towers.find((x) => x.runways.includes(rwy));
    if (t && t.id !== live.current.cab.id) pickCab(t.id);
  }, [session.selectedId, autoCab]);

  const resetLook = () =>
    Object.assign(look.current, { yaw: 0, depression: DEFAULT_DEPRESSION, fov: CAB_FOV, slew: null });
  /** Turning and tilting slow down with the zoom. */
  const fovNow = () => (live.current.bino ? BINO_FOV : look.current.fov);
  const turn = (deg: number) => {
    look.current.slew = null;
    look.current.yaw += (deg * fovNow()) / CAB_FOV;
  };
  /** Look down (positive) or up, within the range dragging allows. */
  const tilt = (deg: number) => {
    look.current.slew = null;
    look.current.depression = Math.max(
      -20,
      Math.min(40, look.current.depression + (deg * fovNow()) / CAB_FOV),
    );
  };
  /** Turn the view smoothly to an aircraft (F, or double-click a strip or radar target), without the binoculars. */
  const lookAt = (id: number | null) => {
    if (id !== null && id >= 0) look.current.slew = id;
  };
  /** Binoculars: Tab / Shift+Tab steps through the aircraft in view range, nearest first. */
  const cycle = (step: number) => {
    const { session: s, cab: c } = live.current;
    const list = s.sim.aircraft
      .filter((a) => dist(c.pos, a.pos) < LABEL_RANGE_NM)
      .sort((a, b) => dist(c.pos, a.pos) - dist(c.pos, b.pos));
    if (!list.length) return;
    const i = list.findIndex((a) => a.id === s.selectedId);
    s.select(list[(i + step + list.length) % list.length]!.id);
  };
  const pickCab = (id: string) => {
    resetLook();
    setCabId(id);
  };

  useEffect(() => {
    const canvas = canvasRef.current!;
    radar.current = new GroundRadar(radarCanvas.current!);
    let renderer: TowerRenderer | null = null;
    let disposed = false;
    let ready = false;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      const r = canvas.getBoundingClientRect();
      renderer?.setSize(Math.max(100, r.width), Math.max(100, r.height), window.devicePixelRatio || 1);
    });

    const auto = new AutoQuality();
    let quality: Quality | null = null;
    let lastNow = 0;
    // nearest parked aircraft to the cab (its APU is heard): both are static, so worked out once per cab
    let apron = { cab: '', n: 0, m: Infinity };
    // label sizes, measured again only when a label's text or style changes (offsetWidth forces a layout)
    const labelSize = new Map<number, { key: string; w: number; h: number }>();
    const frame = (now: number) => {
      const { session: s, cab: c, bino: zoom, labels: mode, realistic: real } = live.current;
      // graphics: the setting, or Auto stepping down while frames are slow (measured once the airport is in)
      const g = s.settings.graphics;
      if (g === 'auto' && ready && lastNow) auto.frame(now - lastNow);
      const q = g === 'auto' ? auto.level : g;
      if (q !== quality) renderer!.setQuality((quality = q));
      const dt = Math.min(0.1, (now - (lastNow || now)) / 1000);
      s.frame(now);
      const eye = eyePosition(c);
      if (apron.cab !== c.id || apron.n !== parkedRef.current.length)
        apron = {
          cab: c.id,
          n: parkedRef.current.length,
          m: Math.min(Infinity, ...parkedRef.current.map((p) => Math.hypot(p.x - eye.x, p.z - eye.z))),
        };
      const list = s.sim.aircraft.map((ac) => ({
        id: ac.id,
        kind: ac.kind,
        type: ac.type,
        airline: ac.airline,
        pose: aircraftPose(ac, AIRPORT, s.tickFraction, TICK),
      }));
      // scenery taxiing to and from the stands (the sim never sees it); negative ids, no labels
      const tail = s.sim.departureQueueTail();
      const ghosts =
        groundTraffic.current?.update(
          s.sim.time + s.tickFraction * TICK,
          list,
          s.sim.plannedDepartures(),
          tail && { pos: { x: toWorld(tail.pos).x, z: toWorld(tail.pos).z }, face: tail.face },
        ) ?? [];
      sounds.cab({
        eye,
        emitters: [
          ...s.sim.aircraft.map((ac, i) => ({
            id: ac.id,
            pos: list[i]!.pose.pos,
            type: ac.type,
            ...thrustOf({ phase: ac.phase, ias: ac.ias, onGround: isOnGround(ac) }),
          })),
          ...ghosts.map((g) => ({ id: g.id, pos: g.pose.pos, type: g.type, power: null })),
        ],
        windKt: s.sim.env.wind.speed,
        visM: s.visibilityM,
        apronM: apron.m,
        paused: s.paused,
      });
      // the stop bar goes off for a departure cleared onto the runway, until it is past it
      renderer!.setStopBar(
        !s.sim.aircraft.some(
          (a) =>
            ((a.nav.mode === 'lineup' && !a.nav.ready) || a.nav.mode === 'takeoff') &&
            isOnGround(a) &&
            DEP_HOLD !== undefined &&
            dist(a.pos, DEP_HOLD) * 1852 < STOP_BAR_CLEAR_M,
        ),
      );
      const L = look.current;
      // slewing towards an aircraft: ease yaw and depression onto it, then stop
      const slewTo = L.slew !== null && !zoom ? list.find((a) => a.id === L.slew) : undefined;
      if (L.slew !== null && !slewTo) L.slew = null;
      if (slewTo) {
        const aim = aimAt(eye, slewTo.pose.pos);
        const dYaw = ((aim.bearing - c.viewBearing - L.yaw + 540) % 360) - 180;
        const dDep = aim.depression - L.depression;
        const k = 1 - Math.exp(-dt * 5);
        L.yaw += dYaw * k;
        L.depression += dDep * k;
        if (Math.abs(dYaw) < 0.2 && Math.abs(dDep) < 0.2) L.slew = null;
      }
      let bearing = c.viewBearing + L.yaw;
      let depression = L.depression;
      // binoculars follow the selected aircraft
      const target = zoom ? list.find((a) => a.id === s.selectedId) : undefined;
      if (target) ({ bearing, depression } = aimAt(eye, target.pose.pos));
      L.bearing = bearing;
      const t0 = performance.now();
      const fov = zoom ? BINO_FOV : L.fov;
      renderer!.driftClouds(s.sim.env.wind.dir, s.sim.env.wind.speed, s.sim.time);
      anchors.current = renderer!.render([...list, ...ghosts], { eye, bearing, depression, fov });
      // fov is vertical: the radar's view cone needs the horizontal angle
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const hfov = (2 * Math.atan(Math.tan((fov / 2) * DEG) * aspect)) / DEG;
      // scenery aircraft appear and vanish only outside this frame's view (shortcut: buildings don't hide)
      if (groundTraffic.current)
        groundTraffic.current.seen = (p) => {
          const b = aimAt(eye, { x: p.x, y: 0, z: p.z }).bearing;
          return Math.abs(((b - bearing + 540) % 360) - 180) < hfov / 2 + 10;
        };
      radar.current?.setPalette(real ? 'realistic' : 'modern');
      // scenery taxiing shows on the ground radar too, as traffic on another frequency
      const sceneryTargets = ghosts.map((g) => ({
        id: g.id,
        pos: { x: g.pose.pos.x / 1852, y: -g.pose.pos.z / 1852 },
        label: '',
        airborne: false,
        style: 'pending' as const,
      }));
      radar.current?.draw({
        ap: AIRPORT,
        targets: [...radarTargets(s), ...sceneryTargets],
        cab: c.pos,
        bearing,
        fov: hfov,
      });
      if (import.meta.env.DEV)
        Object.assign(window, {
          __vectors: s,
          __towerMs: performance.now() - t0,
          __towerStats: renderer!.stats,
          __ghosts: ghosts,
          __sounds: sounds,
          __look: look.current,
          __quality: quality,
        });
      // Realistic: a bracket round the selected aircraft instead of its label
      const br = bracketRef.current;
      if (br) {
        const a = real && mode !== 'all' ? anchors.current.find((x) => x.id === s.selectedId) : undefined;
        br.style.visibility = a?.visible ? '' : 'hidden';
        if (a?.visible) br.style.transform = `translate(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px)`;
      }
      // labels are HTML: place them next to their aircraft without overlaps (reads first, then writes)
      const box = labelsRef.current;
      if (box) {
        const els = new Map<number, HTMLElement>();
        for (const el of box.querySelectorAll<HTMLElement>('[data-id]')) els.set(Number(el.dataset.id), el);
        const wanted = anchors.current.filter(
          (a) =>
            a.visible &&
            els.has(a.id) &&
            (mode === 'all' ? a.dist < LABEL_RANGE_NM * 1852 : mode === 'selected' && a.id === s.selectedId),
        );
        const top = toolsBottom.current + 6;
        const placed = layoutLabels(
          wanted.map((a) => {
            const el = els.get(a.id)!;
            const key = el.className + el.textContent;
            let size = labelSize.get(a.id);
            if (size?.key !== key)
              labelSize.set(a.id, (size = { key, w: el.offsetWidth, h: el.offsetHeight }));
            return {
              id: a.id,
              x: a.x,
              y: a.y,
              w: size.w,
              h: size.h,
              priority: a.id === s.selectedId,
              dist: a.dist,
            };
          }),
          { left: 4, top, right: box.clientWidth - 4, bottom: box.clientHeight - 26 },
        );
        const shown = new Set<number>();
        for (const p of placed) {
          if (!p.show) continue;
          shown.add(p.id);
          els.get(p.id)!.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`;
        }
        for (const [id, el] of els) el.style.visibility = shown.has(id) ? '' : 'hidden';
        for (const id of labelSize.keys()) if (!els.has(id)) labelSize.delete(id);
      }
      lastNow = now;
      raf = requestAnimationFrame(frame);
    };

    void (async () => {
      try {
        // three.js is only downloaded when a tower view opens
        const { TowerRenderer } = await import('../render/tower3d/view');
        if (disposed) return;
        renderer = new TowerRenderer(canvas, AIRPORT);
        rendererRef.current = renderer;
        renderer.setVisibility(visRef.current);
        renderer.setCeiling(ceilRef.current);
        renderer.setTimeOfDay(todRef.current);
        renderer.setLightStage(stageRef.current);
      } catch {
        setStatus({
          kind: 'error',
          message: 'The 3D view needs WebGL, which this browser or device does not provide.',
        });
        return;
      }
      ro.observe(canvas);
      raf = requestAnimationFrame(frame);
      try {
        const base = new URL('./tower/', document.baseURI).href;
        setStatus({ kind: 'loading', done: 0, total: 4 });
        const [ground, land, buildings, stands] = (await Promise.all(
          ['ground.json', 'land.json', 'buildings.json', 'stands.json'].map(async (f) =>
            (await fetch(base + f)).json(),
          ),
        )) as [GroundData, LandData, BuildingData, StandData];
        if (disposed) return;
        renderer.loadLand(land);
        renderer.loadBuildings(buildings);
        renderer.loadSurfaces(ground);
        const parked = renderer.loadApron(stands, buildings, ground);
        parkedRef.current = parked;
        const rings = buildingRings(AIRPORT, buildings.buildings, stands);
        const oriented = orientStands(AIRPORT, stands, rings);
        const { graph, standNode, standEntry } = buildTaxiGraph(AIRPORT, ground.taxiways, oriented);
        groundTraffic.current = new GroundTraffic(
          graph,
          oriented,
          standNode,
          standEntry,
          standFitter(AIRPORT, rings, ground.taxiways),
          parked,
          [AIRPORT.config.landing, AIRPORT.config.departure].map((id) => runwayById(AIRPORT, id)!),
        );
        radar.current?.setGround(ground);
        setAttribution(`${ground.attribution}.`);
        setStatus({ kind: 'ready' });
        ready = true;
      } catch {
        if (!disposed)
          setStatus({
            kind: 'error',
            message: 'The airport layout could not be loaded. Aircraft are still shown.',
          });
      }
    })();

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer?.dispose();
      rendererRef.current = null;
    };
  }, []);

  // tyres at touchdown; the cab falls silent when the view closes
  useEffect(() => {
    const off = session.listen((e) => {
      if (e.type !== 'landed') return;
      const eye = eyePosition(live.current.cab);
      const p = toWorld(e.ac.pos);
      sounds.touchdown(Math.hypot(p.x - eye.x, p.z - eye.z, eye.y));
      rendererRef.current?.touchdown(p.x, p.z);
    });
    return () => {
      off();
      sounds.stop();
    };
  }, [session]);

  // keys: 1/2 cab, B binoculars (tap toggles, hold to look), F look at the selected aircraft, arrows look around
  // and up/down. Never while typing.
  useEffect(() => {
    let bDown: { t: number; was: boolean } | null = null;
    const down = (e: KeyboardEvent) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'b' && !e.repeat) {
        bDown = { t: performance.now(), was: live.current.bino };
        setBino(true);
      } else if (k === 'f' && !e.repeat) lookAt(live.current.session.selectedId);
      else if (k === 'l' && !e.repeat) setLabels((m) => NEXT_LABELS[m]);
      else if (e.key === 'Tab' && live.current.bino) cycle(e.shiftKey ? -1 : 1);
      else if (k === 'arrowleft') turn(-5);
      else if (k === 'arrowright') turn(5);
      else if (k === 'arrowup') tilt(-2);
      else if (k === 'arrowdown') tilt(2);
      else if (k >= '1' && k <= '9' && AIRPORT.towers[+k - 1]) pickCab(AIRPORT.towers[+k - 1]!.id);
      else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'b' || !bDown) return;
      if (bDown.was || performance.now() - bDown.t > BINO_TAP_MS) setBino(false);
      bDown = null;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  // drag to look around, click to select
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onDown = (e: PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    const perPx = fovNow() / canvasRef.current!.clientHeight;
    look.current.slew = null;
    look.current.yaw -= dx * perPx;
    look.current.depression = Math.max(-20, Math.min(40, look.current.depression - dy * perPx));
    d.x = e.clientX;
    d.y = e.clientY;
  };
  /** Mouse wheel: zoom between the cab's field of view and the binoculars'. */
  const onWheel = (e: WheelEvent) => {
    if (bino) return;
    e.preventDefault();
    const L = look.current;
    L.fov = Math.max(BINO_FOV, Math.min(CAB_FOV, L.fov * (e.deltaY < 0 ? 1 / 1.2 : 1.2)));
  };
  const onUp = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const r = canvasRef.current!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    let best: number | null = null;
    let bestD = 30;
    for (const a of anchors.current) {
      if (a.id < 0) continue; // scenery taxiing
      const dd = Math.hypot(a.x - x, a.y - y);
      if (a.visible && dd < bestD) [best, bestD] = [a.id, dd];
    }
    session.select(best);
  };

  const info = (ac: Readonly<Aircraft>) => {
    const nm = dist(cab.pos, ac.pos);
    const ft = Math.max(0, Math.round((ac.alt - AIRPORT.elevationFt) / 50) * 50);
    const prio = ac.priority ? `${priorityTag(ac.priority)} · ` : '';
    return `${prio}${ac.type}/${ac.perf.wake} · ${nm.toFixed(1)} NM · ${ft} ft`;
  };
  const count = session.sim.aircraft.length;
  const bearingText = String(Math.round(((look.current.bearing % 360) + 360) % 360)).padStart(3, '0');

  const sel = session.selectedId === null ? undefined : session.sim.byId(session.selectedId);
  const w = session.sim.env.wind;
  const left = session.remainingSec;
  const visAdjustable = !session.weatherFixed;
  const realisticBar = realistic && (
    <nav class="dcb" aria-label="Display control bar">
      {AIRPORT.towers.map((t) =>
        B(`CAB\n${cabShort(t.name)}`, () => pickCab(t.id), t.id === cabId, `${t.name} cab`),
      )}
      {B('BINO\nB', () => setBino(!bino), bino, 'Binoculars')}
      {B('LOOK\nLEFT', () => turn(-10))}
      {B('LOOK\nRIGHT', () => turn(10))}
      {B('RESET\nVIEW', resetLook)}
      {B(
        `LBL\n${LBL_SHORT[labels]}`,
        () => setLabels(NEXT_LABELS[labels]),
        labels !== 'off',
        `Labels: ${LABELS_TEXT[labels]}`,
      )}
      {B(`TIME\n${tod.toUpperCase()}`, () => setTod(NEXT_TOD[tod]), false, `Time of day: ${tod}`)}
      {tod !== 'day' &&
        B(
          `RWY LT\n${lightStage}/5`,
          () => setLightStage((lightStage % 5) + 1),
          false,
          `Runway light brightness ${lightStage} of 5`,
        )}
      {visAdjustable &&
        B(
          `VIS\n${visibilityText(vis).toUpperCase()}`,
          () => session.setVisibility(nextVis(vis)),
          false,
          `Visibility: ${visibilityText(vis)}`,
        )}
      {visAdjustable &&
        B(
          `CLOUD\n${ceil === null ? 'NONE' : cloudText(ceil)}`,
          () => session.setCeiling(nextCeil(ceil)),
          false,
          `Cloud: ${cloudText(ceil)}`,
        )}
      {B(session.paused ? 'RESUME' : 'PAUSE', () => session.setPaused(!session.paused), session.paused)}
      {B(
        `RATE\n${session.speed}X`,
        () => session.setSpeed(SPEEDS[(SPEEDS.indexOf(session.speed) + 1) % SPEEDS.length]!),
        false,
        'Simulation speed',
      )}
      {dcb && B('DISP\nMODERN', dcb.onModern)}
      {dcb && B('PREF', dcb.onSettings, false, 'Settings')}
      {dcb && B('LEARN', dcb.onLearn, false, 'Learn: phraseology reference')}
      {dcb && B('END', dcb.onEnd)}
    </nav>
  );

  return (
    <div class="tower-wrap">
      {realisticBar}
      <div class="tower">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`View from the ${cab.name} cab with ${count} aircraft in the area. Use the flight strips to select aircraft with the keyboard.`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onWheel={onWheel}
        />
        {vis < RAIN_VIS_M && <div class="tower-rain" aria-hidden="true" />}
        {bino && <div class="tower-bino" aria-hidden="true" />}
        <div ref={labelsRef} class="tower-labels">
          {session.sim.aircraft.map((ac) => {
            const cleared = ac.landClear || ac.takeoffClear;
            const kind =
              ac.id === session.selectedId || ac.id === session.heardId
                ? 'sel'
                : ac.locEstablished || cleared
                  ? 'est'
                  : '';
            return (
              <button
                type="button"
                key={ac.id}
                data-id={ac.id}
                class={`tower-label ${kind}`}
                style="visibility:hidden"
                onClick={() => session.select(ac.id)}
                aria-label={`Select ${ac.callsign}, ${info(ac)}`}
              >
                <b>
                  {ac.callsign}
                  {cleared ? ' · CLR' : ac.locEstablished ? ' · ILS' : ''}
                </b>
                <span>{info(ac)}</span>
              </button>
            );
          })}
        </div>

        {realistic && (
          <>
            <div ref={bracketRef} class="tower-bracket" aria-hidden="true" style="visibility:hidden" />
            <div class="rt rt-tl" role="status">
              <span>
                {session.clock.replace(/:/, '').replace(':', '/')} {session.sim.qnh}
              </span>
              <span>
                {AIRPORT.icao} {String(w.dir).padStart(3, '0')}/{w.speed} VIS{' '}
                {visibilityText(vis).toUpperCase()}
                {ceil !== null && ` ${cloudText(ceil)}`}
              </span>
              <span>
                TWR {cabShort(cab.name)} {bearingText}° LBL {LBL_SHORT[labels]}
                {sel ? ` SEL ${sel.callsign}` : ''}
              </span>
              <span>
                SCORE {session.score} LND {session.stats.landed}
                {left !== null ? ` T-${Math.ceil(left / 60)}` : ''}
              </span>
            </div>
            {log}
          </>
        )}
        <div ref={toolsRef} class="tower-tools" hidden={realistic}>
          <span class="chipbtn mono">
            {cabShort(cab.name)} · {bearingText}° · {Math.round((cab.eyeHeightFt / FT_PER_NM) * 1852)} m
          </span>
          <span role="group" aria-label="Tower cab" class="seg">
            {AIRPORT.towers.map((t, i) => (
              <button
                type="button"
                key={t.id}
                aria-pressed={t.id === cabId}
                aria-label={`${t.name} cab, runway ${t.runways.join(', ')}`}
                onClick={() => pickCab(t.id)}
              >
                {t.name.replace(/^Tower /, '')} · {t.runways.join(', ')} <kbd>{i + 1}</kbd>
              </button>
            ))}
          </span>
          <button
            type="button"
            class="chipbtn"
            aria-pressed={bino}
            title="Tap B to toggle, hold B to look"
            onClick={() => setBino(!bino)}
          >
            Binoculars <kbd>B</kbd>
          </button>
          <button
            type="button"
            class="chipbtn"
            title="Turn the view to the selected aircraft"
            disabled={session.selectedId === null}
            onClick={() => lookAt(session.selectedId)}
          >
            Look <kbd>F</kbd>
          </button>
          <button type="button" class="chipbtn" aria-label="Look left" onClick={() => turn(-10)}>
            ◀
          </button>
          <button type="button" class="chipbtn" aria-label="Look right" onClick={() => turn(10)}>
            ▶
          </button>
          <button type="button" class="chipbtn" onClick={resetLook}>
            Reset
          </button>
          <button
            type="button"
            class="chipbtn"
            aria-label={`Labels: ${LABELS_TEXT[labels]}. Change to ${LABELS_TEXT[NEXT_LABELS[labels]]}`}
            onClick={() => setLabels(NEXT_LABELS[labels])}
          >
            Labels: {LABELS_TEXT[labels]} <kbd>L</kbd>
          </button>
          <span class="weather-wrap">
            <button
              type="button"
              class={`chipbtn ${vis < 1500 || (ceil !== null && ceil < 1000) ? 'poor' : ''}`}
              title="Time of day, runway lights, visibility and cloud"
              aria-expanded={weatherOpen}
              aria-controls="tower-weather"
              onClick={() => setWeatherOpen(!weatherOpen)}
            >
              {TOD_LABEL[tod]} · {visibilityText(vis)}
              {ceil !== null && ` · ${cloudText(ceil)}`} ▾
            </button>
            {weatherOpen && (
              <WeatherPanel
                onClose={() => setWeatherOpen(false)}
                tod={tod}
                setTod={setTod}
                lightStage={lightStage}
                setLightStage={setLightStage}
                adjustable={visAdjustable}
                vis={vis}
                setVis={(v) => session.setVisibility(v)}
                ceil={ceil}
                setCeil={(c) => session.setCeiling(c)}
              />
            )}
          </span>
        </div>

        {bino && (
          <div class="tower-note" role="status">
            Binoculars ×10
            {session.selectedId === null
              ? ' · select an aircraft to follow it, or press Tab'
              : ' · following the selected aircraft · Tab for the next'}
          </div>
        )}
        {status.kind === 'loading' && status.total > 0 && (
          <div class="toast" role="status">
            Loading the airport… {status.done}/{status.total}
          </div>
        )}
        {status.kind === 'error' && (
          <div class="toast" role="alert">
            {status.message}
          </div>
        )}
        <div class="tower-credit">A stand-in Approach feeds the arrivals onto the ILS. {attribution}</div>
      </div>
      <div
        class="desk-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Desk height (arrow keys; Home resets)"
        aria-valuemin={DESK_MIN}
        aria-valuemax={maxDesk()}
        aria-valuenow={deskH ?? undefined}
        tabIndex={0}
        onPointerDown={(e) => {
          const desk = (e.currentTarget as HTMLElement).nextElementSibling as HTMLElement | null;
          deskDrag.current = { y: e.clientY, h: desk?.offsetHeight ?? 220 };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = deskDrag.current;
          if (d) resizeDesk(d.h + d.y - e.clientY);
        }}
        onPointerUp={() => (deskDrag.current = null)}
        onDblClick={() => setDeskH(null)}
        onKeyDown={(e) => {
          const desk = (e.currentTarget as HTMLElement).nextElementSibling as HTMLElement | null;
          const h = desk?.offsetHeight ?? 220;
          if (e.key === 'ArrowUp') resizeDesk(h + 20);
          else if (e.key === 'ArrowDown') resizeDesk(h - 20);
          else if (e.key === 'Home') setDeskH(null);
          else return;
          e.preventDefault();
        }}
      />
      <TowerDesk
        session={session}
        radarRef={radarCanvas}
        onRadarClick={(x, y, andLook) => {
          const id = radar.current?.pick(x, y) ?? null;
          session.select(id !== null && id < 0 ? null : id); // scenery traffic can't be selected
          if (andLook) lookAt(id);
        }}
        onRadarZoom={(k, x, y) => radar.current?.zoomAt(k, x, y)}
        onLook={(id) => {
          session.select(id);
          lookAt(id);
        }}
      />
    </div>
  );
}

/** Time of day, runway lights, visibility and cloud, in one popover off the toolbar. */
function WeatherPanel(p: {
  onClose: () => void;
  tod: TimeOfDay;
  setTod: (t: TimeOfDay) => void;
  lightStage: number;
  setLightStage: (n: number) => void;
  adjustable: boolean;
  vis: number;
  setVis: (m: number) => void;
  ceil: number | null;
  setCeil: (ft: number | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      p.onClose();
      (ref.current?.previousElementSibling as HTMLElement | null)?.focus();
    };
    const click = (e: MouseEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) p.onClose();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', click);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', click);
    };
  }, []);
  const seg = <T,>(label: string, opts: [T, string][], value: T, set: (v: T) => void) => (
    <div class="weather-row">
      <span>{label}</span>
      <span role="group" aria-label={label} class="seg">
        {opts.map(([v, text]) => (
          <button type="button" key={text} aria-pressed={v === value} onClick={() => set(v)}>
            {text}
          </button>
        ))}
      </span>
    </div>
  );
  return (
    <div ref={ref} id="tower-weather" class="weather-panel" role="group" aria-label="Weather and lights">
      {seg(
        'Time',
        (['day', 'dusk', 'night'] as const).map((t) => [t, TOD_LABEL[t]]),
        p.tod,
        p.setTod,
      )}
      {p.tod !== 'day' &&
        seg(
          'Runway lights',
          [1, 2, 3, 4, 5].map((n) => [n, String(n)]),
          p.lightStage,
          p.setLightStage,
        )}
      {p.adjustable ? (
        <>
          {seg(
            'Visibility',
            VIS_STEPS.map((v) => [v, visibilityText(v)]),
            p.vis,
            p.setVis,
          )}
          {seg(
            'Cloud',
            CEIL_STEPS.map((c) => [c, c === null ? 'None' : cloudText(c)]),
            p.ceil,
            p.setCeil,
          )}
        </>
      ) : (
        <p class="dim">This scenario sets its own weather.</p>
      )}
    </div>
  );
}
