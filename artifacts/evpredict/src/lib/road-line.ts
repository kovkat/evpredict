// Road line for the map fetched by the browser when the server could not reach the routing service.
// Distances in the plan stay estimated; only the drawn line follows the roads.
type LL = [number, number];

export async function roadLine(stops: { lat: number; lon: number }[]): Promise<LL[] | null> {
  if (stops.length < 2 || stops.length > 25 || !navigator.onLine) return null;
  const coords = stops.map((s) => `${s.lon.toFixed(5)},${s.lat.toFixed(5)}`).join(";");
  try {
    const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&steps=false`,
      { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const j = (await r.json()) as { code: string; routes?: { geometry: { coordinates: [number, number][] } }[] };
    const g = j.code === "Ok" ? j.routes?.[0]?.geometry.coordinates : undefined;
    return g?.length ? g.map(([lon, lat]) => [lat, lon] as LL) : null;
  } catch { return null; }
}
