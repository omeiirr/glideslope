/**
 * Which airport the app runs with. The core cannot read localStorage, so the saved choice is read here.
 * Switching airports reloads the page: many modules read AIRPORT once, when they load.
 */
import { AIRPORTS, EHAM, runwayById, type Airport } from '../core';
import { load, save } from './settings';

/** A known airport for an ICAO code, else EHAM (only own keys, so 'constructor' and '__proto__' fall back). */
export function pickAirport(icao: unknown): Airport {
  if (typeof icao === 'string' && Object.hasOwn(AIRPORTS, icao)) return AIRPORTS[icao]!;
  return EHAM;
}

/** The airport this page runs with, read once at load; changing it needs a reload. */
export const AIRPORT: Airport = pickAirport(load<{ icao: unknown }>('airport', { icao: 'EHAM' }).icao);

export const saveAirport = (icao: string) => save('airport', { icao });

/** Whether the tower view can run here: a cab, exits to vacate into and an entry to line up from. */
export const hasTower = (ap: Airport): boolean => {
  if (ap.towers.length === 0) return false;
  const land = runwayById(ap, ap.config.landing);
  const dep = runwayById(ap, ap.config.departure);
  return (land.exits?.length ?? 0) > 0 && (dep.entry?.path.length ?? 0) > 0;
};

/** Lessons, the readback drill and the phrase drill are written for Schiphol's fixes and geometry. */
export const hasLessons = (ap: Airport): boolean => ap.icao === 'EHAM';

/** Scores are stored under the scenario id at EHAM, so scores already saved are kept; other airports get their own. */
export const bestKey = (ap: Airport, scenarioId: string): string =>
  ap.icao === 'EHAM' ? scenarioId : `${ap.icao}:${scenarioId}`;

/** The place in the station names: "Schiphol Approach" → "Schiphol". */
export const stationPlace = (ap: Airport): string => ap.frequencies.approach.name.replace(/\s+\S+$/, '');
