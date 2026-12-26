import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

/** Written for Schiphol on purpose: its lessons and drills, the tower view, and how the voice says its name. */
const SCHIPHOL_ONLY = [
  'game/tutorials.ts',
  'game/scenarios.ts',
  'game/drills.ts',
  'speech/tts.worker.ts',
  'render/tower3d/',
];

test('no Schiphol names, runways or fixes in the code the other airports use', () => {
  const found = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => /\.tsx?$/.test(f) && !SCHIPHOL_ONLY.some((x) => f.startsWith(x)))
    .flatMap((f) =>
      readFileSync(`src/${f}`, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/.*$/gm, '')
        .split('\n')
        .filter((l) => /Schiphol|Amsterdam|\b(ARTIP|RIVER|SUGOL|LEKKO|SPL|S7E|18R|36L)\b/.test(l))
        .map((l) => `${f}: ${l.trim()}`),
    );
  expect(found).toEqual([]);
});
