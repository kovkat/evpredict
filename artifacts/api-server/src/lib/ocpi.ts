// Live station status from an operator or roaming platform over OCPI 2.2.1 (module Locations).
// Set OCPI_LOCATIONS_URL and OCPI_TOKEN; without them live mode has no data and says so.
// Locations are matched to registry stations by distance; places come from the EVSE list.
import {
  haversineKm, normalizeStatus, num,
  type OcpiStatus, type StationRecord, type StationStatusProvider, type StationStatusReport,
} from "@workspace/energy";
import { logger } from "./logger";

interface OcpiEvse { uid?: string; status?: string; last_updated?: string }
interface OcpiLocation { id: string; name?: string; coordinates?: { latitude: string; longitude: string }; evses?: OcpiEvse[]; last_updated?: string }

const url = () => process.env.OCPI_LOCATIONS_URL?.replace(/\/$/, "");
export const liveConfigured = () => !!url() && !!process.env.OCPI_TOKEN;
const MATCH_KM = 0.15;          // a location within 150 m of a registry station is that station
const TTL_MS = 60_000;          // operators push changes; between pulls the copy is at most a minute old
const PAGE = 500;

let cache: { at: number; locations: OcpiLocation[] } | null = null;
let failedAt = 0;

async function pull(): Promise<OcpiLocation[] | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.locations;
  if (Date.now() - failedAt < TTL_MS) return cache?.locations ?? null;
  try {
    const all: OcpiLocation[] = [];
    for (let offset = 0; offset < 50_000; offset += PAGE) {
      const r = await fetch(`${url()}?offset=${offset}&limit=${PAGE}`, {
        headers: { Authorization: `Token ${process.env.OCPI_TOKEN}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`OCPI ${r.status}`);
      const body = await r.json() as { status_code?: number; data?: OcpiLocation[] };
      if (body.status_code !== undefined && body.status_code !== 1000) throw new Error(`OCPI status_code ${body.status_code}`);
      const page = body.data ?? [];
      all.push(...page);
      const total = Number(r.headers.get("X-Total-Count") ?? NaN);
      if (page.length < PAGE || (Number.isFinite(total) && all.length >= total)) break;
    }
    cache = { at: Date.now(), locations: all };
    return all;
  } catch (e) {
    failedAt = Date.now();
    logger.warn({ err: (e as Error).message }, "OCPI locations unavailable");
    return cache?.locations ?? null;
  }
}

export function resetOcpiCache() { cache = null; failedAt = 0; }

export class OcpiStatusProvider implements StationStatusProvider {
  readonly mode = "live" as const;
  readonly name = "OCPI 2.2.1";
  async status(stations: readonly StationRecord[]): Promise<Map<number, StationStatusReport>> {
    const out = new Map<number, StationStatusReport>();
    const locations = liveConfigured() ? await pull() : null;
    for (const loc of locations ?? []) {
      const lat = Number(loc.coordinates?.latitude), lon = Number(loc.coordinates?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      let best: StationRecord | undefined, bestKm = MATCH_KM;
      for (const s of stations) {
        if (Math.abs(s.lat - lat) > 0.01 || Math.abs(s.lon - lon) > 0.015) continue;
        const km = haversineKm(lat, lon, s.lat, s.lon);
        if (km <= bestKm) { best = s; bestKm = km; }
      }
      if (!best || !loc.evses?.length) continue;
      // a status older than statusMaxAgeMin is not shown as current: the place becomes UNKNOWN
      const maxAge = num("statusMaxAgeMin") * 60000;
      let stale = false;
      const places: OcpiStatus[] = loc.evses.map((e) => {
        const t = Date.parse(e.last_updated ?? loc.last_updated ?? "");
        if (!Number.isFinite(t) || Date.now() - t > maxAge) { stale = true; return "UNKNOWN"; }
        return normalizeStatus(e.status);
      });
      const times = loc.evses.map((e) => e.last_updated ?? loc.last_updated).filter(Boolean).sort();
      out.set(best.id, { stationId: best.id, places, updated: times.at(-1) ?? null, source: "operator", ...(stale ? { stale } : {}) });
    }
    return out;
  }
}
