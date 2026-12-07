// Label dominance (3.26) vs a stricter rule that also compares the arrival time without penalties.
// With queues and arrival-time work probabilities the cost of the rest of the path depends on the arrival time,
// so (3.26) can in principle prune the optimal label. This compares the plans of both rules.
// All ordered city pairs, two vehicles, three queue and outage scenarios, 0 °C, start 90 %, reserve 10 %.
// Second check: the default rule (3.26) with tolerance eps against an exact reference: eps = 0 and the stricter rule.
// Run: node --experimental-strip-types --no-warnings research/report/dominance_check.ts
import { readFileSync, writeFileSync } from "node:fs";
import * as E from "../../lib/energy/src/index.ts";

const root = new URL("../../", import.meta.url).pathname;
const stations: E.StationRecord[] = JSON.parse(readFileSync(`${root}artifacts/api-server/src/data/ua_stations.json`, "utf8"));
const now = new Date("2026-10-10T12:00:00Z");
const levels = E.list("queueLoadLevels");
const scenarios: { name: string; queue?: E.QueueScenario }[] = [
  { name: "no queue" },
  { name: "very high load", queue: { load: levels[2], outage: 0, departureHour: 12 } },
  { name: "very high load, 50 % outages", queue: { load: levels[2], outage: 0.5, departureHour: 12 } },
];
const key = (o: E.RouteOption) => o.stops.map((s) => `${s.nodeId}:${s.chargeToPct ?? ""}`).join(">");
const out: Record<string, unknown>[] = [];
let cases = 0, same = 0, sameTime = 0, tA = 0, tB = 0;
let exCases = 0, exSame = 0, exSameTime = 0, exMaxLossMin = 0, exExtraFound = 0, tC = 0, exSumLossMin = 0, exFaster = 0, exMinDiffMin = 0;
const P = E.PARAMS as Record<string, { value: unknown }>;
const eps = P.socTolerance.value;
for (const id of ["nissan-leaf-40", "kia-niro-ev-64"]) {
  const v = E.findVehicle(id)!;
  for (const sc of scenarios) {
    let n = 0, s = 0;
    for (const a of E.UA_CITIES) for (const b of E.UA_CITIES) {
      if (a.id === b.id) continue;
      const req = { from: a, to: b, vehicle: E.withStateOfHealth(v.params, 90), connectors: v.connectors, maxDcKw: v.maxDcKw,
        socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1, stations, now, queue: sc.queue,
        status: (st: E.StationRecord) => E.simulatedStatus(st, now).evses };
      let t0 = performance.now();
      const x = E.planRoute(req).evpredict;
      tA += performance.now() - t0; t0 = performance.now();
      const y = E.planRoute({ ...req, dominanceByEta: true }).evpredict;
      tB += performance.now() - t0;
      P.socTolerance.value = 0; t0 = performance.now();
      const z = E.planRoute({ ...req, dominanceByEta: true }).evpredict;   // exact reference
      tC += performance.now() - t0; P.socTolerance.value = eps;
      if (z.found && !z.risky) {
        if (!x.found || x.risky) exExtraFound++;
        else {
          exCases++;
          if (key(x) === key(z)) exSame++;
          const d = x.objectiveMinutes! - z.objectiveMinutes!;   // objective (3.1), with the risk penalties
          if (Math.abs(d) < 1e-6) exSameTime++; else { exMaxLossMin = Math.max(exMaxLossMin, d); exSumLossMin += d; if (d < 0) exFaster++; exMinDiffMin = Math.min(exMinDiffMin, d); }
        }
      }
      if (!x.found || !y.found || x.risky || y.risky) continue;
      n++; cases++;
      if (key(x) === key(y)) { s++; same++; }
      if (Math.abs(x.objectiveMinutes! - y.objectiveMinutes!) < 1e-6) sameTime++;
    }
    out.push({ vehicle: id, scenario: sc.name, plans: n, identical: s });
  }
}
const result = { cases, identicalPlans: same, identicalTime: sameTime, searchTimeRatio: +(tB / tA).toFixed(2), byGroup: out,
  exact: { eps, cases: exCases, identicalPlans: exSame, identicalTime: exSameTime, maxLossMin: +exMaxLossMin.toFixed(2), meanDiffMinWhenDifferent: +(exSumLossMin / Math.max(1, exCases - exSameTime)).toFixed(2), defaultFaster: exFaster, minDiffMin: +exMinDiffMin.toFixed(2),
    foundOnlyByExact: exExtraFound, searchTimeRatio: +(tC / tA).toFixed(2) } };
writeFileSync(`${root}research/results/dominance_check.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
