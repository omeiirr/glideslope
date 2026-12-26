// @vitest-environment node
import { describe, expect, test } from 'vitest';
import { interceptHeading } from '../src/game/advice';
import { compass } from '../src/ui/learn';

describe('compass', () => {
  test.each([
    [0, 'north'],
    [3, 'north'],
    [45, 'north-east'],
    [93, 'east'],
    [180, 'south'],
    [273, 'west'],
    [359, 'north'],
    [-90, 'west'],
    [450, 'east'],
  ] as const)('compass(%d) = %s', (bearing, expected) => {
    expect(compass(bearing)).toBe(expected);
  });
});

describe('interceptHeading', () => {
  test.each([
    [183, 1, 155],
    [183, -1, 210],
    [270, 1, 240],
    [270, -1, 300],
  ] as const)('interceptHeading(%d, %d) = %d', (course, side, expected) => {
    expect(interceptHeading(course, side)).toBe(expected);
  });
});
