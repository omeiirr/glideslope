import { expect, test } from 'vitest';
import { EHAM } from '../src/core';
import { AIRPORT, bestKey, hasLessons, hasTower, pickAirport } from '../src/game/airport';

test('pickAirport returns EHAM for known code and falls back to EHAM otherwise', () => {
  expect(pickAirport('EHAM')).toBe(EHAM);
  for (const bad of ['XXXX', undefined, null, 5, '__proto__', 'constructor']) {
    expect(pickAirport(bad)).toBe(EHAM);
  }
});

test('AIRPORT is EHAM when there is no localStorage', () => {
  expect(AIRPORT).toBe(EHAM);
});

test('bestKey is plain scenario id at EHAM and prefixed for other airports', () => {
  expect(bestKey(EHAM, 'free')).toBe('free');
  expect(bestKey({ ...EHAM, icao: 'TEST' }, 'free')).toBe('TEST:free');
});

test('hasTower requires a cab, landing exits and a departure entry', () => {
  expect(hasTower(EHAM)).toBe(true);
  expect(hasTower({ ...EHAM, towers: [] })).toBe(false);
  expect(
    hasTower({
      ...EHAM,
      runways: EHAM.runways.map((r) => (r.id === EHAM.config.landing ? { ...r, exits: [] } : r)),
    }),
  ).toBe(false);
  expect(
    hasTower({
      ...EHAM,
      runways: EHAM.runways.map((r) => (r.id === EHAM.config.departure ? { ...r, entry: undefined } : r)),
    }),
  ).toBe(false);
});

test('hasLessons is true for EHAM and false for other airports', () => {
  expect(hasLessons(EHAM)).toBe(true);
  expect(hasLessons({ ...EHAM, icao: 'TEST' })).toBe(false);
});
