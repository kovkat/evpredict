// Fake Nominatim for offline tests: a few fixed addresses, "fail" returns 500.
import { createServer } from "node:http";

const PLACES = [
  { display_name: "вулиця Хрещатик, 22, Київ, Україна", lat: "50.4477", lon: "30.5233" },
  { display_name: "площа Ринок, 1, Львів, Україна", lat: "49.8419", lon: "24.0316" },
  { display_name: "Софіївка, Умань, Черкаська область, Україна", lat: "48.7630", lon: "30.2226" },
];

export function startFakeNominatim(port = 0) {
  const calls = { search: 0 };
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname !== "/search") { res.writeHead(404); return res.end(); }
    calls.search++;
    const q = (u.searchParams.get("q") ?? "").toLowerCase();
    if (q.includes("fail")) { res.writeHead(500); return res.end(); }
    const hits = PLACES.filter((p) => q.split(/[\s,]+/).filter(Boolean).every((w) => p.display_name.toLowerCase().includes(w)));
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify(hits));
  });
  return new Promise((r) => server.listen(port, "127.0.0.1", () =>
    r({ url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() })));
}
