// Fake OSRM for offline tests.
// Each leg is a polyline with one bend (10 % of the leg sideways),
// road length = polyline length × 1.05, speed 80 km/h; longitude >= 39.5 returns 500.
import { createServer } from "node:http";

const R = 6371;
const hav = (a, b) => {
  const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/** Fake leg length a -> b, km */
export function fakeLegKm(a, b) {
  const mid = [(a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.1, (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.1];
  return (hav(a, mid) + hav(mid, b)) * 1.05;
}

export function startFakeOsrm(port = 0) {
  const calls = { route: 0 };
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (code, body) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    const m = u.pathname.match(/^\/route\/v1\/driving\/(.+)$/);
    if (!m) return send(404, { code: "InvalidUrl" });
    calls.route++;
    const pts = m[1].split(";").map((p) => p.split(",").map(Number)).map(([lon, lat]) => [lat, lon]);
    if (pts.some((p) => p[1] >= 39.5)) return send(500, { code: "Error" });
    const coords = [[pts[0][1], pts[0][0]]], legs = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const mid = [(a[0] + b[0]) / 2 + (b[1] - a[1]) * 0.1, (a[1] + b[1]) / 2 - (b[0] - a[0]) * 0.1];
      const km = fakeLegKm(a, b);
      legs.push({ distance: km * 1000, duration: (km / 80) * 3600 });
      coords.push([mid[1], mid[0]], [b[1], b[0]]);
    }
    const distance = legs.reduce((s, l) => s + l.distance, 0), duration = legs.reduce((s, l) => s + l.duration, 0);
    send(200, { code: "Ok", routes: [{ distance, duration, geometry: { type: "LineString", coordinates: coords }, legs }] });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() })));
}

// standalone: node test/fake-osrm.mjs 5057
if (import.meta.url === `file://${process.argv[1]}`) {
  const f = await startFakeOsrm(Number(process.argv[2] ?? 5057));
  console.log(`fake OSRM at ${f.url}`);
}
