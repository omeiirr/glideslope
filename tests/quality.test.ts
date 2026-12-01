import { expect, test } from 'vitest';
import { AutoQuality } from '../src/render/tower3d/quality';

const feed = (a: AutoQuality, ms: number, n: number) => {
  for (let i = 0; i < n; i++) a.frame(ms);
};
/** Frames for `w` measurement windows plus the warm-up. */
const windows = (w: number) => 60 + 90 * w;

test('Auto keeps High when frames are fast', () => {
  const a = new AutoQuality();
  feed(a, 16.7, 2000);
  expect(a.level).toBe('high');
});

test('Auto steps down while slow, then settles', () => {
  const a = new AutoQuality();
  feed(a, 40, windows(1));
  expect(a.level).toBe('medium');
  feed(a, 20, 5000); // fine, but not fast enough to try High again
  expect(a.level).toBe('medium');
});

test('Auto stops at Low and ignores hidden-tab gaps', () => {
  const a = new AutoQuality();
  feed(a, 1000, 500);
  expect(a.level).toBe('high');
  feed(a, 50, 600);
  expect(a.level).toBe('low');
});

test('a passing spike does not lock quality down: High is tried again', () => {
  const a = new AutoQuality();
  feed(a, 40, windows(1));
  expect(a.level).toBe('medium');
  feed(a, 16.7, windows(19));
  expect(a.level).toBe('medium');
  feed(a, 16.7, 90 * 2);
  expect(a.level).toBe('high');
});

test('a level that stays slow is retried less often, then never', () => {
  const a = new AutoQuality();
  const cycle = () => {
    feed(a, 40, windows(1)); // High slow → Medium
    let n = 0;
    while (a.level === 'medium' && n < 100000) {
      a.frame(16.7);
      n++;
    }
    return n;
  };
  const first = cycle();
  const second = cycle();
  expect(second).toBeGreaterThan(first * 1.8);
  expect(cycle()).toBe(100000); // third failure: High is not tried again
  expect(a.level).toBe('medium');
});
