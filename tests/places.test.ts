import { expect, test } from 'vitest';
import { EHAM } from '../src/core';
import { parse, type AcContext } from '../src/phraseology/parser';
import { placeNames } from '../src/phraseology/normalize';

const aircraft: AcContext[] = [
  { callsign: 'KLM1234', alt: 3000, hdg: 180, ias: 220, qnhGiven: true, tgtAlt: 3000 },
];

test('place names come from the airport frequencies, not Schiphol', () => {
  const ap = {
    ...EHAM,
    frequencies: {
      ...EHAM.frequencies,
      approach: { name: 'Heathrow Director', mhz: '119.725' },
      tower: { name: 'Heathrow Tower', mhz: '118.500' },
      radar: { name: 'London Control', mhz: '120.525' },
    },
  };
  const ctx = { airport: ap, qnh: 1013, aircraft };

  const identify = parse('KLM1234, Heathrow Director, identified', ctx);
  expect(identify.callsign).toBe('KLM1234');
  expect(identify.commands).toEqual([{ type: 'identify' }]);
  expect(identify.issues).toEqual([]);

  const radar = parse('KLM1234, contact London Control 120.525', ctx);
  expect(radar.callsign).toBe('KLM1234');
  expect(radar.commands).toEqual([{ type: 'handoff', to: 'radar' }]);
  expect(radar.issues).toEqual([]);

  const tower = parse('KLM1234, contact Heathrow Tower 118.500', ctx);
  expect(tower.callsign).toBe('KLM1234');
  expect(tower.commands).toEqual([{ type: 'handoff', to: 'tower' }]);
  expect(tower.issues).toEqual([]);

  expect(placeNames(EHAM.frequencies)).toEqual(['schiphol', 'amsterdam']);

  const eham = parse('KLM1234, Schiphol Approach, identified', {
    airport: EHAM,
    qnh: 1013,
    aircraft,
  });
  expect(eham.callsign).toBe('KLM1234');
  expect(eham.commands).toEqual([{ type: 'identify' }]);
  expect(eham.issues).toEqual([]);
});
