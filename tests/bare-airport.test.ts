import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { AIRPORTS, EHAM, type Airport } from '../src/core';

const bare: Airport = {
  ...EHAM,
  icao: 'TEST',
  name: 'Test Field',
  towers: [],
  runways: EHAM.runways.map((r) => ({ ...r, exits: undefined, entry: undefined })),
};

beforeAll(() => {
  AIRPORTS.TEST = bare;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === 'vectors.airport' ? '{"icao":"TEST"}' : null),
    setItem: () => {},
    removeItem: () => {},
  });
});

afterAll(() => {
  delete AIRPORTS.TEST;
  vi.unstubAllGlobals();
});

test('AIRPORT resolves to the bare airport from localStorage', async () => {
  const { AIRPORT } = await import('../src/game/airport');
  expect(AIRPORT).toBe(bare);
});

test('UI modules import without throwing at a bare airport', async () => {
  const modules = [
    '../src/ui/TowerView',
    '../src/ui/TowerDesk',
    '../src/ui/learn',
    '../src/ui/overlays',
    '../src/ui/panels',
    '../src/ui/realistic',
    '../src/ui/ScopeView',
    '../src/ui/drills',
  ];
  for (const m of modules) {
    await expect(import(m)).resolves.toBeTruthy();
  }
});

test('learnSections hides tower and drill for a bare airport and keeps them for EHAM', async () => {
  const { learnSections } = await import('../src/ui/learn');
  const bareIds = learnSections(bare).map((s: { id: string }) => s.id);
  expect(bareIds).not.toContain('tower');
  expect(bareIds).not.toContain('drill');
  expect(bareIds).toContain('basics');
  expect(bareIds).toContain('commands');
  const ehamIds = learnSections(EHAM).map((s: { id: string }) => s.id);
  expect(ehamIds).toContain('tower');
  expect(ehamIds).toContain('drill');
});

test('Session runs 20 simulated minutes at a bare airport with arrivals and departures', async () => {
  const { Session } = await import('../src/game/session');
  const { scenarioById } = await import('../src/game/scenarios');
  const { DEFAULT_SETTINGS } = await import('../src/game/settings');

  const s = new Session(
    { ...scenarioById('free'), seed: 7, traffic: { arrivalsPerHour: 40, departuresPerHour: 30 } },
    DEFAULT_SETTINGS,
  );

  expect(s.sim.airport.icao).toBe('TEST');
  const seenKinds = new Set<string>();
  for (let i = 0; i < 20 * 60 * 4; i++) {
    s.update(250);
    for (const ac of s.sim.aircraft) seenKinds.add(ac.kind);
  }

  expect(seenKinds.has('arrival')).toBe(true);
  expect(seenKinds.has('departure')).toBe(true);
});
