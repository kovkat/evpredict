// Fewer-stops mode vs the fastest plan: all city pairs, three vehicles, 0 °C, start 90 %, reserve 10 %, no history (σ_0).
// Run: node --experimental-strip-types --no-warnings research/report/fewer_stops.ts
import { readFileSync } from "node:fs";
import * as E from "../../lib/energy/src/index.ts";
const stations = JSON.parse(readFileSync(new URL("../../artifacts/api-server/src/data/ua_stations.json", import.meta.url), "utf8"));
const now = new Date("2026-12-02T14:00:00Z");
const st = (o: E.RouteOption) => o.stops.filter((s) => s.kind === "station").length;
for (const id of ["nissan-leaf-40", "kia-niro-ev-64", "tesla-model-3-sr"]) {
  const v = E.findVehicle(id)!; let n = 0, fewer = 0, dS = 0, dT: number[] = [], sF = 0, sL = 0;
  for (const a of E.UA_CITIES) for (const b of E.UA_CITIES) {
    if (a.id === b.id) continue;
    const go = (fewerStops: boolean) => E.planRoute({ from: a, to: b, vehicle: E.withStateOfHealth(v.params, 90), connectors: v.connectors, maxDcKw: v.maxDcKw,
      socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1, stations, now, fewerStops, status: (s) => E.simulatedStatus(s, now).evses }).evpredict;
    const f = go(false); if (!f.found || f.risky) continue; const l = go(true); if (!l.found || l.risky) continue;
    n++; sF += st(f); sL += st(l); if (st(l) < st(f)) { fewer++; dS += st(f) - st(l); dT.push(l.totalMinutes - f.totalMinutes); }
  }
  dT.sort((x, y) => x - y);
  console.log(id, "pairs", n, "meanStops", (sF / n).toFixed(2), (sL / n).toFixed(2), "fewerIn", fewer, `${(100*fewer/n).toFixed(1)}%`, "medExtraMin", dT[Math.floor(dT.length/2)]?.toFixed(1), "meanExtra", (dT.reduce((s,x)=>s+x,0)/dT.length).toFixed(1), "max", dT[dT.length-1]?.toFixed(1));
}
