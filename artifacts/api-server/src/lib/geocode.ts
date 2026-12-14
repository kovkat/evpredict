// Address search for the route form: Nominatim (OpenStreetMap data), Ukraine only.
// Returns [] when the service is off (NOMINATIM_URL=off) or unavailable.
import { logger } from "./logger.js";

const base = () => (process.env.NOMINATIM_URL ?? "https://nominatim.openstreetmap.org").replace(/\/$/, "");
export const geocodeEnabled = () => process.env.NOMINATIM_URL !== "off";

export interface Place { name: string; lat: number; lon: number }

const cache = new Map<string, { at: number; value: Place[] }>();
let last = 0;   // the public service asks for no more than one request a second

export async function geocode(q: string): Promise<Place[] | null> {
  if (!geocodeEnabled()) return [];
  const key = q.trim().toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600000) return hit.value;
  const wait = last + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `${base()}/search?format=jsonv2&limit=5&countrycodes=ua&accept-language=uk&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json", "User-Agent": "EVPredict (master's thesis prototype)" } });
    if (!r.ok) throw new Error(`Nominatim ${r.status}`);
    const j = (await r.json()) as { display_name: string; lat: string; lon: string }[];
    const value = j.map((p) => ({ name: p.display_name, lat: +p.lat, lon: +p.lon }))
      .filter((p) => p.lat >= 44 && p.lat <= 53 && p.lon >= 22 && p.lon <= 41);   // the same bounds as route points
    cache.set(key, { at: Date.now(), value });
    if (cache.size > 500) cache.delete(cache.keys().next().value!);
    return value;
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "address search unavailable");
    return null;
  } finally { clearTimeout(timer); }
}
