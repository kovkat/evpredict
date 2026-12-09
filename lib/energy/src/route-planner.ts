// Intercity route with charging stops: EVPredict planner and the baseline.
import type { VehicleParams } from "./physics.ts";
import { segmentEnergyWh } from "./physics.ts";
import { reliefEnergyWh } from "./trip.ts";
import type { Connector } from "./vehicles.ts";
import type { RoadType } from "./trip.ts";
import { type CorridorNode, type RoadAxis, type StationRecord, type Wind, bearingDeg, buildCorridorGraph, haversineKm, headWindComponent } from "./stations.ts";
import { type Graph, type TripPlan, labelToPlan, plan, planBaseline, chargeTimeH, idlePowerW } from "./routing.ts";
import { type QueueScenario, clockHour, expectedWaitH, placeLoad } from "./queue.ts";
import { DEFAULT_SAFETY } from "./forecast.ts";
import { type EvseStatus, stationWorkProb } from "./status.ts";
import { num, list } from "./params.ts";
import { correctionRatio } from "./correction.ts";
import { CORRECTION_MODEL } from "./correction-model.ts";

export interface RoutePlanRequest {
  from: { id: string; lat: number; lon: number; elevM?: number };
  to: { id: string; lat: number; lon: number; elevM?: number };
  vehicle: VehicleParams;           // with SoH applied
  connectors: Connector[];
  maxDcKw: number;
  maxAcKw?: number;                 // onboard charger, for AC points
  socStartPct: number;
  reservePct: number;
  tempC: number;
  headWindMs?: number;              // constant headwind, m/s
  wind?: Wind;                      // forecast wind, projected on each edge
  personalFactor: number;
  roadFactors?: Record<RoadType, number>;
  safetyFactor?: number;
  stations: StationRecord[];
  now?: Date;
  road?: RoadAxis;                  // road geometry (OSRM)
  queue?: QueueScenario;            // queue and outage scenario
  status?: (s: StationRecord) => EvseStatus[];   // live status of station places
  statusLeadH?: number;             // hours from the status snapshot to departure
  highwayKmh?: number;              // speed on highway edges, default edgeSpeedHighway
  fewerStops?: boolean;             // fewest stops first, then the shortest time
  dominanceByEta?: boolean;         // research check: stricter label dominance (routing.ts)
  hybrid?: boolean;                 // physics x ML correction per edge (correction.ts); k then comes from the hybrid replay
  baselineFallback?: boolean;       // app only: the baseline charges up to 100 % where its usual target finds no plan
}

export interface RouteStop {
  nodeId: string;
  kind: "origin" | "station" | "via" | "destination";   // via: a waypoint the driver asked to pass
  title: string;
  town: string;
  lat: number;
  lon: number;
  maxKw?: number;
  own?: boolean;                     // user-defined point
  ac?: boolean;
  workProbPct?: number;              // probability the station works on arrival
  evses?: EvseStatus[];              // place status at planning time
  socArrivePct: number;
  chargeToPct?: number;
  chargeMinutes?: number;
  waitMinutes?: number;              // expected queue wait
  loadPct?: number;                  // place load at arrival, %
  places?: number;                   // number of charging places
  kmFromStart: number;
}

export interface RouteOption {
  found: boolean;
  risky: boolean;                    // found only without the safety margin
  ownMinSocPct?: number;             // baseline only: the lowest charge by its own constant consumption
  chargeLimitPct?: number;           // baseline only: charging target used when the usual one found no plan
  stops: RouteStop[];
  km: number;
  driveMinutes: number;
  chargeMinutes: number;
  waitMinutes: number;               // total expected queue wait
  totalMinutes: number;
  objectiveMinutes?: number;         // value of the objective (3.1): time with the risk penalties, minimised by the search
  arriveSocPct: number;
  minSocPct: number;
  energyKWh: number;
  climbM: number;                    // total climb, m
  descentM: number;
  geometry?: [number, number][];     // road polyline [lat, lon]
  path?: { nodeId: string; lat: number; lon: number; kmFromStart: number }[];  // all graph vertices, pass-through stations too
}

/**
 * Joins legs planned one after another (origin -> waypoints -> destination) into one plan.
 * The arrival of a leg and the start of the next one become a single "via" stop;
 * distances along the trip and path vertices are shifted by the length of earlier legs.
 */
export function joinLegs(legs: RouteOption[]): RouteOption {
  if (legs.length === 1) return legs[0];
  const found = legs.every((l) => l.found);
  const stops: RouteStop[] = [], path: NonNullable<RouteOption["path"]> = [], geometry: [number, number][] = [];
  let km = 0;
  legs.forEach((l, i) => {
    const last = i === legs.length - 1;
    l.stops.forEach((st, j) => {
      if (i > 0 && j === 0) return;                       // the same point as the previous leg's arrival
      const s2 = { ...st, kmFromStart: st.kmFromStart + km, nodeId: `${i}:${st.nodeId}` };
      if (st.kind === "destination" && !last) s2.kind = "via";
      stops.push(s2);
    });
    (l.path ?? []).forEach((p, j) => { if (i === 0 || j > 0) path.push({ ...p, kmFromStart: p.kmFromStart + km, nodeId: `${i}:${p.nodeId}` }); });
    (l.geometry ?? []).forEach((g) => geometry.push(g));
    km += l.km;
  });
  const sum = (f: (l: RouteOption) => number) => legs.reduce((a, l) => a + f(l), 0);
  return {
    found, risky: legs.some((l) => l.risky), stops, km,
    driveMinutes: sum((l) => l.driveMinutes), chargeMinutes: sum((l) => l.chargeMinutes), waitMinutes: sum((l) => l.waitMinutes),
    totalMinutes: sum((l) => l.totalMinutes), arriveSocPct: legs[legs.length - 1].arriveSocPct,
    minSocPct: Math.min(...legs.map((l) => l.minSocPct)), energyKWh: sum((l) => l.energyKWh),
    ...(legs.every((l) => l.objectiveMinutes !== undefined) ? { objectiveMinutes: sum((l) => l.objectiveMinutes!) } : {}),
    ...(legs.every((l) => l.ownMinSocPct !== undefined) ? { ownMinSocPct: Math.min(...legs.map((l) => l.ownMinSocPct!)) } : {}),
    climbM: sum((l) => l.climbM), descentM: sum((l) => l.descentM),
    ...(legs.some((l) => l.chargeLimitPct !== undefined) ? { chargeLimitPct: Math.max(...legs.map((l) => l.chargeLimitPct ?? 0)) } : {}),
    ...(geometry.length ? { geometry } : {}), ...(path.length ? { path } : {}),
  };
}

export interface RoutePlanResult {
  evpredict: RouteOption;
  baseline: RouteOption;
  stationsInCorridor: number;
  corridorKm: number;
  corridorStations: { lat: number; lon: number; state: StationState; maxKw: number; own?: boolean }[];
  road: boolean;                     // corridor along the road
}

const CIRCUITY = num("circuity");

/** Station state now: a place works, all places are down, or no data */
export type StationState = "up" | "down" | "unknown";
export const stationState = (evses?: readonly EvseStatus[]): StationState =>
  !evses?.length || evses.every((e) => e === "UNKNOWN") ? "unknown" : evses.some((e) => e === "AVAILABLE" || e === "CHARGING") ? "up" : "down";

/** Corridor width grows when no plan is found */
export const CORRIDOR_STEPS_KM = list("corridorStepsKm");

export function planRoute(req: RoutePlanRequest): RoutePlanResult {
  return planRouteDetailed(req).result;
}

/** Search internals of the chosen corridor, for simulation runs */
export interface RoutePlanDetails {
  result: RoutePlanResult;
  graph: Graph;
  nodes: CorridorNode[];
  plan: TripPlan | null;
  options: Parameters<typeof plan>[4];
}

export function planRouteDetailed(req: RoutePlanRequest): RoutePlanDetails {
  let last: RoutePlanDetails | undefined;
  // the risky fallback is searched only in the widest corridor
  for (const [i, corridorKm] of CORRIDOR_STEPS_KM.entries()) {
    last = planInCorridor(req, corridorKm, i === CORRIDOR_STEPS_KM.length - 1);
    if (last.result.evpredict.found && !last.result.evpredict.risky) return last;
  }
  return last!;
}

function planInCorridor(req: RoutePlanRequest, corridorKm: number, allowFallback = true): RoutePlanDetails {
  // skip edges longer than the best-case range
  const ideal = { lengthM: 1000, speedMs: num("edgeSpeedCity") / 3.6, gradePct: 0, tempC: num("comfortTemp") };
  const bestWhKm = segmentEnergyWh(req.vehicle, ideal).energyWh * num("edgePruneFactor");
  const maxEdgeKm = Math.min(num("maxEdgeKm"), (req.vehicle.usableKWh * 1000) / bestWhKm);
  const { graph, nodes } = buildCorridorGraph(req.from, req.to, req.stations, {
    corridorKm, circuity: CIRCUITY, maxEdgeKm, highwayKmh: Math.min(req.highwayKmh ?? num("edgeSpeedHighway"), num("edgeSpeedHighway")), connectors: req.connectors, vehicleMaxDcKw: req.maxDcKw, vehicleMaxAcKw: req.maxAcKw, now: req.now, road: req.road, status: req.status });
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const k = req.personalFactor;
  const kr = req.roadFactors ?? { city: k, suburban: k, highway: k };
  const hwKm = num("highwayEdgeMinKm");
  // relief: elevation difference of edge ends
  const dh = (e: { from: string; to: string }) => (nodeMap.get(e.to)?.elevM ?? 0) - (nodeMap.get(e.from)?.elevM ?? 0);
  const hw = (e: { from: string; to: string }) => req.wind
    ? headWindComponent(req.wind, bearingDeg(nodeMap.get(e.from)!, nodeMap.get(e.to)!)) : req.headWindMs;
  const edgeWh = (p: VehicleParams, kk: (km: number) => number, temp: number) => (e: { from: string; to: string; lengthKm: number; speedKmh: number }) =>
    (segmentEnergyWh(p, { lengthM: e.lengthKm * 1000, speedMs: e.speedKmh / 3.6, gradePct: 0, tempC: temp, headWindMs: hw(e),
      stopsPerKm: e.lengthKm > hwKm ? num("edgeStopsHighway") : num("edgeStopsCity") }).energyWh + reliefEnergyWh(p, Math.max(dh(e), 0), Math.max(-dh(e), 0))) * kk(e.lengthKm);
  const physicsEdge = edgeWh(req.vehicle, (km) => (km > hwKm ? kr.highway : kr.city), req.tempC);
  // hybrid: the correction sees each edge as a one-part trip with the edge speed, starts and road type
  const edgeCorrection = (e: { lengthKm: number; speedKmh: number }) => correctionRatio(CORRECTION_MODEL, req.vehicle, {
    parts: [{ type: e.lengthKm > hwKm ? "highway" : "city", km: e.lengthKm, speedKmh: e.speedKmh,
      stopsPerKm: e.lengthKm > hwKm ? num("edgeStopsHighway") : num("edgeStopsCity") }],
    tempC: req.tempC, headWindMs: req.headWindMs, elevGainM: 0, elevLossM: 0 });
  const ours = req.hybrid
    ? (e: { from: string; to: string; lengthKm: number; speedKmh: number }) => edgeWh(req.vehicle, () => k, req.tempC)(e) * edgeCorrection(e)
    : physicsEdge;
  // probability that a station works on arrival, from its live status
  const outage = req.queue?.outage ?? 0;
  const workProb = (id: string, hoursAhead: number) => {
    const n = nodeMap.get(id);
    if (n?.station?.own) return num("ownPointWorkProb");
    return n?.evses ? stationWorkProb(n.evses, (req.statusLeadH ?? 0) + hoursAhead, outage) : 1;
  };
  const opts = { tempC: req.tempC, socStart: req.socStartPct / 100, socMin: req.reservePct / 100, socArriveMin: req.reservePct / 100,
    chargeTargets: list("chargeTargets"), personalFactor: k, useHeuristic: true, vMaxKmh: num("heuristicSpeed"), edgeEnergy: ours,
    safetyFactor: req.safetyFactor ?? DEFAULT_SAFETY, workProb, minWorkProb: num("minWorkProb"), failurePenaltyH: num("failurePenaltyH"),
    stationArrivalReserve: num("stationArrivalReserve"), socTolerance: num("socTolerance"), queue: req.queue, fewerStops: req.fewerStops, dominanceByEta: req.dominanceByEta };
  let risky = false;
  let r = plan(graph, req.from.id, req.to.id, req.vehicle, opts);
  if (!r.label && allowFallback) {
    risky = true;
    r = plan(graph, req.from.id, req.to.id, req.vehicle, { ...opts, safetyFactor: 1, minWorkProb: 0, stationArrivalReserve: 0, chargeTargets: opts.chargeTargets });
  }
  const oursPlan = labelToPlan(r.label, r.expanded);
  // baseline: constant consumption of this car (SoH applied) at the trip temperature and a fixed speed,
  // without personalization, margins or station status
  const constWhKm = baselineWhPerKm(req.vehicle, req.tempC);
  const baseOpts = { whPerKm: constWhKm, socStart: req.socStartPct / 100, socMin: req.reservePct / 100, chargeTo: num("baselineChargeTo") };
  let basePlan = planBaseline(graph, req.from.id, req.to.id, req.vehicle, baseOpts);
  const baseFull = !basePlan && !!req.baselineFallback && baseOpts.chargeTo < 1;
  if (baseFull) basePlan = planBaseline(graph, req.from.id, req.to.id, req.vehicle, { ...baseOpts, chargeTo: 1 });

  // both plans are evaluated with the same consumption model
  const describe = (pl: TripPlan | null, isRisky: boolean): RouteOption => {
    if (!pl) return { found: false, risky: false, stops: [], km: 0, driveMinutes: 0, chargeMinutes: 0, waitMinutes: 0, totalMinutes: 0, arriveSocPct: 0, minSocPct: 0, energyKWh: 0, climbM: 0, descentM: 0 };
    const cap = req.vehicle.usableKWh * 1000;
    let soc = req.socStartPct / 100, km = 0, drive = 0, charge = 0, waited = 0, minSoc = soc, energy = 0, climb = 0, descent = 0;
    const stops: RouteStop[] = [];
    const path: NonNullable<RouteOption["path"]> = [];
    pl.steps.forEach((s, i) => {
      if (i > 0) {
        const e = graph.adj.get(pl.steps[i - 1].node)!.find((x) => x.to === s.node)!;
        const wh = ours(e); soc -= wh / cap; energy += wh; km += e.lengthKm; drive += (e.lengthKm / e.speedKmh) * 60;
        climb += Math.max(dh(e), 0); descent += Math.max(-dh(e), 0);
        minSoc = Math.min(minSoc, soc);
      }
      const n = nodeMap.get(s.node) as CorridorNode;
      const stop: RouteStop = { nodeId: s.node, kind: i === 0 ? "origin" : i === pl.steps.length - 1 ? "destination" : "station",
        title: n.station?.title ?? "", town: n.station?.town ?? "", lat: n.lat, lon: n.lon, maxKw: n.chargerKW,
        ...(n.station?.own ? { own: true } : {}), ...(n.ac ? { ac: true } : {}),
        socArrivePct: soc * 100, kmFromStart: km };
      if (i > 0 && i < pl.steps.length - 1 && n.chargerKW) {
        stop.workProbPct = workProb(s.node, (drive + charge + waited) / 60) * 100;
        if (n.evses) stop.evses = n.evses;
      }
      if (s.chargeTo !== undefined && soc < s.chargeTo) {
        // expected queue wait at arrival
        if (req.queue && n.places) {
          const rho = placeLoad(req.queue, clockHour(req.queue, (drive + charge + waited) / 60));
          const w = expectedWaitH(n.places, rho) * 60;
          stop.places = n.places; stop.loadPct = rho * 100; stop.waitMinutes = w; waited += w;
          soc -= (idlePowerW(req.vehicle, req.tempC) * w) / 60 / cap; minSoc = Math.min(minSoc, soc);
        }
        const m = chargeTimeH(req.vehicle, n.chargerKW!, Math.max(soc, 0), s.chargeTo, n.ac) * 60;
        stop.chargeToPct = s.chargeTo * 100; stop.chargeMinutes = m; charge += m; soc = s.chargeTo;
      }
      // pass-through stations are not stops, but stay on the path
      path.push({ nodeId: s.node, lat: n.lat, lon: n.lon, kmFromStart: km });
      if (stop.kind !== "station" || stop.chargeToPct !== undefined) stops.push(stop);
    });
    return { found: true, risky: isRisky, stops, path, km, driveMinutes: drive, chargeMinutes: charge, waitMinutes: waited, totalMinutes: drive + charge + waited,
      arriveSocPct: soc * 100, minSocPct: minSoc * 100, energyKWh: energy / 1000, climbM: climb, descentM: descent, objectiveMinutes: pl.plannedTimeH * 60 };
  };
  // what the baseline itself expected: its constant consumption on every edge, charging to its target
  const ownMinSoc = (pl: TripPlan) => {
    const cap = req.vehicle.usableKWh * 1000;
    let soc = req.socStartPct / 100, min = soc;
    pl.steps.forEach((s, i) => {
      if (i > 0) {
        const e = graph.adj.get(pl.steps[i - 1].node)!.find((x) => x.to === s.node)!;
        soc -= (constWhKm * e.lengthKm) / cap; min = Math.min(min, soc);
      }
      if (s.chargeTo !== undefined && soc < s.chargeTo) soc = s.chargeTo;
    });
    return min * 100;
  };
  const result: RoutePlanResult = {
    evpredict: describe(oursPlan, risky),
    baseline: { ...describe(basePlan, false), ...(basePlan ? { ownMinSocPct: ownMinSoc(basePlan) } : {}), ...(basePlan && baseFull ? { chargeLimitPct: 100 } : {}) },
    stationsInCorridor: nodes.length - 2,
    corridorKm,
    road: !!req.road,
    corridorStations: nodes.filter((n) => n.chargerKW).map((n) => ({ lat: n.lat, lon: n.lon, state: n.station?.own ? "up" as const : stationState(n.evses), maxKw: n.chargerKW!, ...(n.station?.own ? { own: true } : {}) })),
  };
  return { result, graph, nodes, plan: oursPlan, options: opts };
}

/** Constant consumption of the baseline planner, Wh/km: physics model at baselineSpeed and the trip temperature, flat road */
export const baselineWhPerKm = (p: VehicleParams, tempC: number) =>
  segmentEnergyWh(p, { lengthM: 1000, speedMs: num("baselineSpeed") / 3.6, gradePct: 0, tempC }).energyWh;

export const straightKm = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => haversineKm(a.lat, a.lon, b.lat, b.lon);
