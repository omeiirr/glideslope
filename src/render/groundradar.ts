/**
 * Tower ground radar: a top-down map of the aerodrome (runways, aprons, taxiways from the OSM ground data) with
 * the traffic, the active cab and its view cone. Reads core state only. The fitting, projection and picking maths
 * has no DOM so it runs in tests.
 */
import { DEG, project, reciprocalRunway, type Airport, type Vec } from '../core';
import type { GroundData, LatLon, Polygon } from './tower3d/ground';

/** Map frame: NM centre, pixels per NM, canvas size in CSS pixels. */
export interface RadarFrame {
  cx: number;
  cy: number;
  scale: number;
  w: number;
  h: number;
}

/** Margin around the runways, NM. */
const MARGIN_NM = 0.45;
/** Arrivals further out than this are not shown, NM from the airport reference. */
export const RADAR_RANGE_NM = 12;
/** Off-map targets are pinned this far inside the edge, px. */
const EDGE_PX = 9;

/** Fit every runway, with a margin, into a w × h canvas. */
export function radarFrame(ap: Pick<Airport, 'runways'>, w: number, h: number): RadarFrame {
  const xs = ap.runways.map((r) => r.pos.x);
  const ys = ap.runways.map((r) => r.pos.y);
  const [x0, x1] = [Math.min(...xs) - MARGIN_NM, Math.max(...xs) + MARGIN_NM];
  const [y0, y1] = [Math.min(...ys) - MARGIN_NM, Math.max(...ys) + MARGIN_NM];
  return {
    cx: (x0 + x1) / 2,
    cy: (y0 + y1) / 2,
    scale: Math.min(w / (x1 - x0), h / (y1 - y0)),
    w,
    h,
  };
}

export const radarPx = (f: RadarFrame, p: Vec): { x: number; y: number } => ({
  x: f.w / 2 + (p.x - f.cx) * f.scale,
  y: f.h / 2 - (p.y - f.cy) * f.scale,
});

/** Screen position of a target; off-map targets are pinned to the edge (`pinned`) along the line from the centre. */
export function targetPx(f: RadarFrame, p: Vec): { x: number; y: number; pinned: boolean } {
  const s = radarPx(f, p);
  const dx = s.x - f.w / 2;
  const dy = s.y - f.h / 2;
  const hw = f.w / 2 - EDGE_PX;
  const hh = f.h / 2 - EDGE_PX;
  const k = Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  if (k <= 1) return { ...s, pinned: false };
  return { x: f.w / 2 + dx / k, y: f.h / 2 + dy / k, pinned: true };
}

export type TargetStyle = 'plain' | 'cleared' | 'selected' | 'pending';
export interface RadarTarget {
  id: number;
  pos: Vec;
  /** Short label: the flight number for arrivals off the map ("66P 2.1"). */
  label: string;
  style: TargetStyle;
  /** Airborne targets get a ring; ground targets a filled square. */
  airborne: boolean;
}

/** A label box, CSS px (x, y top-left). */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlaps = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Pinned labels pushed apart along one axis (`dir` +1: right/down, -1: left/up), past each other and past
 * fixed obstacles (the runway designators). Order along the axis is kept.
 */
export function spreadAlong(
  boxes: readonly Box[],
  axis: 'x' | 'y',
  dir: 1 | -1,
  obstacles: readonly Box[],
  gap = 4,
): Box[] {
  const out = boxes.map((b) => ({ ...b }));
  const order = out.map((_, i) => i).sort((i, j) => dir * (out[i]![axis] - out[j]![axis]));
  const placed: Box[] = [...obstacles];
  const len = axis === 'x' ? 'w' : 'h';
  for (const i of order) {
    const b = out[i]!;
    for (let n = 0; n < 100; n++) {
      const hit = placed.find((o) => overlaps(o, b, gap));
      if (!hit) break;
      b[axis] = dir > 0 ? hit[axis] + hit[len] + gap : hit[axis] - b[len] - gap;
    }
    placed.push(b);
  }
  return out;
}

/** The target nearest a click, within `r` px (pinned targets are picked where they are drawn). */
export function pickTarget(f: RadarFrame, targets: readonly RadarTarget[], x: number, y: number, r = 12) {
  let best: number | null = null;
  let bestD = r;
  for (const t of targets) {
    const p = targetPx(f, t.pos);
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) [best, bestD] = [t.id, d];
  }
  return best;
}

/** Colours per display mode: Modern (navy, as the scope) or Realistic (black and green, as the Realistic scope). */
const PALETTES = {
  modern: {
    target: { plain: '#e6ebf2', cleared: '#7ad7a8', selected: '#5cc8ff', pending: '#8b97ab' },
    bg: '#0a0f1a',
    apron: '#182131',
    taxiArea: '#222c3d',
    taxiway: '#2a3548',
    runway: ['#5a6a84', '#3a4659'],
    text: ['#c7d0de', '#8b97ab'],
    coneFill: 'rgba(92, 200, 255, 0.08)',
    coneLine: 'rgba(92, 200, 255, 0.35)',
  },
  realistic: {
    target: { plain: '#3fd13f', cleared: '#3fd13f', selected: '#ffffff', pending: '#6a6a6a' },
    bg: '#000000',
    apron: '#141414',
    taxiway: '#202020',
    taxiArea: '#1c1c1c',
    runway: ['#4a4a4a', '#2e2e2e'],
    text: ['#a0a0a0', '#6a6a6a'],
    coneFill: 'rgba(63, 209, 63, 0.06)',
    coneLine: 'rgba(63, 209, 63, 0.3)',
  },
} satisfies Record<string, { target: Record<TargetStyle, string> } & Record<string, unknown>>;
export type RadarPalette = keyof typeof PALETTES;

export interface RadarScene {
  ap: Airport;
  targets: readonly RadarTarget[];
  cab: Vec;
  /** View bearing and horizontal field of view of the cab window, degrees. */
  bearing: number;
  fov: number;
}

/** Draws into one canvas; the aerodrome map is cached and redrawn only when the size or the data changes. */
export class GroundRadar {
  private ground: GroundData | null = null;
  private bg: HTMLCanvasElement | null = null;
  private bgKey = '';
  private frame: RadarFrame | null = null;
  private targets: readonly RadarTarget[] = [];
  /** The fitted frame (whole aerodrome), and the zoom into it: factor and centre (NM), null centre when fitted. */
  private base: RadarFrame | null = null;
  private zoom = 1;
  private centre: Vec | null = null;
  /** Runway designators on the map (CSS px): pinned labels keep clear of them. */
  private designators: Box[] = [];
  /** What the last frame drew: nothing changed, nothing redrawn. */
  private drawn = '';

  private pal: (typeof PALETTES)[RadarPalette] = PALETTES.modern;

  constructor(private canvas: HTMLCanvasElement) {}

  setPalette(p: RadarPalette) {
    if (this.pal === PALETTES[p]) return;
    this.pal = PALETTES[p];
    this.bgKey = '';
  }

  /** The target under a click on the canvas (CSS pixels), as last drawn. */
  pick(x: number, y: number): number | null {
    return this.frame ? pickTarget(this.frame, this.targets, x, y) : null;
  }

  setGround(g: GroundData) {
    this.ground = g;
    this.bgKey = '';
  }

  /** Zoom by `k` keeping the point under (x, y) CSS px in place (centre if omitted); `k` 0 fits the aerodrome. */
  zoomAt(k: number, x?: number, y?: number) {
    const base = this.base;
    const f = this.frame;
    if (!base || !f) return;
    const z = k === 0 ? 1 : Math.max(1, Math.min(8, this.zoom * k));
    this.zoom = z;
    if (z === 1) {
      this.centre = null;
      return;
    }
    const px = x ?? f.w / 2;
    const py = y ?? f.h / 2;
    const p = { x: f.cx + (px - f.w / 2) / f.scale, y: f.cy - (py - f.h / 2) / f.scale };
    const scale = base.scale * z;
    // keep the view inside the fitted frame
    const slackX = base.w / 2 / base.scale - base.w / 2 / scale;
    const slackY = base.h / 2 / base.scale - base.h / 2 / scale;
    const clamp = (v: number, c: number, d: number) => Math.max(c - d, Math.min(c + d, v));
    this.centre = {
      x: clamp(p.x - (px - f.w / 2) / scale, base.cx, slackX),
      y: clamp(p.y + (py - f.h / 2) / scale, base.cy, slackY),
    };
  }

  draw(s: RadarScene) {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (!w || !h) return;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    const base = (this.base = radarFrame(s.ap, w, h));
    const f: RadarFrame = this.centre
      ? { ...base, cx: this.centre.x, cy: this.centre.y, scale: base.scale * this.zoom }
      : base;
    this.frame = f;
    this.targets = s.targets;
    const key = `${c.width}x${c.height}:${!!this.ground}:${f.cx},${f.cy},${f.scale}`;
    const sig =
      `${key}|${s.bearing.toFixed(2)},${s.fov.toFixed(2)},${s.cab.x},${s.cab.y}|` +
      s.targets
        .map((t) => `${t.id},${t.pos.x.toFixed(4)},${t.pos.y.toFixed(4)},${t.style},${t.label}`)
        .join(';');
    if (key === this.bgKey && sig === this.drawn) return;
    this.drawn = sig;
    if (key !== this.bgKey) {
      this.bg = this.drawMap(s.ap, f, dpr);
      this.bgKey = key;
    }
    const g = c.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(this.bg!, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    // view cone of the active cab
    const o = radarPx(f, s.cab);
    const reach = Math.hypot(w, h);
    const a0 = (s.bearing - s.fov / 2) * DEG;
    const a1 = (s.bearing + s.fov / 2) * DEG;
    g.beginPath();
    g.moveTo(o.x, o.y);
    g.lineTo(o.x + Math.sin(a0) * reach, o.y - Math.cos(a0) * reach);
    g.lineTo(o.x + Math.sin(a1) * reach, o.y - Math.cos(a1) * reach);
    g.closePath();
    g.fillStyle = this.pal.coneFill;
    g.strokeStyle = this.pal.coneLine;
    g.lineWidth = 0.8;
    g.fill();
    g.stroke();

    // cabs: the active one bright
    for (const t of s.ap.towers) {
      const p = radarPx(f, t.pos);
      const active = t.pos.x === s.cab.x && t.pos.y === s.cab.y;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(Math.PI / 4);
      g.fillStyle = active ? this.pal.target.plain : this.pal.target.pending;
      g.fillRect(-3, -3, 6, 6);
      g.restore();
    }

    g.font = '10px "Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';
    g.textBaseline = 'middle';
    this.drawPinnedLabels(g, f, s.targets);
    for (const t of s.targets) {
      const p = targetPx(f, t.pos);
      const col = this.pal.target[t.style];
      g.fillStyle = col;
      g.strokeStyle = col;
      g.lineWidth = 1.5;
      if (p.pinned) {
        // chevron pointing towards the target, with its label
        const ang = Math.atan2(p.y - h / 2, p.x - w / 2);
        g.save();
        g.translate(p.x, p.y);
        g.rotate(ang);
        g.beginPath();
        g.moveTo(5, 0);
        g.lineTo(-3, -4);
        g.lineTo(-3, 4);
        g.closePath();
        g.fill();
        g.restore();
      } else if (t.airborne) {
        g.beginPath();
        g.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
        g.stroke();
      } else {
        g.fillRect(p.x - 3, p.y - 3, 6, 6);
      }
      if (t.style === 'selected' && !p.pinned) g.strokeRect(p.x - 6, p.y - 6, 12, 12);
    }
  }

  /**
   * Labels of the off-map targets. Arrivals all pin at about the same point on the edge, so their labels are
   * spread along that edge, clear of each other and of the runway designators, with a leader line when moved.
   */
  private drawPinnedLabels(g: CanvasRenderingContext2D, f: RadarFrame, targets: readonly RadarTarget[]) {
    const { w, h } = f;
    const H = 12;
    const groups = new Map<string, { t: RadarTarget; p: { x: number; y: number }; box: Box }[]>();
    for (const t of targets) {
      const p = targetPx(f, t.pos);
      if (!p.pinned || !t.label) continue;
      const tw = g.measureText(t.label).width + 4;
      const horizontal = p.y <= EDGE_PX + 0.5 || p.y >= h - EDGE_PX - 0.5; // top or bottom edge
      const right = p.x < w / 2;
      const down = p.y < h / 2;
      const box: Box = horizontal
        ? { x: right ? p.x + 8 : p.x - 8 - tw, y: down ? p.y + 1 : p.y - 1 - H, w: tw, h: H }
        : { x: right ? p.x + 8 : p.x - 8 - tw, y: p.y - H / 2, w: tw, h: H };
      const key = horizontal ? `x${right ? 1 : -1}${down}` : `y${down ? 1 : -1}${right}`;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push({ t, p, box });
    }
    for (const [key, list] of groups) {
      const axis = key[0] as 'x' | 'y';
      const dir = key[1] === '-' ? -1 : 1;
      const boxes = spreadAlong(
        list.map((l) => l.box),
        axis,
        dir,
        this.designators,
      );
      list.forEach(({ t, p, box }, i) => {
        const b = boxes[i]!;
        g.fillStyle = this.pal.target[t.style];
        g.strokeStyle = this.pal.target[t.style];
        if (Math.hypot(b.x - box.x, b.y - box.y) > 6) {
          g.lineWidth = 0.6;
          g.beginPath();
          g.moveTo(p.x, p.y);
          g.lineTo(b.x < p.x ? b.x + b.w : b.x, b.y + b.h / 2);
          g.stroke();
        }
        g.textAlign = 'left';
        g.fillText(t.label, b.x + 2, b.y + b.h / 2);
      });
    }
  }

  /** The aerodrome map in device pixels. */
  private drawMap(ap: Airport, f: RadarFrame, dpr: number): HTMLCanvasElement {
    const c = document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    const pal = this.pal;
    g.fillStyle = pal.bg;
    g.fillRect(0, 0, f.w, f.h);
    const px = (ll: LatLon) => radarPx(f, project(ll[0], ll[1], ap.lat, ap.lon));
    const fill = (list: Polygon[], color: string) => {
      g.fillStyle = color;
      for (const poly of list) {
        g.beginPath();
        for (const ring of poly)
          ring.forEach((ll, i) => {
            const p = px(ll);
            if (i) g.lineTo(p.x, p.y);
            else g.moveTo(p.x, p.y);
          });
        g.fill('evenodd');
      }
    };
    const gd = this.ground;
    if (gd) {
      fill(gd.aprons, pal.apron);
      fill(gd.taxiwayAreas, pal.taxiArea);
      g.strokeStyle = pal.taxiway;
      g.lineCap = 'round';
      for (const t of gd.taxiways) {
        g.lineWidth = Math.max(1, (t.w / 1852) * f.scale);
        g.beginPath();
        t.pts.forEach((ll, i) => {
          const p = px(ll);
          if (i) g.lineTo(p.x, p.y);
          else g.moveTo(p.x, p.y);
        });
        g.stroke();
      }
    }
    // runways from the sim's own data, so they match where aircraft land; each pair drawn once
    g.font = '10px "Atkinson Hyperlegible Mono Variable", ui-monospace, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const done = new Set<string>();
    this.designators = [];
    for (const r of ap.runways) {
      const opp = reciprocalRunway(ap, r);
      if (done.has(r.id)) continue;
      done.add(r.id);
      if (opp) done.add(opp.id);
      const a = radarPx(f, r.pos);
      const end = opp?.pos ?? {
        x: r.pos.x + Math.sin(r.heading * DEG) * (r.lengthFt / 6076),
        y: r.pos.y + Math.cos(r.heading * DEG) * (r.lengthFt / 6076),
      };
      const b = radarPx(f, end);
      const active = [r.id, opp?.id].some((id) => id === ap.config.landing || id === ap.config.departure);
      g.strokeStyle = pal.runway[active ? 0 : 1]!;
      g.lineWidth = Math.max(2.5, (r.widthFt / 6076) * f.scale);
      g.lineCap = 'butt';
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
      // designators just outside each threshold
      g.fillStyle = pal.text[active ? 0 : 1]!;
      for (const [rw, p, q] of [
        [r, a, b],
        [opp, b, a],
      ] as const) {
        if (!rw || ![ap.config.landing, ap.config.departure].includes(rw.id)) continue;
        const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const tx = p.x - ((q.x - p.x) / len) * 11;
        const ty = p.y - ((q.y - p.y) / len) * 11;
        g.fillText(rw.id, tx, ty);
        const tw = g.measureText(rw.id).width + 4;
        this.designators.push({ x: tx - tw / 2, y: ty - 6, w: tw, h: 12 });
      }
    }
    return c;
  }
}
