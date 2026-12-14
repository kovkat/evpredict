// Fake OCPI 2.2.1 Locations endpoint for tests: token check, paging, statuses as operators send them
import http from "node:http";

export async function startFakeOcpi(locations, token = "test-token") {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (req.headers.authorization !== `Token ${token}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ status_code: 2001, status_message: "Invalid token" }));
    }
    const offset = Number(u.searchParams.get("offset") ?? 0), limit = Number(u.searchParams.get("limit") ?? 50);
    res.writeHead(200, { "Content-Type": "application/json", "X-Total-Count": String(locations.length) });
    res.end(JSON.stringify({ status_code: 1000, data: locations.slice(offset, offset + limit), timestamp: new Date().toISOString() }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/ocpi/2.2.1/locations`, close: () => server.close() };
}

export const FRESH = new Date(Date.now() - 5 * 60000).toISOString();
export const ocpiLocation = (id, lat, lon, statuses, updated = FRESH) => ({
  id, name: `loc ${id}`, coordinates: { latitude: String(lat), longitude: String(lon) },
  evses: statuses.map((status, i) => ({ uid: `${id}-${i}`, status, last_updated: updated })),
  last_updated: updated,
});
