// Weather from Open-Meteo fetched by the browser and sent with the route request.
// Past hours from the ERA5 archive, future hours from the forecast; null on failure.
import { haversineKm, num } from "@workspace/energy";

export interface WeatherPoint { time: string; tempC: number; windMs: number; windFromDeg: number; source: "forecast" | "archive" }

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const ARCHIVE = "https://archive-api.open-meteo.com/v1/archive";
const DAY = 86400000;
const cache = new Map<string, Promise<WeatherPoint | null>>();

interface Hourly { hourly?: { time: string[]; temperature_2m: (number | null)[]; wind_speed_10m: (number | null)[]; wind_direction_10m: (number | null)[] } }

async function fetchFrom(source: WeatherPoint["source"], lat: number, lon: number, hour: Date): Promise<WeatherPoint | null> {
  const day = hour.toISOString().slice(0, 10);
  const q = new URLSearchParams({ latitude: lat.toFixed(4), longitude: lon.toFixed(4), hourly: "temperature_2m,wind_speed_10m,wind_direction_10m",
    wind_speed_unit: "ms", timezone: "GMT", start_date: day, end_date: day });
  const r = await fetch(`${source === "archive" ? ARCHIVE : FORECAST}?${q}`, { signal: AbortSignal.timeout(6000) });
  if (!r.ok) return null;
  const h = ((await r.json()) as Hourly).hourly;
  const i = h ? h.time.findIndex((t) => t.slice(0, 13) === hour.toISOString().slice(0, 13)) : -1;
  if (!h || i < 0 || h.temperature_2m[i] == null) return null;
  return { time: `${h.time[i]}Z`, tempC: h.temperature_2m[i]!, windMs: h.wind_speed_10m[i] ?? 0, windFromDeg: h.wind_direction_10m[i] ?? 0, source };
}

/** Weather at a point, rounded to the hour */
export function weatherAt(lat: number, lon: number, when: Date): Promise<WeatherPoint | null> {
  const hour = new Date(Math.round(when.getTime() / 3600000) * 3600000);
  const key = `${lat.toFixed(3)},${lon.toFixed(3)},${hour.toISOString()}`;
  if (!cache.has(key)) {
    const age = Date.now() - hour.getTime();
    const order: WeatherPoint["source"][] = age > 2 * DAY ? ["archive", "forecast"] : ["forecast", "archive"];
    const p = age < -15 * DAY ? Promise.resolve(null)
      : (async () => { for (const s of order) { const w = await fetchFrom(s, lat, lon, hour).catch(() => null); if (w) return w; } return null; })();
    cache.set(key, p);
    void p.then((w) => { if (!w) cache.delete(key); });
  }
  return cache.get(key)!;
}

/** Weather at departure and at the approximate arrival time */
export async function tripWeather(from: { lat: number; lon: number }, to: { lat: number; lon: number }, departure: Date) {
  const hours = (haversineKm(from.lat, from.lon, to.lat, to.lon) * num("circuity")) / num("edgeSpeedHighway");
  const [a, b] = await Promise.all([weatherAt(from.lat, from.lon, departure), weatherAt(to.lat, to.lon, new Date(departure.getTime() + hours * 3600000))]);
  return a && b ? { from: a, to: b } : null;
}
