import { expect, test } from 'vitest';
import { AIRPORTS, EHAM, runwayById } from '../src/core';
import { SCENARIOS, scenariosFor } from '../src/game/scenarios';
import { menuTabs } from '../src/ui/overlays';

test('EHAM can play every scenario, in order', () => {
  expect(scenariosFor(EHAM)).toEqual(SCENARIOS);
  expect(scenariosFor(AIRPORTS.EHAM!)).toEqual(SCENARIOS);
});

// no lessons (they are written for Schiphol) and no tower (no cab, no exits)
const bare = { ...EHAM, icao: 'TEST', towers: [] };

test('an airport without lessons or a tower keeps only free play and the Pro scenarios', () => {
  expect(scenariosFor(bare).map((s) => s.id)).toEqual(['free', 'pro-light', 'pro-medium', 'pro-peak']);
});

test('the menu shows every tab at EHAM', () => {
  expect(menuTabs(scenariosFor(EHAM)).map((t) => t.id)).toEqual(['radar', 'tower', 'free', 'pro']);
});

test('the menu shows only free play and Professional where there are no lessons or tower', () => {
  expect(menuTabs(scenariosFor(bare)).map((t) => t.id)).toEqual(['free', 'pro']);
});

test('scenariosFor turns winds to the landing runway heading', () => {
  const ap = { ...EHAM, config: { ...EHAM.config, landing: '27' } };
  const ehamHdg = runwayById(EHAM, EHAM.config.landing).heading;
  const apHdg = runwayById(ap, ap.config.landing).heading;
  const diff = apHdg - ehamHdg;
  const base = SCENARIOS.find((s) => s.id === 'pro-light')!;
  const got = scenariosFor(ap).find((s) => s.id === 'pro-light')!;
  let dir = Math.round((base.wind!.dir + diff) / 10) * 10;
  dir = ((dir % 360) + 360) % 360;
  if (dir === 0) dir = 360;
  expect(got.wind?.dir).toBe(dir);
  expect(got.wind?.speed).toBe(base.wind!.speed);
  // about 90 degrees (18R is 183°, 27 is 267°)
  expect(Math.abs(diff)).toBeGreaterThan(80);
  expect(Math.abs(diff)).toBeLessThan(100);
});
