import ehamJson from '../../data/airports/EHAM.json';
import egllJson from '../../data/airports/EGLL.json';
import { loadAirport, type AirportJson } from './airport/load';
import type { Airport } from './airport/types';

export * from './sim';
export { Rng } from './rng';
export * from './geo';
export * from './commands/commands';
export * from './airport/types';
export { transitionLevel, runwayById, topLevel, loadAirport, reciprocalRunway } from './airport/load';
export type { Aircraft, NavMode, Phase, Priority } from './aircraft/aircraft';
export {
  priorityTag,
  runwayFrame,
  glideslopeAlt,
  isOnGround,
  onRadar,
  pickExit,
  brakeRate,
  holdEntry,
} from './aircraft/aircraft';
export { perfFor, PERF, type Wake } from './aircraft/perf';
export * from './rules/separation';
export type { TrafficConfig, SpawnSpec, PlannedDeparture } from './traffic/spawner';

export const EHAM = loadAirport(ehamJson as unknown as AirportJson);
/** Airports the app can run; a test may add another. */
export const EGLL = loadAirport(egllJson as unknown as AirportJson);
export const AIRPORTS: Record<string, Airport> = { EHAM, EGLL };
export { typeName, typeMatches } from './commands/apply';
