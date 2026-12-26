import { expect, test } from 'vitest';
import { AIRPORTS, EHAM } from '../src/core';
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
