import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { scenarioById } from '../src/game/scenarios';
import { Session, cloudText } from '../src/game/session';
import { DEFAULT_SETTINGS } from '../src/game/settings';
import type { Scenario } from '../src/game/scenarios';
import type { SimEvent } from '../src/core';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Advance wall clock and sim together until the frequency is quiet. */
async function settle(s: Session, ms = 15000) {
  for (let t = 0; t < ms; t += 100) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
}

const tutorial = (id: string, settings = DEFAULT_SETTINGS) => new Session(scenarioById(id), settings);
/** Lesson 5's Pro setup without the lesson (lessons switch readback errors off). */
const pro = (settings = DEFAULT_SETTINGS) =>
  new Session({ ...scenarioById('tut-handoff'), lesson: undefined }, settings);

test('typed command → readback → aircraft flies it', async () => {
  const s = tutorial('tut-heading');
  s.transmit('KLM1426, turn left heading 180', 'typed');
  await settle(s);
  const ac = s.sim.byCallsign('KLM1426')!;
  expect(ac.tgtHdg).toBe(180);
  expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Left heading 180, KLM1426')).toBe(true);
  expect(s.stats.phraseSum).toBe(100);
});

test('Approach: a go-around Tower starts comes with a landline call; listeners hear the sim events', async () => {
  const t = towerSession('beginner');
  const heard: string[] = [];
  const off = t.listen((e) => heard.push(e.type));
  await settle(t, 30000);
  expect(heard).toContain('checkIn');
  off();
  const s = pro();
  const ac = s.sim.byCallsign('KLM1426')!;
  // the sim only starts go-arounds near the runway; hand the session the event directly
  (s as unknown as { onEvent(e: SimEvent): void }).onEvent({
    type: 'goAround',
    ac,
    reason: 'runwayOccupied',
  });
  expect(
    s.log.some((e) => e.kind === 'system' && /^Tower \(landline\): KLM1426 going around/.test(e.text)),
  ).toBe(true);
});

test('unknown callsign: no action, someone asks "say again"', async () => {
  const s = tutorial('tut-heading');
  s.transmit('Speedbird 999, turn left heading 180', 'typed');
  await settle(s);
  expect(s.sim.byCallsign('KLM1426')!.tgtHdg).toBe(270);
  expect(s.log.some((e) => e.kind === 'pilot' && /say again/i.test(e.text))).toBe(true);
});

test('Pro readback error: caught by repeating the correct value', async () => {
  const s = pro({ ...DEFAULT_SETTINGS, readbackErrorRate: 1 });
  s.transmit('KLM1426, descend altitude 3000, QNH 1013', 'typed');
  await settle(s);
  expect(s.stats.readbackErrors).toBe(1);
  expect(s.sim.byCallsign('KLM1426')!.tgtAlt).not.toBe(3000); // flying the wrong value
  s.transmit('KLM1426, negative, descend altitude 3000', 'typed');
  await settle(s);
  expect(s.stats.readbackCaught).toBe(1);
  expect(s.sim.byCallsign('KLM1426')!.tgtAlt).toBe(3000);
});

test('Pro readback error: uncaught one is revealed only in the debrief', async () => {
  const s = pro({ ...DEFAULT_SETTINGS, readbackErrorRate: 1 });
  s.transmit('KLM1426, turn right heading 240', 'typed');
  await settle(s);
  const entry = s.log.find((e) => e.kind === 'pilot');
  expect(entry).toMatchObject({ rb: 'hidden' });
  await settle(s, 60000);
  expect(entry).toMatchObject({ rb: 'missed' });
});

test('Pro: talking over a pilot blocks both transmissions', async () => {
  const s = pro();
  s.transmit('KLM1426, turn right heading 240', 'typed');
  // run until the readback is on the air
  for (let i = 0; i < 50 && !s.radio.current; i++) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
  }
  expect(s.radio.current?.from).toBe('KLM1426');
  s.keyDown();
  expect(s.keyUp()).toBe(true);
  expect(s.log.some((e) => e.kind === 'system' && /talked over/.test(e.text))).toBe(true);
});

test('lesson waits for the last readback to finish before ending', async () => {
  const s = tutorial('tut-heading');
  s.lessonStep = 2; // last step: proceed direct SPL
  s.transmit('KLM1426, proceed direct SPL', 'typed');
  let sawReadback = false;
  for (let i = 0; i < 200 && !s.finished; i++) {
    await vi.advanceTimersByTimeAsync(100);
    s.update(100);
    if (s.radio.current) {
      sawReadback = true;
      expect(s.finished).toBe(false);
    }
  }
  expect(sawReadback).toBe(true);
  expect(s.finished).toBe(true);
  expect(s.log.some((e) => e.kind === 'pilot' && e.text === 'Direct SPL, KLM1426')).toBe(true);
});

/** A tower scenario with only the aircraft given: KLM1200 6 NM out, plus `extra`. */
function towerSession(mode: 'beginner' | 'pro', extra: NonNullable<Scenario['spawns']> = []) {
  const base = scenarioById('tower-free');
  return new Session(
    {
      ...base,
      mode,
      seed: 5,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      spawns: [base.spawns![0]!, ...extra],
    },
    DEFAULT_SETTINGS,
  );
}
const DEP = { at: 0, kind: 'departure' as const, callsign: 'TRA6015', type: 'B738', route: 'LEKKO' };
const said = (s: Session, re: RegExp) => s.log.some((e) => e.kind === 'pilot' && re.test(e.text));
async function settleUntil(s: Session, done: () => boolean, maxS = 300) {
  for (let t = 0; t < maxS && !done(); t += 2) await settle(s, 2000);
}
/** Like a player: wait for a quiet frequency, then transmit (Pro blocks talking over a pilot). */
async function say(s: Session, text: string) {
  await settleUntil(s, () => !s.radio.current && !s.radio.waiting, 60);
  s.transmit(text, 'typed');
}

test('tower: arrival calls, cleared to land, vacates via V3 to Ground; departure lines up, goes, to Departure', async () => {
  const s = towerSession('pro', [DEP]);
  await settle(s, 10000);
  expect(s.station.name).toBe('Schiphol Tower');
  expect(said(s, /^Schiphol Tower, KLM1200, ILS 18R$/)).toBe(true);
  expect(said(s, /^Schiphol Tower, TRA6015, holding point S7E, ready for departure$/)).toBe(true);

  await say(s, 'KLM1200, runway 18R, wind 200 degrees 12 knots, cleared to land');
  await say(s, 'TRA6015, runway 24, line up and wait');
  await settle(s);
  expect(said(s, /^Runway 18R, cleared to land, KLM1200$/)).toBe(true);
  expect(said(s, /^Runway 24, line up and wait, TRA6015$/)).toBe(true);
  // "when vacated contact Ground", given on final
  await say(s, 'KLM1200, vacate left via V3, when vacated contact ground 121.560');
  await settle(s);
  expect(said(s, /^Vacate left via V3, Schiphol Ground 121.560, KLM1200$/)).toBe(true);

  const dep = s.sim.byCallsign('TRA6015')!;
  await settleUntil(s, () => dep.nav.mode === 'lineup' && dep.nav.ready);
  await say(s, 'TRA6015, runway 24, wind 200 degrees 12 knots, cleared for take-off');
  await settleUntil(s, () => dep.alt > 400);
  await say(s, 'TRA6015, contact departure 119.055');
  await settle(s);
  expect(dep.comms).toBe('departure');
  await settleUntil(s, () => !s.sim.byCallsign('KLM1200'));
  expect(s.stats).toMatchObject({
    landed: 1,
    departuresOut: 1,
    departed: 1,
    goArounds: 0,
    missedHandoffs: 0,
    runwayIncursions: 0,
  });
  // all standard phraseology
  expect(s.stats.phraseSum).toBe(100 * s.stats.transmissions);
});

test('tower: conditional line-up waits behind the departing traffic; wrong type is "not in sight"', async () => {
  const DEP2 = { at: 5, kind: 'departure' as const, callsign: 'KLM1520', type: 'E190', route: 'LEKKO' };
  const s = towerSession('beginner', [DEP, DEP2]);
  await settle(s, 10000);
  await say(s, 'TRA6015, runway 24, line up and wait');
  const lead = s.sim.byCallsign('TRA6015')!;
  const next = s.sim.byCallsign('KLM1520')!;
  // the next one moves up and calls ready once the leader has left the queue
  await settleUntil(s, () => said(s, /KLM1520, holding point S7E, ready for departure$/));
  await say(s, 'KLM1520, behind the departing A320, runway 24, line up and wait, behind');
  await settle(s);
  expect(said(s, /^Unable, traffic not in sight, KLM1520$/)).toBe(true);
  await say(s, 'KLM1520, behind the departing Boeing 737, runway 24, line up and wait, behind');
  await settle(s);
  expect(said(s, /^Behind the departing Boeing 737, runway 24, line up and wait, behind, KLM1520$/)).toBe(
    true,
  );
  expect(next.lineUpBehind).toBe(lead.id);
  await settleUntil(s, () => lead.nav.mode === 'lineup' && lead.nav.ready);
  await settle(s, 20000);
  // still waiting at the holding point while the leader sits on the runway
  expect(['holding', 'taxi']).toContain(next.nav.mode);
  expect(next.phase).not.toBe('lineup');
  await say(s, 'TRA6015, runway 24, wind 200 degrees 12 knots, cleared for take-off');
  await settleUntil(s, () => next.phase === 'lineup');
  expect(lead.nav.mode === 'takeoff' || lead.alt > 100).toBe(true);
  expect(next.lineUpBehind).toBeUndefined();
  expect(s.stats.runwayIncursions).toBe(0);
});

test('tower Pro readback errors: a misheard runway is caught with "negative"; a misheard exit is flown', async () => {
  const s = towerSession('pro');
  s.settings.readbackErrorRate = 1;
  await settle(s, 10000);
  await say(s, 'KLM1200, runway 18R, wind 200 degrees 12 knots, cleared to land');
  await settle(s);
  expect(said(s, /^Runway 18L, cleared to land, KLM1200$/)).toBe(true);
  expect(s.stats.readbackErrors).toBe(1);
  await say(s, 'KLM1200, negative, runway 18R, wind 200 degrees 12 knots, cleared to land');
  await settle(s);
  expect(s.stats.readbackCaught).toBe(1);
  const ac = s.sim.byCallsign('KLM1200')!;
  expect(ac.landClear).toBe(true);
  // the exit: nobody says "negative", so the pilot takes the one it read back
  await say(s, 'KLM1200, vacate left via V3, when vacated contact ground 121.560');
  await settle(s);
  const rb = s.log.filter((e) => e.kind === 'pilot' && /^Vacate left via (V2|V4)/.test(e.text));
  expect(rb).toHaveLength(1);
  expect(ac.vacate?.exit).toBe(/V2|V4/.exec(rb[0]!.text)![0]);
  await settle(s, 60000);
  expect(rb[0]).toMatchObject({ rb: 'missed' });
});

test('tower Pro: no landing clearance means a go-around; missed handoffs to Ground and Departure', async () => {
  const s = towerSession('pro', [DEP]);
  await settleUntil(s, () => s.stats.goArounds > 0);
  expect(s.stats.goArounds).toBe(1);
  expect(s.log.some((e) => e.kind === 'system' && /no landing clearance/.test(e.text))).toBe(true);
  // the departure: take-off, never handed off
  await say(s, 'TRA6015, runway 24, wind 200 degrees 12 knots, cleared for take-off');
  await settleUntil(s, () => s.stats.missedHandoffs > 0);
  expect(s.stats.missedHandoffs).toBe(1);
  expect(s.stats.departuresOut).toBe(1);
  // the go-around comes back about 4 minutes later and calls again
  await settleUntil(
    s,
    () => s.log.filter((e) => e.kind === 'pilot' && /KLM1200, ILS 18R/.test(e.text)).length > 1,
    600,
  );
  await say(s, 'KLM1200, runway 18R, wind 200 degrees 12 knots, cleared to land');
  await settleUntil(s, () => s.stats.landed > 0 && !s.sim.byCallsign('KLM1200'), 600);
  // landed and vacated without "contact Ground"
  expect(s.stats.missedHandoffs).toBe(2);
  expect(s.stats.runwayIncursions).toBe(0);
});

test('debrief replay: positions every 2 s and a mark at each fault', async () => {
  const s = towerSession('pro', [DEP]);
  await settleUntil(s, () => s.stats.goArounds > 0);
  const f = s.replay;
  expect(f.length).toBeGreaterThan(10);
  expect(f[1]!.t - f[0]!.t).toBeCloseTo(2);
  expect(f.at(-1)!.ac.some((a) => a.cs === 'KLM1200')).toBe(true);
  const mark = s.replayMarks.find((m) => /no landing clearance/.test(m.text));
  expect(mark?.tone).toBe('bad');
  expect(mark!.t).toBeLessThanOrEqual(f.at(-1)!.t + 2);
});

test('tower: go-around with the runway free is noted; Beginner warns before a clearance onto an occupied runway', async () => {
  const s = towerSession('beginner', [
    { ...DEP },
    { at: 0, kind: 'departure', callsign: 'KLM1717', type: 'B738', route: 'LOPIK' },
  ]);
  await settle(s, 10000);
  await say(s, 'KLM1200, go around');
  await settle(s);
  expect(s.stats.unnecessaryGoArounds).toBe(1);
  await say(s, 'TRA6015, runway 24, line up and wait');
  await settle(s, 30000);
  expect(s.warning(s.hear('TRA6015, runway 24, cleared for take-off'))).toBeNull();
  // KLM1717 is next; with TRA6015 lined up, its take-off clearance gets a warning
  await settleUntil(s, () => s.sim.byCallsign('KLM1717')!.comms === 'tower');
  expect(s.warning(s.hear('KLM1717, runway 24, cleared for take-off'))).toBe('TRA6015 is still on runway 24');
  // half-said runways while still talking: no warning, no crash
  expect(s.warning(s.hear('KLM1717, cleared for take-off runway 2'))).toBeNull();
  expect(s.warning(s.hear('KLM1200, cleared to land runway 1'))).toBeNull();
});

test('hand-off frequencies on the desk: Ground and Departure in the tower, Tower and Radar at Approach', () => {
  expect(towerSession('beginner').handoffs.map((f) => `${f.short} ${f.mhz}`)).toEqual([
    'Ground 121.560',
    'Departure 119.055',
  ]);
  expect(pro().handoffs.map((f) => `${f.short} ${f.mhz}`)).toEqual(['Tower 118.280', 'Radar 125.750']);
});

test('priority: random arrivals ask for it; tower hears it on the landline; its go-around costs extra', async () => {
  const sim = new Session(
    { ...scenarioById('pro-light'), traffic: { arrivalsPerHour: 60, departuresPerHour: 0, priority: 1 } },
    DEFAULT_SETTINGS,
  ).sim;
  for (let t = 0; t < 600; t += 0.5) sim.step();
  expect(sim.aircraft.filter((a) => a.kind === 'arrival').length).toBeGreaterThan(3);
  expect(sim.aircraft.every((a) => a.kind !== 'arrival' || a.priority)).toBe(true);

  const base = scenarioById('tower-free');
  const s = new Session(
    {
      ...base,
      mode: 'pro',
      seed: 5,
      traffic: { arrivalsPerHour: 0, departuresPerHour: 0 },
      spawns: [{ ...base.spawns![0]!, priority: 'medical' }],
    },
    DEFAULT_SETTINGS,
  );
  await settleUntil(s, () => s.stats.goArounds > 0);
  expect(
    s.log.some((e) => e.kind === 'system' && /^Approach \(landline\): KLM1200 is PAN PAN/.test(e.text)),
  ).toBe(true);
  expect(s.stats.priorityGoArounds).toBe(1);
});

test('cloud: report text; the player chooses it only where the scenario sets no weather', () => {
  expect([cloudText(null), cloudText(2500), cloudText(400)]).toEqual(['no ceiling', 'BKN025', 'OVC004']);
  const free = new Session(scenarioById('tower-free'), DEFAULT_SETTINGS);
  free.setCeiling(1000);
  expect(free.ceilingFt).toBe(1000);
  const low = new Session(scenarioById('tower-pro-cloud'), DEFAULT_SETTINGS);
  expect(low.ceilingFt).toBe(400);
  low.setCeiling(null);
  low.setVisibility(10000);
  expect([low.ceilingFt, low.visibilityM]).toEqual([400, 3000]);
});

test('readback drill: about a third of readbacks are wrong, and a missed one is announced at once', async () => {
  const s = new Session(scenarioById('drill-readback'), DEFAULT_SETTINGS);
  await settle(s, 3000);
  let ok = 0;
  // a new heading each time: repeating one would count as catching an earlier error
  for (let i = 0; i < 12; i++) {
    s.transmit(`${i % 2 ? 'BAW432' : 'EZY81Q'}, turn left heading ${200 + i * 5}`, 'typed');
    await settle(s, 4000);
    if (s.log.some((e) => e.kind === 'pilot' && e.rb === 'ok')) ok++;
  }
  expect(s.stats.readbackErrors).toBeGreaterThanOrEqual(1);
  expect(s.stats.readbackCaught).toBe(0);
  expect(ok).toBe(0); // no ✓ marks: they would give the wrong ones away
  await settle(s, 50000);
  expect(s.log.some((e) => e.kind === 'system' && e.text.startsWith('Missed readback error, '))).toBe(true);
});

test('free play: a new ATIS after 8–14 minutes, and pilots need the new QNH', async () => {
  const s = new Session(scenarioById('free'), DEFAULT_SETTINGS);
  const atis = s.sim.atis;
  s.sim.spawn({ kind: 'arrival', callsign: 'KLM9', type: 'B738', onFrequency: true });
  s.transmit('KLM9, descend altitude 3000, QNH 1013', 'typed');
  await settle(s, 5000);
  expect(s.sim.byCallsign('KLM9')!.qnhGiven).toBe(true);
  const qnh = s.sim.qnh;
  s.setSpeed(8);
  for (let i = 0; i < 15 * 60 * 4 && s.sim.atis === atis; i++) s.update(250 / 8 + 0.01);
  expect(s.sim.atis).not.toBe(atis);
  expect(
    s.log.some((e) => e.kind === 'system' && e.text.startsWith(`New ATIS, information ${s.sim.atis}`)),
  ).toBe(true);
  if (s.sim.qnh !== qnh) expect(s.sim.byCallsign('KLM9')?.qnhGiven ?? false).toBe(false);
});

test('Pro: a pilot asks for descent; a descent answers it, and so does "unable"', async () => {
  const s = pro();
  s.setSpeed(8);
  const ask = async (cs: string) => {
    s.sim.spawn({ kind: 'arrival', callsign: cs, type: 'B738', alt: 9000, onFrequency: true });
    s.transmit(`${cs}, identified`, 'typed');
    for (
      let i = 0;
      i < 400 && !s.log.some((e) => e.kind === 'pilot' && e.text === `${cs}, request descent`);
      i++
    )
      await settle(s, 1000);
    expect(s.log.some((e) => e.kind === 'pilot' && e.text === `${cs}, request descent`)).toBe(true);
    await settle(s, 3000); // let the pilot finish: talking over them garbles both in Pro
  };
  await ask('KLM71');
  s.transmit('KLM71, descend flight level 70', 'typed');
  await settle(s, 3000);
  expect(s.stats.requestsAnswered).toBe(1);
  s.sim.command('KLM71', [{ type: 'handoff', to: 'tower' }]);
  await ask('KLM72');
  s.transmit('KLM72, unable', 'typed');
  await settle(s, 3000);
  expect(s.log.at(-1)).toMatchObject({ kind: 'pilot', text: 'Roger, KLM72' });
  expect(s.stats).toMatchObject({ requestsAnswered: 2, requestsIgnored: 0 });
});
