// Label-setting A* (EVPredict) vs Dijkstra with the fixed rule "charge to 80 % at every stop", on the same corridor
// graphs, with the same edge energy, the same reserve and no extra margins (sigma = 1, no arrival reserve, no status, no queues).
// The difference is the algorithm only. All city pairs, three vehicles, start 90 %, reserve 10 %. Planning only.
// Second part: the baseline as in the app (constant consumption at 90 km/h) checked with the system's edge energy.
// Run: node --experimental-strip-types --no-warnings research/report/compare_algorithms.ts 20,0,-10
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import * as E from "../../lib/energy/src/index.ts";
import { planRouteDetailed } from "../../lib/energy/src/route-planner.ts";
import { plan, labelToPlan, chargeTimeH, type Graph } from "../../lib/energy/src/routing.ts";
import type { VehicleParams } from "../../lib/energy/src/physics.ts";
const stations = JSON.parse(readFileSync(new URL("../../artifacts/api-server/src/data/ua_stations.json", import.meta.url), "utf8"));
const now = new Date("2026-12-02T10:00:00Z");
const med = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };
const mean = (a: number[]) => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
const p95 = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length * 0.95)]; };
const r1 = (x: number) => Math.round(x * 10) / 10;

// Dijkstra baseline with a given edge energy (same rule as routing.planBaseline); 100 % if 80 % finds no route (as in the app)
function dijkstra80(g: Graph, src: string, dst: string, p: VehicleParams, energyWh: (e: any) => number, socStart: number, socMin: number, chargeTo = 0.8) {
  const cap = p.usableKWh * 1000;
  const dist = new Map<string, number>([[src, 0]]), prev = new Map<string, string>(), done = new Set<string>();
  const q: [string, number][] = [[src, 0]];
  while (q.length) {
    q.sort((x, y) => x[1] - y[1]); const [u, d] = q.shift()!;
    if (done.has(u)) continue; done.add(u); if (u === dst) break;
    const dep = u === src ? socStart : chargeTo;
    for (const e of g.adj.get(u)!) {
      const arr = Math.min(1, dep - energyWh(e) / cap); if (arr < socMin) continue;
      const v = g.nodes.get(e.to)!; const stop = e.to !== dst;
      if (stop && !v.chargerKW) continue;
      const ch = stop ? (arr < chargeTo ? chargeTimeH(p, v.chargerKW!, arr, chargeTo, v.ac) : 0) : 0;
      const nd = d + e.lengthKm / e.speedKmh + ch;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, u); q.push([e.to, nd]); }
    }
  }
  if (!dist.has(dst)) return null;
  let n = 0, x = dst; while (x !== src) { x = prev.get(x)!; if (x !== src) n++; }
  return { timeH: dist.get(dst)!, stops: n };
}

const temps = (process.argv[2] ?? "0").split(",").map(Number);
const rows: object[] = [];
for (const tempC of temps) for (const id of ["nissan-leaf-40", "kia-niro-ev-64", "tesla-model-3-sr"]) {
  const v = E.findVehicle(id)!; const vp = E.withStateOfHealth(v.params, 90);
  let bFull = 0, pairs = 0, oF = 0, bF = 0, both = 0, onlyO = 0, onlyB = 0, oFaster = 0, same = 0, appViol = 0, appFlat = 0, appFound = 0;
  const epsWorse: number[] = [], step10Slower: number[] = []; let epsN = 0, step10N = 0;
  const dT: number[] = [], dTpos: number[] = [], oS: number[] = [], bS: number[] = [], fS: number[] = [], fT: number[] = [], oMs: number[] = [], bMs: number[] = [], lv: number[] = [];
  for (const a of E.UA_CITIES) for (const b of E.UA_CITIES) {
    if (a.id === b.id) continue; pairs++;
    const req = { baselineFallback: true, from: a, to: b, vehicle: vp, connectors: v.connectors, maxDcKw: v.maxDcKw, socStartPct: 90, reservePct: 10, tempC, personalFactor: 1, stations, now };
    const d = planRouteDetailed(req);
    // app baseline (constant consumption) checked with the system's edge energy
    const ab = d.result.baseline; if (ab.found) { appFound++; if (ab.minSocPct < 10 - 1e-9) appViol++; if (ab.minSocPct < 0) appFlat++; }
    const opts = { ...d.options, safetyFactor: 1, stationArrivalReserve: 0 };
    const energy = opts.edgeEnergy!;
    let t0 = performance.now(); const r = plan(d.graph, a.id, b.id, vp, opts); oMs.push(performance.now() - t0);
    t0 = performance.now(); let bl = dijkstra80(d.graph, a.id, b.id, vp, energy, 0.9, 0.1); let full = false;
    if (!bl) { bl = dijkstra80(d.graph, a.id, b.id, vp, energy, 0.9, 0.1, 1); full = !!bl; } bMs.push(performance.now() - t0); if (full) bFull++;
    const op = labelToPlan(r.label, r.expanded);
    if (op) oF++; if (bl) bF++;
    if (op && !bl) onlyO++; if (!op && bl) onlyB++;
    if (op && bl) {
      both++;
      const ot = op.plannedTimeH * 60, bt = bl.timeH * 60, os = op.steps.filter((s) => s.chargeTo !== undefined).length;
      dT.push(bt - ot); if (bt - ot > 0.5) { oFaster++; dTpos.push(bt - ot); } else same++;
      oS.push(os); bS.push(bl.stops);
      for (const s of op.steps) if (s.chargeTo !== undefined) lv.push(Math.round(s.chargeTo * 100));
      // checks of the search settings at 0 °C: exact dominance (ε = 0) and the coarser 10 % step of charge levels
      if (tempC === 0) {
        const e0 = labelToPlan(plan(d.graph, a.id, b.id, vp, { ...opts, socTolerance: 0 }).label, 0);
        if (e0) { const g = ot - e0.plannedTimeH * 60; if (g > 1e-6) epsWorse.push(g); epsN++; }
        const c10 = labelToPlan(plan(d.graph, a.id, b.id, vp, { ...opts, chargeTargets: [0.5, 0.6, 0.7, 0.8, 0.9, 1] }).label, 0);
        if (c10) { const g = c10.plannedTimeH * 60 - ot; if (g > 1e-6) step10Slower.push(g); step10N++; }
      }
      const fr = plan(d.graph, a.id, b.id, vp, { ...opts, fewerStops: true }); const fp = labelToPlan(fr.label, fr.expanded);
      if (fp) { fS.push(fp.steps.filter((s) => s.chargeTo !== undefined).length); fT.push(fp.plannedTimeH * 60 - ot); }
    }
  }
  const lvCount = Object.fromEntries([50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100].map((x) => [x, lv.filter((y) => y === x).length]));
  const row = { tempC, id, pairs, baseFull100: bFull, oursFound: oF, baseFound: bF, both, onlyOurs: onlyO, onlyBase: onlyB,
    oursFasterN: oFaster, sameN: same, baseFasterN: dT.filter((x) => x < -0.5).length, minGain: r1(Math.min(...dT)), meanGainMin: r1(mean(dT)), meanGainWhenFasterMin: r1(mean(dTpos)), medGainWhenFaster: r1(med(dTpos)), maxGain: r1(Math.max(...dT)),
    stopsOurs: +mean(oS).toFixed(2), stopsBase: +mean(bS).toFixed(2), stopsFewer: +mean(fS).toFixed(2), fewerExtraMin: r1(mean(fT)),
    chargeLevels: lvCount, msOursMed: +med(oMs).toFixed(2), msOursP95: r1(p95(oMs)), msOursMax: r1(Math.max(...oMs)), msBaseMed: +med(bMs).toFixed(2), msBaseP95: r1(p95(bMs)),
    appBaseFound: appFound, appBaseBelowReserve: appViol, appBaseBelowZero: appFlat,
    ...(tempC === 0 ? { eps0Pairs: epsN, eps0FasterN: epsWorse.length, eps0MaxMin: r1(Math.max(0, ...epsWorse)), step10Pairs: step10N, step10SlowerN: step10Slower.length,
      step10MeanSlowerMin: r1(mean(step10Slower)), step10MaxSlowerMin: r1(Math.max(0, ...step10Slower)) } : {}) };
  rows.push(row); console.log(JSON.stringify(row));
}
// results shown on the "Моделі та точність" page
writeFileSync(new URL("./compare_algorithms.json", import.meta.url), JSON.stringify(rows, null, 1));
