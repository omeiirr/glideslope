import { describe, expect, test } from 'vitest';
import { EGLL, Sim, TICK, bearing, dist, pointInPoly, runwayById, transitionLevel } from '../src/core';
import { approachAdvice } from '../src/game/advice';
import { hasLessons, hasTower, pickAirport } from '../src/game/airport';
import { parse } from '../src/phraseology/parser';

const CALM = { dir: 0, speed: 0 };

describe('EGLL data', () => {
  test('config, runways, fixes, holds, exits and airspace are present', () => {
    expect(EGLL.config.landing).toBe('27L');
    expect(EGLL.config.departure).toBe('27R');

    const r27L = runwayById(EGLL, '27L');
    const r27R = runwayById(EGLL, '27R');
    expect(r27L.ils).toBeTruthy();

    for (const star of EGLL.stars) {
      expect(EGLL.fixes[star.iaf]).toBeTruthy();
      for (const via of star.via) expect(EGLL.fixes[via]).toBeTruthy();
    }
    for (const fix of Object.keys(EGLL.holds)) expect(EGLL.fixes[fix]).toBeTruthy();
    for (const fix of EGLL.departures.exits) expect(EGLL.fixes[fix]).toBeTruthy();

    expect(hasTower(EGLL)).toBe(false);
    expect(hasLessons(EGLL)).toBe(false);
    expect(pickAirport('EGLL')).toBe(EGLL);

    expect(r27L.heading).toBeGreaterThan(269);
    expect(r27L.heading).toBeLessThan(271);
    expect(r27R.heading).toBeGreaterThan(269);
    expect(r27R.heading).toBeLessThan(271);

    const d = dist(r27L.pos, r27R.pos);
    expect(d).toBeGreaterThan(0.6);
    expect(d).toBeLessThan(0.9);

    for (const star of EGLL.stars) {
      expect(pointInPoly(EGLL.fixes[star.iaf]!, EGLL.airspace.poly)).toBe(true);
    }
  });

  test('transition level depends on QNH', () => {
    expect(transitionLevel(EGLL, 1035)).toBe(65);
    expect(transitionLevel(EGLL, 1013)).toBe(70);
    expect(transitionLevel(EGLL, 1000)).toBe(75);
    expect(transitionLevel(EGLL, 980)).toBe(80);
    expect(transitionLevel(EGLL, 960)).toBe(85);
    expect(transitionLevel(EGLL, 945)).toBe(90);
  });
});

describe('EGLL arrivals', () => {
  function flyFromIaf(star: (typeof EGLL.stars)[number]) {
    const rwy = runwayById(EGLL, '27L');
    const sim = new Sim(EGLL, {
      seed: 1,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      wind: CALM,
      strictIls: true,
    });
    const fix = EGLL.fixes[star.iaf]!;
    const via = EGLL.fixes[star.via[0]!]!;
    const hdg = bearing(via, fix);
    const ac = sim.spawn({
      kind: 'arrival',
      callsign: 'BAW123',
      type: 'A320',
      pos: { ...fix },
      hdg,
      alt: 7000,
      ias: 250,
      onFrequency: true,
    });
    const opts = { contacted: true, qnh: EGLL.qnh, airport: EGLL };
    const said: string[] = [];
    let landed = false;
    for (let t = 0; t < 3600 && !landed; t += TICK) {
      if (t % 10 === 0 && sim.aircraft.includes(ac) && ac.comms === 'app') {
        const a = approachAdvice(ac, rwy, opts);
        const cmds = a.say[0];
        if (cmds?.length && cmds[0]!.type !== 'handoff') {
          const key = JSON.stringify(cmds);
          if (said.at(-1) !== key) said.push(key);
          sim.command(ac.callsign, cmds);
        }
      }
      for (const e of sim.step()) {
        if (e.type === 'landed') landed = true;
        if (e.type === 'goAround') throw new Error(`go-around (${e.reason}) after ${said.join(' | ')}`);
      }
    }
    return { landed, said };
  }

  test.each(EGLL.stars.map((s) => [s.iaf, s] as const))(
    'from %s, advice lands within an hour (strict ILS, calm wind)',
    (_name, star) => {
      const r = flyFromIaf(star);
      expect(r.landed, r.said.join(' | ')).toBe(true);
    },
  );

  test('random arrivals never appear below the transition level (rounded up to 1000 ft)', () => {
    const collect = (qnh: number) => {
      const sim = new Sim(EGLL, {
        seed: 1,
        traffic: { arrivalsPerHour: 40, departuresPerHour: 0 },
        wind: CALM,
        qnh,
      });
      const alts: number[] = [];
      for (const e of sim.run(3600)) {
        if (e.type === 'spawned' && e.ac.kind === 'arrival') alts.push(e.ac.alt);
      }
      for (const ac of sim.aircraft) if (ac.kind === 'arrival') alts.push(ac.alt);
      return alts;
    };

    const at1000 = collect(1000);
    expect(at1000.length).toBeGreaterThan(0);
    expect(at1000.every((a) => a >= 8000)).toBe(true);

    const at1013 = collect(1013);
    expect(at1013.length).toBeGreaterThan(0);
    expect(at1013.every((a) => a >= 7000)).toBe(true);
  });
});

describe('EGLL departures', () => {
  test('departures from 27R never come south of the 27L final east of the airport', () => {
    const sim = new Sim(EGLL, {
      seed: 1,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 12 },
      wind: CALM,
    });
    const y27L = runwayById(EGLL, '27L').pos.y;
    for (let i = 0; i < Math.round(3600 / TICK); i++) {
      sim.step();
      for (const ac of sim.aircraft) {
        if (ac.kind === 'departure' && ac.pos.x > 1) {
          expect(ac.pos.y).toBeGreaterThan(y27L);
        }
      }
    }
  });
});

describe('EGLL phraseology', () => {
  test('BAW callsign parses at EGLL and level rules use EGLL transition level', () => {
    const ctx = {
      airport: EGLL,
      qnh: 1013,
      aircraft: [{ callsign: 'BAW123', alt: 7000, hdg: 270, ias: 250, qnhGiven: false }],
    };

    const ok = parse('BAW123, descend altitude 5000, QNH 1013', ctx);
    expect(ok.issues).toEqual([]);

    const bad = parse('BAW123, descend flight level 50', ctx);
    expect(bad.issues.length).toBeGreaterThan(0);
  });
});
