// Energy-constrained routing: RCSPP (label-setting + A*) and a Dijkstra baseline.
import { type VehicleParams, segmentEnergyWh } from "./physics.ts";
import { list, num } from "./params.ts";
import { type QueueScenario, clockHour, expectedWaitH, placeLoad } from "./queue.ts";

export interface RouteNode { id: string; x: number; y: number; elevM: number; chargerKW?: number; ac?: boolean; places?: number; lat?: number; lon?: number; }
export interface RouteEdge { from: string; to: string; lengthKm: number; speedKmh: number; }
export interface Graph { nodes: Map<string, RouteNode>; adj: Map<string, RouteEdge[]>; }

export interface PlanOptions {
  tempC: number;
  socStart: number;        // initial SoC, 0..1
  socMin: number;          // minimum SoC en route, 0..1
  socArriveMin: number;    // minimum SoC at destination
  chargeTargets: number[]; // allowed charge targets
  personalFactor: number;  // personal factor k
  useHeuristic: boolean;   // A* or plain label-setting
  vMaxKmh: number;
  /** Edge energy model, Wh (default: physics model × k) */
  edgeEnergy?: (e: RouteEdge) => number;
  /** Safety factor applied to edge energy in the SoC constraint */
  safetyFactor?: number;
  /** Can the car charge at the station at a node (its state is not "down"); default true */
  usable?: (nodeId: string) => boolean;
  /** Does the driver have to queue at the station (its state is "busy"); default: wherever there is a queue scenario */
  waits?: (nodeId: string) => boolean;
  /** Stations excluded from charging */
  exclude?: ReadonlySet<string>;
  /** Extra SoC reserve on arrival at a station */
  stationArrivalReserve?: number;
  /** Fewest charging stops first, then the shortest time */
  fewerStops?: boolean;
  /** SoC tolerance in label dominance */
  socTolerance?: number;
  /** Stricter dominance that also compares the arrival time without penalties (research check of the pruning rule) */
  dominanceByEta?: boolean;
  /** Station queue and outage scenario */
  queue?: QueueScenario;
}

export interface Label { node: string; timeH: number; soc: number; energyWh: number; prev?: Label; action?: string; chargeTo?: number; waitH?: number; etaH?: number; f?: number; key?: number; stops?: number; }

/** Auxiliary + HVAC power of a parked car, W */
export const idlePowerW = (p: VehicleParams, tempC: number) => p.auxBaseW + p.hvacWPerDeg * Math.abs(tempC - num("comfortTemp"));

/** Great-circle distance, km */
export function greatCircleKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function buildGraph(nodes: RouteNode[], edges: RouteEdge[], directed = false): Graph {
  const g: Graph = { nodes: new Map(nodes.map(n => [n.id, n])), adj: new Map() };
  for (const n of nodes) g.adj.set(n.id, []);
  for (const e of edges) {
    g.adj.get(e.from)!.push(e);
    if (!directed) g.adj.get(e.to)!.push({ ...e, from: e.to, to: e.from });
  }
  return g;
}

export function edgeEnergyWh(g: Graph, e: RouteEdge, p: VehicleParams, tempC: number, k: number) {
  const a = g.nodes.get(e.from)!, b = g.nodes.get(e.to)!;
  const gradePct = ((b.elevM - a.elevM) / (e.lengthKm * 1000)) * 100;
  const stopsPerKm = e.lengthKm > num("highwayEdgeMinKm") ? num("edgeStopsHighway") : num("edgeStopsCity");
  const r = segmentEnergyWh(p, { lengthM: e.lengthKm * 1000, speedMs: e.speedKmh / 3.6, gradePct, tempC, stopsPerKm });
  return r.energyWh * k;
}

/** Piecewise-linear interpolation */
function interp(pts: readonly (readonly [number, number])[], x: number) {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    if (x <= x1) return x1 > x0 ? y0 + ((y1 - y0) * (x - x0)) / (x1 - x0) : y1;
  }
  return pts[pts.length - 1][1];
}

/** DC power at given SoC, kW: min(station, vehicle curve) */
export function dcPowerKw(p: VehicleParams, stationKW: number, soc: number) {
  if (p.dcCurve?.length) return Math.min(stationKW, interp(p.dcCurve, soc * 100));
  const f = list("chargeCurveGeneric"), stepPct = 100 / (f.length - 1);
  return stationKW * interp(f.map((y, i) => [i * stepPct, y] as const), soc * 100);
}

/** Cumulative charging time from 0 % in steps of chargeStep, h; one table per vehicle and station power */
const chargeTables = new WeakMap<VehicleParams, Map<string, Float64Array>>();
function chargeTable(p: VehicleParams, stationKW: number, ac: boolean) {
  let byPower = chargeTables.get(p);
  if (!byPower) { byPower = new Map(); chargeTables.set(p, byPower); }
  const key = `${stationKW}|${ac ? 1 : 0}`;
  let t = byPower.get(key);
  if (!t) {
    const step = num("chargeStep"), n = Math.round(1 / step);
    t = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) t[i + 1] = t[i] + (p.usableKWh * step) / (ac ? stationKW : dcPowerKw(p, stationKW, (i + 0.5) * step));
    byPower.set(key, t);
  }
  return t;
}
const atSoc = (t: Float64Array, soc: number) => {
  const x = Math.min(Math.max(soc, 0), 1) * (t.length - 1), i = Math.min(Math.floor(x), t.length - 2);
  return t[i] + (x - i) * (t[i + 1] - t[i]);
};

/** Charging time, h (4.15): the integral of C·h / min(P_station, P_car(s)) from socA to socB. DC follows the vehicle curve, AC uses constant power */
export function chargeTimeH(p: VehicleParams, stationKW: number, socA: number, socB: number, ac = false) {
  if (socB <= socA) return 0;
  const t = chargeTable(p, stationKW, ac);
  return atSoc(t, socB) - atSoc(t, socA) + 1 / 60 * num("connectMinutes"); // plug-in and payment
}

/** Binary heap of labels */
class MinHeap<T> {
  private a: T[] = [];
  private key: (x: T) => number;
  constructor(key: (x: T) => number) { this.key = key; }
  get size() { return this.a.length; }
  push(x: T) {
    const a = this.a; a.push(x); let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (this.key(a[p]) <= this.key(a[i])) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop(): T | undefined {
    const a = this.a; if (!a.length) return undefined;
    const top = a[0], last = a.pop()!;
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && this.key(a[l]) < this.key(a[m])) m = l;
        if (r < a.length && this.key(a[r]) < this.key(a[m])) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

/** RCSPP: minimum trip time subject to SoC constraints, charging at station nodes */
export function plan(g: Graph, src: string, dst: string, p: VehicleParams, o: PlanOptions) {
  const target = g.nodes.get(dst)!;
  const safety = o.safetyFactor ?? 1;
  // straight-line distance: great circle when coordinates are known (every edge is at least that long)
  const straightKm = (a: RouteNode, b: RouteNode) => a.lat !== undefined && a.lon !== undefined && b.lat !== undefined && b.lon !== undefined
    ? greatCircleKm(a.lat, a.lon, b.lat, b.lon) : Math.hypot(a.x - b.x, a.y - b.y);
  const h = (id: string) => (o.useHeuristic ? straightKm(g.nodes.get(id)!, target) / o.vMaxKmh : 0); // admissible and consistent
  // the queue wait at a station is fixed for the whole search: load at the estimated arrival hour
  // (departure hour + straight distance from the start / V_max); with a wait that does not depend on the label,
  // the dominance rule is exact
  const source = g.nodes.get(src)!;
  const waitCache = new Map<string, number>();
  const waitAt = (id: string) => {
    let w = waitCache.get(id);
    if (w === undefined) {
      const n = g.nodes.get(id)!;
      w = o.queue && n.places && (o.waits?.(id) ?? true) ? expectedWaitH(n.places, placeLoad(o.queue, clockHour(o.queue, straightKm(source, n) / o.vMaxKmh))) : 0;
      waitCache.set(id, w);
    }
    return w;
  };
  const energyCache = new Map<RouteEdge, number>();
  const energy = (e: RouteEdge) => {
    let v = energyCache.get(e);
    if (v === undefined) { v = o.edgeEnergy ? o.edgeEnergy(e) : edgeEnergyWh(g, e, p, o.tempC, o.personalFactor); energyCache.set(e, v); }
    return v;
  };
  const settled = new Map<string, Label[]>(); // Pareto set of labels per node
  let expanded = 0;
  const tol = Math.max(o.socTolerance ?? 0, 1e-12);
  const arrivalReserve = o.stationArrivalReserve ?? 0;
  const fewer = !!o.fewerStops;
  // labels of one node are settled in the order of t (same h(v), consistent heuristic), so in the fastest mode
  // a label is dominated exactly when some settled label of its node has at least its charge: one number per node
  const best = new Map<string, Label>();
  const dominatedScan = (l: Label) => (settled.get(l.node) ?? []).some(m => m.timeH <= l.timeH + 1e-12 && m.soc >= l.soc - tol && (!fewer || (m.stops ?? 0) <= (l.stops ?? 0))
      && (!o.dominanceByEta || (m.etaH ?? m.timeH) <= (l.etaH ?? l.timeH) + 1e-12));
  const dominated = (l: Label) => {
    if (fewer || o.dominanceByEta) return dominatedScan(l);
    const b = best.get(l.node);
    if (!b || b.soc < l.soc - tol) return false;
    return b.timeH <= l.timeH + 1e-12 || dominatedScan(l);
  };
  // f = t + h(v), computed once per label; in the fewer-stops mode labels are ordered by stops, then by f
  const open = new MinHeap<Label>((l) => l.key!);
  const pushLabel = (l: Label) => {
    if (dominated(l)) return;
    l.f = l.timeH + h(l.node);
    l.key = (fewer ? (l.stops ?? 0) * 1e6 : 0) + l.f;
    open.push(l);
  };
  pushLabel({ node: src, timeH: 0, soc: o.socStart, energyWh: 0, stops: 0 });

  while (open.size) {
    const cur = open.pop()!;
    if (dominated(cur)) continue;
    const here = settled.get(cur.node); if (here) here.push(cur); else settled.set(cur.node, [cur]);
    const b = best.get(cur.node); if (!b || cur.soc > b.soc) best.set(cur.node, cur);
    expanded++;
    if (cur.node === dst && cur.soc >= o.socArriveMin) return { label: cur, expanded };
    const node = g.nodes.get(cur.node)!;
    // charge at a station
    if (node.chargerKW && (o.usable?.(cur.node) ?? true) && !o.exclude?.has(cur.node)) {
      // expected queue wait at the estimated arrival hour
      const waitH = waitAt(cur.node);
      const socW = cur.soc - (idlePowerW(p, o.tempC) * waitH) / (p.usableKWh * 1000);
      // the driver's reserve holds after waiting in the queue too;
      // a car already below it (replanning en route) only must not run flat
      if (socW >= (cur.soc >= o.socMin ? o.socMin : 0)) for (const tgt of o.chargeTargets) if (tgt > socW) {
        const dt = chargeTimeH(p, node.chargerKW, socW, tgt, node.ac);
        pushLabel({ node: cur.node, timeH: cur.timeH + waitH + dt, etaH: (cur.etaH ?? 0) + waitH + dt, soc: tgt, energyWh: cur.energyWh, prev: cur, chargeTo: tgt, stops: (cur.stops ?? 0) + 1,
          ...(waitH > 0 ? { waitH } : {}) });
      }
    }
    // traverse edge
    for (const e of g.adj.get(cur.node)!) {
      const eWh = energy(e);
      // the margin inflates consumption only; a net regenerating edge is not made more optimistic
      const soc = Math.min(1, cur.soc - (eWh > 0 ? eWh * safety : eWh) / (p.usableKWh * 1000)); // regen cannot exceed 100 %
      if (soc < o.socMin) continue;
      const next = g.nodes.get(e.to)!;
      if (arrivalReserve && e.to !== dst && next.chargerKW && soc < o.socMin + arrivalReserve) continue;
      pushLabel({ node: e.to, timeH: cur.timeH + e.lengthKm / e.speedKmh, etaH: (cur.etaH ?? 0) + e.lengthKm / e.speedKmh, soc, energyWh: cur.energyWh + eWh, prev: cur, stops: cur.stops });
    }
  }
  return { label: undefined, expanded };
}

export function unwind(l?: Label) {
  const out: Label[] = []; while (l) { out.unshift(l); l = l.prev; } return out;
}

// Trip plan: node sequence with optional charge targets

export interface PlanStep { node: string; chargeTo?: number; socArrive?: number; waitH?: number; }
export interface TripPlan { steps: PlanStep[]; plannedTimeH: number; plannedArriveSoc: number; expanded: number; plannedEtaH?: number; }

/** Label to plan steps */
export function labelToPlan(l: Label | undefined, expanded: number): TripPlan | null {
  if (!l) return null;
  const labels = unwind(l);
  const steps: PlanStep[] = [];
  for (const x of labels) {
    if (x.chargeTo !== undefined) { steps[steps.length - 1].chargeTo = x.chargeTo; if (x.waitH) steps[steps.length - 1].waitH = x.waitH; }
    else if (!steps.length || steps[steps.length - 1].node !== x.node) steps.push({ node: x.node, socArrive: x.soc });
  }
  return { steps, plannedTimeH: l.timeH, plannedArriveSoc: l.soc, expanded, plannedEtaH: l.etaH };
}

export interface BaselineOptions {
  whPerKm: number;     // constant consumption
  socStart: number;
  socMin: number;
  chargeTo: number;    // charge target at every stop
  exclude?: ReadonlySet<string>;
}

/** Baseline planner: Dijkstra by time, constant consumption, charging to chargeTo at every stop */
export function planBaseline(g: Graph, src: string, dst: string, p: VehicleParams, o: BaselineOptions): TripPlan | null {
  const cap = p.usableKWh * 1000;
  const dist = new Map<string, number>([[src, 0]]);
  const prev = new Map<string, string>();
  const done = new Set<string>();
  const heap = new MinHeap<[string, number]>((x) => x[1]);
  heap.push([src, 0]);
  let expanded = 0;
  while (heap.size) {
    const [u, d] = heap.pop()!;
    if (done.has(u) || d > (dist.get(u) ?? Infinity)) continue;
    done.add(u); expanded++;
    if (u === dst) break;
    const socDepart = u === src ? o.socStart : o.chargeTo;
    for (const e of g.adj.get(u)!) {
      const socArrive = socDepart - (e.lengthKm * o.whPerKm) / cap;
      if (socArrive < o.socMin) continue;
      const v = g.nodes.get(e.to)!;
      const isStop = e.to !== dst;
      if (isStop && (!v.chargerKW || o.exclude?.has(e.to))) continue;
      const charge = isStop ? chargeTimeH(p, v.chargerKW!, Math.min(socArrive, o.chargeTo), o.chargeTo, v.ac) : 0;
      const nd = d + e.lengthKm / e.speedKmh + charge;
      if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, u); heap.push([e.to, nd]); }
    }
  }
  if (!dist.has(dst)) return null;
  const nodes = [dst]; while (nodes[0] !== src) nodes.unshift(prev.get(nodes[0])!);
  const steps: PlanStep[] = nodes.map((n, i) => (i > 0 && i < nodes.length - 1 ? { node: n, chargeTo: o.chargeTo } : { node: n }));
  const last = g.adj.get(nodes[nodes.length - 2])!.find((e) => e.to === dst)!;
  const lastDepart = nodes.length > 2 ? o.chargeTo : o.socStart;
  return { steps, plannedTimeH: dist.get(dst)!, plannedArriveSoc: lastDepart - (last.lengthKm * o.whPerKm) / cap, expanded };
}
