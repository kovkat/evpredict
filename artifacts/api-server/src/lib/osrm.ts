// Road routes from OSRM (OpenStreetMap data).
// Used for the road corridor, leg distance checks and the map line.
// Returns null when the service is off (OSRM_URL=off) or unavailable.
import { logger } from "./logger.js";

const base = () => (process.env.OSRM_URL ?? "https://router.project-osrm.org").replace(/\/$/, "");
const TIMEOUT_MS = 6000;
// after a failure the service is not queried for a few minutes
const PAUSE_MS = 3 * 60000;
let pausedUntil = 0;

export interface LatLon { lat: number; lon: number }
export interface RoadRoute {
  km: number;                     // route length
  hours: number;                  // travel time, no traffic
  points: [number, number][];     // simplified geometry [lat, lon]
  legs: { km: number; hours: number }[];  // legs between request points
}

interface OsrmResponse {
  code: string;
  routes?: { distance: number; duration: number; geometry: { coordinates: [number, number][] }; legs: { distance: number; duration: number }[] }[];
}

export const roadsEnabled = () => process.env.OSRM_URL !== "off";

const cache = new Map<string, { at: number; value: Promise<RoadRoute | null> }>();

/** Road route through the given points (max 25) */
export function roadRoute(points: LatLon[]): Promise<RoadRoute | null> {
  if (!roadsEnabled() || points.length < 2 || points.length > 25) return Promise.resolve(null);
  const coords = points.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(";");
  const hit = cache.get(coords);
  if (hit && Date.now() - hit.at < 6 * 3600000) return hit.value;
  const value = fetchRoute(coords).catch((e: Error) => { logger.warn({ err: e.message }, "road routing unavailable"); return null; });
  cache.set(coords, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

async function fetchRoute(coords: string): Promise<RoadRoute | null> {
  if (Date.now() < pausedUntil) throw new Error("OSRM paused after a failure");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${base()}/route/v1/driving/${coords}?overview=simplified&geometries=geojson&steps=false`,
      { signal: ctrl.signal, headers: { Accept: "application/json", "User-Agent": "EVPredict (master's thesis prototype)" } });
    if (!r.ok) throw new Error(`OSRM ${r.status}`);
    const j = (await r.json()) as OsrmResponse;
    const route = j.routes?.[0];
    if (j.code !== "Ok" || !route) return null;   // no route is not a service failure
    return {
      km: route.distance / 1000, hours: route.duration / 3600,
      points: route.geometry.coordinates.map(([lon, lat]) => [lat, lon]),
      legs: route.legs.map((l) => ({ km: l.distance / 1000, hours: l.duration / 3600 })),
    };
  } catch (e) {
    pausedUntil = Date.now() + PAUSE_MS;
    throw e;
  } finally { clearTimeout(timer); }
}
