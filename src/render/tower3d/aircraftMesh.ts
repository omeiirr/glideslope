import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { LIGHT, addLight, emptyLights, type LightSet } from './lights';
import { airframe, liveryFor, type Livery } from './math';

/** Procedural airliner: smooth lathe fuselage with a window line, swept wings, engines, gear. No model files. */
export interface AircraftMesh extends THREE.Group {
  userData: {
    gear: THREE.Group;
    wheelBase: number;
    len: number;
    span: number;
    /** Light positions in the model's own frame (nose towards -z), shown at dusk and night. */
    lights: { nav: LightSet; landing: LightSet };
  };
}

const textures = new Map<string, THREE.CanvasTexture>();

/** Fuselage skin. u runs around (0 belly, 0.25 right, 0.5 top, 0.75 left), v from nose (0) to tail (1). */
function skin(l: Livery): THREE.CanvasTexture {
  const key = `${l.body ?? ''}|${l.cheat ?? ''}`;
  let t = textures.get(key);
  if (t) return t;
  // 512 round: windows and doors stay crisp in the binoculars
  const W = 512;
  const H = 2048;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  // canvas y runs opposite to v
  const band = (u0: number, u1: number, v0: number, v1: number, color: string) => {
    g.fillStyle = color;
    g.fillRect(u0 * W, (1 - v1) * H, (u1 - u0) * W, (v1 - v0) * H);
  };
  band(0, 1, 0, 1, '#f3f5f7');
  if (l.body) band(0.27, 0.73, 0, 1, l.body);
  band(0, 0.1, 0, 1, '#c9cfd6');
  band(0.9, 1, 0, 1, '#c9cfd6');
  for (const u of [0.29, 0.71]) {
    if (l.cheat) band(u - 0.035, u - 0.015, 0, 1, l.cheat);
    for (let v = 0.17; v < 0.8; v += 0.0105) band(u - 0.007, u + 0.007, v, v + 0.005, '#27313f');
  }
  // doors just ahead of and behind the window line, outlined like panel seams
  g.strokeStyle = '#7d8793';
  g.lineWidth = 2;
  for (const u of [0.29, 0.71])
    for (const v of [0.125, 0.81]) g.strokeRect((u - 0.022) * W, (1 - v - 0.012) * H, 0.044 * W, 0.012 * H);
  // cockpit windows wrap over the top of the nose
  g.fillStyle = '#1c2530';
  g.beginPath();
  g.moveTo(0.3 * W, (1 - 0.085) * H);
  g.lineTo(0.7 * W, (1 - 0.085) * H);
  g.lineTo(0.62 * W, (1 - 0.06) * H);
  g.lineTo(0.38 * W, (1 - 0.06) * H);
  g.closePath();
  g.fill();
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  textures.set(key, t);
  return t;
}

/** Cabin windows lit warm white at dusk and night (black elsewhere): the window line is the same on every livery. */
function cabinGlow(): THREE.CanvasTexture {
  let t = textures.get('glow');
  if (t) return t;
  const W = 512;
  const H = 2048;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000000';
  g.fillRect(0, 0, W, H);
  // as the window band in skin(); a few blinds down, so the line is not one even stripe
  let seed = 7;
  for (const u of [0.29, 0.71])
    for (let v = 0.17; v < 0.8; v += 0.0105) {
      seed = (seed * 16807) % 2147483647;
      g.fillStyle = seed % 9 === 0 ? '#2a2218' : '#ffe4b5';
      g.fillRect((u - 0.007) * W, (1 - v - 0.005) * H, 0.014 * W, 0.005 * H);
    }
  // faint cockpit instrument glow on the windshield
  g.fillStyle = '#5c7264';
  g.beginPath();
  g.moveTo(0.3 * W, (1 - 0.085) * H);
  g.lineTo(0.7 * W, (1 - 0.085) * H);
  g.lineTo(0.62 * W, (1 - 0.06) * H);
  g.lineTo(0.38 * W, (1 - 0.06) * H);
  g.closePath();
  g.fill();
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  textures.set('glow', t);
  return t;
}

/** Cabin window glow (0 by day; boosted above buildings' window strength so tiny windows read under ACES tone mapping). */
let glow = 0;
const CABIN_GLOW_SCALE = 2.2;
export function setCabinGlow(k: number) {
  glow = k * CABIN_GLOW_SCALE;
  for (const [key, m] of mats)
    if (key.startsWith('skin|')) (m as THREE.MeshStandardMaterial).emissiveIntensity = glow;
}

const mats = new Map<string, THREE.Material>();
function paint(color: string, roughness = 0.42): THREE.MeshStandardMaterial {
  const key = `${color}|${roughness}`;
  let m = mats.get(key) as THREE.MeshStandardMaterial | undefined;
  if (!m)
    mats.set(
      key,
      (m = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05, side: THREE.DoubleSide })),
    );
  return m;
}

/** A flat, slightly rounded surface (wing, tailplane, fin) from a planform outline. */
function surface(pts: [number, number][], thick: number, mat: THREE.Material): THREE.Mesh {
  const s = new THREE.Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: thick,
    bevelEnabled: true,
    bevelThickness: thick * 0.45,
    bevelSize: thick * 0.9,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -thick / 2);
  return new THREE.Mesh(geo, mat);
}

/** Nose points to -z, wings along x, y up. Origin on the fuselage centreline at mid-length. */
/** `lo`: about 40% of the triangles, for parked aircraft seen from the cab. */
export function buildAircraft(type: string, airline: string, lo = false): AircraftMesh {
  const q = (n: number) => (lo ? Math.max(6, Math.round(n / 1.6)) : n);
  const T = airframe(type);
  const livery = liveryFor(airline);
  const r = T.d / 2;
  const L = T.len;
  const g = new THREE.Group() as AircraftMesh;
  const grey = paint('#c3cad2', 0.5);
  const dark = paint('#23282f', 0.9);
  let metal = mats.get('metal');
  if (!metal)
    mats.set(
      'metal',
      (metal = new THREE.MeshStandardMaterial({ color: '#b8bec6', roughness: 0.3, metalness: 0.8 })),
    );

  // fuselage: revolve a profile, then droop the nose and sweep the tail up
  const N = q(48);
  const prof: THREE.Vector2[] = [];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    let rad = r;
    if (s < 0.12) rad = r * Math.pow(Math.sin((s / 0.12) * Math.PI * 0.5), 0.62);
    else if (s > 0.66) rad = r * Math.max(0.05, Math.cos(((s - 0.66) / 0.34) * Math.PI * 0.5) ** 0.75);
    prof.push(new THREE.Vector2(Math.max(rad, 0.02), (s - 0.5) * L));
  }
  const fg = new THREE.LatheGeometry(prof, q(28));
  fg.rotateX(Math.PI / 2);
  const pos = fg.attributes.position!;
  for (let i = 0; i < pos.count; i++) {
    const s = pos.getZ(i) / L + 0.5;
    if (s > 0.66) pos.setY(i, pos.getY(i) + ((s - 0.66) / 0.34) ** 1.6 * r * 0.78);
    if (s < 0.1) pos.setY(i, pos.getY(i) - (1 - s / 0.1) ** 2 * r * 0.22);
  }
  fg.computeVertexNormals();
  const skinKey = `skin|${livery.body ?? ''}|${livery.cheat ?? ''}`;
  let body = mats.get(skinKey);
  if (!body)
    mats.set(
      skinKey,
      (body = new THREE.MeshStandardMaterial({
        map: skin(livery),
        emissive: '#ffffff',
        emissiveMap: cabinGlow(),
        emissiveIntensity: glow,
        roughness: 0.42,
        metalness: 0.05,
        side: THREE.DoubleSide,
      })),
    );
  g.add(new THREE.Mesh(fg, body));

  const semi = T.span / 2;
  const rootC = L * (T.prop ? 0.16 : 0.205);
  const tipC = rootC * (T.prop ? 0.6 : 0.27);
  const sweep = semi * (T.prop ? 0.06 : 0.52);
  const wingZ = -L * (T.prop ? 0.06 : 0.115);
  const wingY = -r * 0.55;
  const gear = new THREE.Group();
  g.add(gear);
  // nav lights: red on the left tip, green on the right, white tail; red beacons top and bottom; white strobes
  const nav = emptyLights();
  const tipY = wingY + semi * 0.09;
  const tipZ = wingZ + sweep;
  addLight(nav, -semi, tipY, tipZ, LIGHT.red, 2.6);
  addLight(nav, semi, tipY, tipZ, LIGHT.green, 2.6);
  addLight(nav, 0, r * 0.3, L * 0.5, LIGHT.white, 2.2);
  addLight(nav, 0, r * 1.02, -L * 0.05, LIGHT.red, 3.2, 1);
  addLight(nav, 0, -r * 1.0, -L * 0.1, LIGHT.red, 3.2, 1);
  addLight(nav, -semi, tipY, tipZ + tipC, [1, 1, 1], 4, 2);
  addLight(nav, semi, tipY, tipZ + tipC, [1, 1, 1], 4, 2);
  // landing and taxi lights: what you see first of an arrival at night
  const landing = emptyLights();
  addLight(landing, 0, -r * 0.7, -L * 0.36, [1, 0.97, 0.9], 9);
  for (const side of [1, -1])
    addLight(landing, side * r * 1.6, wingY, wingZ + rootC * 0.1, [1, 0.97, 0.9], 7);
  g.userData = {
    gear,
    wheelBase: r * 0.6 + T.gearH + 0.28,
    len: L,
    span: T.span,
    lights: { nav, landing },
  };

  for (const side of [1, -1]) {
    const wing = surface(
      [
        [0, 0],
        [semi * 0.34, sweep * 0.34],
        [semi, sweep],
        [semi, sweep + tipC],
        [semi * 0.34, sweep * 0.34 + rootC * 0.62],
        [0, rootC],
      ],
      Math.max(0.12, r * 0.15),
      grey,
    );
    wing.rotation.x = Math.PI / 2;
    wing.scale.x = side;
    wing.position.set(0, wingY, wingZ);
    wing.rotation.z = side * -0.09; // dihedral
    g.add(wing);

    // flap-track fairings: slim pods under the trailing edge
    if (!T.prop && !lo)
      for (const f of [0.22, 0.45, 0.68]) {
        const pod = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), grey);
        const chord = rootC + (tipC - rootC) * f;
        pod.scale.set(r * 0.08, r * 0.1, chord * 0.32);
        pod.position.set(
          side * semi * f,
          wingY + semi * 0.09 * f - r * 0.08,
          wingZ + sweep * f + chord * 0.95,
        );
        g.add(pod);
      }

    if (!T.prop) {
      // small upturned wingtip in the tail colour
      const h = T.span * 0.04;
      const tip = surface(
        [
          [0, 0],
          [tipC * 0.75, h],
          [tipC * 1.05, h],
          [tipC, 0],
        ],
        0.12,
        paint(livery.tail),
      );
      tip.rotation.y = -Math.PI / 2;
      tip.rotation.z = side * -0.2;
      tip.position.set(side * semi, wingY + semi * 0.09, wingZ + sweep);
      g.add(tip);
    }

    const ss = T.span * 0.19;
    const stab = surface(
      [
        [0, 0],
        [ss, ss * 0.62],
        [ss, ss * 0.62 + L * 0.045],
        [0, L * 0.105],
      ],
      Math.max(0.1, r * 0.1),
      grey,
    );
    stab.rotation.x = Math.PI / 2;
    stab.scale.x = side;
    stab.position.set(0, r * 0.55, L * 0.385);
    stab.rotation.z = side * -0.1;
    g.add(stab);

    // underwing engines: one or two per side
    const stations = T.prop ? [] : T.engines === 4 ? [0.3, 0.55] : [0.33];
    for (const st of stations) {
      const eR = T.engD / 2;
      const eL = T.engL;
      const ep: THREE.Vector2[] = [];
      const EN = q(12);
      for (let i = 0; i <= EN; i++) {
        const s = i / EN;
        const lip = 0.86 + 0.14 * Math.sin(Math.min(1, s / 0.3) * Math.PI * 0.5);
        ep.push(new THREE.Vector2(eR * lip * (s > 0.6 ? 1 - (s - 0.6) * 0.75 : 1), (s - 0.5) * eL));
      }
      const eg = new THREE.LatheGeometry(ep, q(18));
      eg.rotateX(Math.PI / 2);
      const ex = side * semi * st;
      const ey = wingY + Math.sin(0.09) * Math.abs(ex) - eR * 0.95; // follow the dihedral up to the wing
      const ez = wingZ + sweep * st - eL * 0.25;
      const eng = new THREE.Mesh(eg, paint(livery.cowl, 0.35));
      eng.position.set(ex, ey, ez);
      const fan = new THREE.Mesh(new THREE.CircleGeometry(eR * 0.84, q(18)), dark);
      fan.position.set(ex, ey, ez - eL * 0.47);
      // bare metal intake lip and a cone out of the exhaust
      const lip = new THREE.Mesh(new THREE.TorusGeometry(eR * 0.88, eR * 0.07, q(6), q(18)), metal);
      lip.position.set(ex, ey, ez - eL * 0.5);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(eR * 0.45, eL * 0.35, q(12)), metal);
      cone.rotation.x = Math.PI / 2;
      cone.position.set(ex, ey, ez + eL * 0.6);
      // pylon: a low swept blade from the back half of the cowl up into the wing
      const pylon = surface(
        [
          [eL * 0.1, 0],
          [eL * 0.65, 0],
          [eL * 0.75, eR * 0.12],
          [eL * 0.3, eR * 0.12],
        ],
        0.12,
        grey,
      );
      pylon.rotation.y = -Math.PI / 2;
      pylon.position.set(ex, ey + eR * 0.8, ez);
      g.add(eng, fan, lip, cone, pylon);
    }

    // main gear
    const wheelR = Math.max(0.25, r * 0.3);
    const strut = new THREE.Mesh(
      new THREE.CylinderGeometry(wheelR * 0.28, wheelR * 0.28, T.gearH, q(8)),
      grey,
    );
    strut.position.set(side * r * 1.75, -r * 0.6 - T.gearH / 2, L * 0.03);
    gear.add(strut);
    for (const dz of T.prop ? [0] : [-wheelR * 1.3, wheelR * 1.3]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(wheelR, wheelR, wheelR * 1.5, q(14)), dark);
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(side * r * 1.75, -r * 0.6 - T.gearH + wheelR * 0.5, L * 0.03 + dz);
      gear.add(wheel);
    }
  }

  // nose gear
  {
    const wheelR = Math.max(0.2, r * 0.22);
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(wheelR * 0.3, wheelR * 0.3, T.gearH, q(8)), grey);
    strut.position.set(0, -r * 0.6 - T.gearH / 2, -L * 0.36);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(wheelR, wheelR, wheelR * 1.6, q(14)), dark);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(0, -r * 0.6 - T.gearH + wheelR * 0.35, -L * 0.36);
    gear.add(strut, wheel);
  }

  if (T.prop) {
    let discMat = mats.get('disc');
    if (!discMat)
      mats.set(
        'disc',
        (discMat = new THREE.MeshBasicMaterial({
          color: '#30363e',
          transparent: true,
          opacity: 0.35,
          side: THREE.DoubleSide,
        })),
      );
    const disc = new THREE.Mesh(new THREE.CircleGeometry(T.engD * 1.25, 20), discMat);
    disc.position.set(0, -r * 0.2, -L * 0.5 - 0.1);
    g.add(disc);
  }

  const fin = surface(
    [
      [0, 0],
      [T.fin * 0.95, T.fin],
      [T.fin * 0.95 + L * 0.06, T.fin],
      [L * 0.16, 0],
    ],
    Math.max(0.12, r * 0.12),
    paint(livery.tail),
  );
  fin.rotation.y = -Math.PI / 2;
  fin.position.set(0, r * 0.95, L * 0.3);
  g.add(fin);
  // dorsal fillet blending the fin into the top of the fuselage
  const fillet = surface(
    [
      [-L * 0.07, 0],
      [T.fin * 0.14, T.fin * 0.15],
      [L * 0.06, 0],
    ],
    Math.max(0.1, r * 0.08),
    paint(livery.tail),
  );
  fillet.rotation.y = -Math.PI / 2;
  fillet.position.set(0, r * 0.95, L * 0.3);
  // wing-to-body fairing: the belly bulge under the wing root
  const belly = new THREE.Mesh(new THREE.SphereGeometry(1, q(20), q(10)), paint('#d3d9df', 0.45));
  belly.scale.set(r * 0.92, r * 0.5, rootC * 0.85);
  belly.position.set(0, -r * 0.55, wingZ + rootC * 0.45);
  g.add(fillet, belly);
  return g;
}

/** Mirrored parts (scale -1) baked into a geometry face the wrong way: swap two corners of each triangle. */
function flipWinding(geo: THREE.BufferGeometry) {
  for (const attr of Object.values(geo.attributes) as THREE.BufferAttribute[]) {
    const a = attr.array;
    const n = attr.itemSize;
    for (let t = 0; t < attr.count; t += 3)
      for (let k = 0; k < n; k++) {
        const i = (t + 1) * n + k;
        const j = (t + 2) * n + k;
        [a[i], a[j]] = [a[j]!, a[i]!];
      }
  }
}

export type Part = { geo: THREE.BufferGeometry; mat: THREE.Material };

/** The visible meshes under `root` merged into one geometry per material, in root's frame; frees their geometry. */
export function mergeByMaterial(root: THREE.Object3D): Part[] {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const local = new THREE.Matrix4();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible) return;
    local.multiplyMatrices(inv, m.matrixWorld);
    const geo = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(local);
    for (const k of Object.keys(geo.attributes))
      if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
    if (local.determinant() < 0) flipWinding(geo);
    if (!geo.attributes.uv)
      geo.setAttribute(
        'uv',
        new THREE.BufferAttribute(new Float32Array(geo.attributes.position!.count * 2), 2),
      );
    const mat = m.material as THREE.Material;
    (byMat.get(mat) ?? byMat.set(mat, []).get(mat)!).push(geo);
  });
  root.traverse((o) => (o as THREE.Mesh).isMesh && (o as THREE.Mesh).geometry.dispose());
  return [...byMat].map(([mat, geos]) => {
    const geo = mergeGeometries(geos)!;
    geos.forEach((x) => x.dispose());
    return { geo, mat };
  });
}

/** One merged model per type and livery, shared by every live aircraft of that kind. */
const models = new Map<string, { body: Part[]; gear: Part[]; data: AircraftMesh['userData'] }>();

/**
 * A live aircraft in about ten draw calls: the airframe merged by material, the gear (shown or hidden)
 * merged on its own. Geometry is shared per type and livery, so callers must not dispose it.
 */
export function liveAircraft(type: string, airline: string): AircraftMesh {
  const key = `${type}|${airline}`;
  let t = models.get(key);
  if (!t) {
    const src = buildAircraft(type, airline);
    const gear = src.userData.gear;
    src.remove(gear);
    t = { body: mergeByMaterial(src), gear: mergeByMaterial(gear), data: src.userData };
    models.set(key, t);
  }
  const g = new THREE.Group() as AircraftMesh;
  const gear = new THREE.Group();
  for (const p of t.body) g.add(new THREE.Mesh(p.geo, p.mat));
  for (const p of t.gear) gear.add(new THREE.Mesh(p.geo, p.mat));
  g.add(gear);
  g.userData = { ...t.data, gear };
  return g;
}

/** Free the shared textures, materials and models (when the tower view closes). */
export function disposeAircraftAssets() {
  for (const t of textures.values()) t.dispose();
  for (const m of mats.values()) m.dispose();
  for (const m of models.values()) for (const p of [...m.body, ...m.gear]) p.geo.dispose();
  textures.clear();
  mats.clear();
  models.clear();
}
