// Plan execution in a simulated world the planner does not fully know:
// hidden driving style, weather, wind, noise and station failures.
import type { VehicleParams } from "./physics.ts";
import { segmentEnergyWh } from "./physics.ts";
import type { DriverProfile } from "./simulator.ts";
import { type Graph, type RouteEdge, type TripPlan, chargeTimeH, idlePowerW } from "./routing.ts";
import { type CorridorNode, type Wind, bearingDeg, haversineKm, headWindComponent } from "./stations.ts";
import { reliefEnergyWh } from "./trip.ts";
import { num, withDefaultParams } from "./params.ts";

// the world uses default road parameters, so PARAM_OVERRIDES only change the planner
const WORLD = withDefaultParams(() => ({ hwKm: num("highwayEdgeMinKm"), stopsHw: num("edgeStopsHighway"),
  stopsCity: num("edgeStopsCity"), cityKmh: num("edgeSpeedCity") }));

export interface WorldTruth {
  vehicle: VehicleParams;              // true parameters (actual SoH)
  driver: DriverProfile;               // hidden driving style
  tempC: number;
  headWindMs: number;                  // constant headwind (if wind is not set)
  wind?: Wind;                         // wind with direction
  relief?: boolean;                    // use node elevations
  edgeNoise: () => number;             // edge noise multiplier
  /** Does the station work elapsedH after departure */
  stationWorks: (nodeId: string, elapsedH: number) => boolean;
  /** Queue wait at a station, h, when arriving elapsedH after departure */
  waitH?: (nodeId: string, elapsedH: number) => number;
  circuity: number;
}

export interface Adaptation {
  /** Replan from the current node with the current SoC, elapsedH after departure */
  replan: (from: string, soc: number, exclude: ReadonlySet<string>, elapsedH: number) => TripPlan | null;
  /** Live status feed: is a planned station reported down elapsedH after departure */
  liveDown?: (nodeId: string, elapsedH: number) => boolean;
  /** Replan when actual SoC is below plan by more than this */
  deviation?: number;
  maxReplans?: number;
}

export interface ExecutionResult {
  completed: boolean;                  // reached destination
  belowReserve: boolean;               // SoC fell below reserve
  minSoc: number;
  arriveSoc: number;
  timeH: number;
  chargeStops: number;
  failedStations: number;              // planned station not working
  detours: number;
  replans: number;
  waitH?: number;                      // total queue wait
}

export function trueEdgeWh(w: WorldTruth, e: Pick<RouteEdge, "lengthKm" | "speedKmh">,
  ends?: { from: { lat: number; lon: number; elevM: number }; to: { lat: number; lon: number; elevM: number } }) {
  const p = { ...w.vehicle, hvacWPerDeg: w.vehicle.hvacWPerDeg * w.driver.hvacFactor };
  const v = e.speedKmh * w.driver.speedFactor;
  const stops = (e.lengthKm > WORLD.hwKm ? WORLD.stopsHw : WORLD.stopsCity) * w.driver.stopsFactor;
  const headWindMs = w.wind && ends ? headWindComponent(w.wind, bearingDeg(ends.from, ends.to)) : w.headWindMs;
  const dh = w.relief && ends ? ends.to.elevM - ends.from.elevM : 0;
  return (segmentEnergyWh(p, { lengthM: e.lengthKm * 1000, speedMs: v / 3.6, gradePct: 0, tempC: w.tempC,
    headWindMs, stopsPerKm: stops }).energyWh + reliefEnergyWh(p, Math.max(dh, 0), Math.max(-dh, 0))) * w.edgeNoise();
}

export function executePlan(plan: TripPlan, g: Graph, nodes: Map<string, CorridorNode>, w: WorldTruth,
  socStart: number, socReserve: number, adapt?: Adaptation): ExecutionResult {
  const cap = w.vehicle.usableKWh * 1000;
  const w_ = w;
  let soc = socStart, minSoc = socStart, timeH = 0, chargeStops = 0, failed = 0, detours = 0, replans = 0, waited = 0, deadInQueue = false;
  // queue wait: time and auxiliary energy
  const wait = (nodeId: string) => {
    const w = w_.waitH?.(nodeId, timeH) ?? 0;
    timeH += w; waited += w;
    soc -= (idlePowerW(w_.vehicle, w_.tempC) * w) / cap;
    minSoc = Math.min(minSoc, soc);
    if (soc < 0) deadInQueue = true;
  };
  const exclude = new Set<string>();
  let steps = plan.steps;
  const tryReplan = (from: string) => {
    if (!adapt || replans >= (adapt.maxReplans ?? num("maxReplans"))) return false;
    const np = adapt.replan(from, soc, exclude, timeH);
    if (!np) return false;
    replans++; steps = np.steps; return true;
  };
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    // replan when SoC is well below plan
    if (i > 0 && adapt?.deviation !== undefined && step.socArrive !== undefined && i < steps.length - 1
      && soc < step.socArrive - adapt.deviation && tryReplan(step.node)) { i = -1; continue; }
    if (step.chargeTo !== undefined && soc < step.chargeTo) {
      const here = nodes.get(step.node)!;
      if (w.stationWorks(step.node, timeH)) {
        wait(step.node);
        timeH += chargeTimeH(w.vehicle, here.chargerKW!, Math.max(soc, 0), step.chargeTo, here.ac);
        soc = step.chargeTo; chargeStops++;
      } else {
        failed++;
        exclude.add(step.node);
        timeH += 10 / 60; // time to try and give up
        if (tryReplan(step.node)) { i = -1; continue; }
        // without replanning the driver looks for another station within 20 km
        const alt = [...nodes.values()]
          .filter((n) => n.chargerKW && n.id !== here.id && w.stationWorks(n.id, timeH))
          .map((n) => ({ n, km: haversineKm(here.lat, here.lon, n.lat, n.lon) * w.circuity }))
          .filter((x) => x.km <= 20)
          .sort((a, b) => a.km - b.km)[0];
        if (alt) {
          const leg = { lengthKm: alt.km, speedKmh: WORLD.cityKmh };
          const legEnds = { from: here, to: alt.n };
          const there = soc - trueEdgeWh(w, leg, legEnds) / cap;
          if (there >= 0) {
            detours++;
            soc = there; wait(alt.n.id);
            timeH += (2 * alt.km) / WORLD.cityKmh + chargeTimeH(w.vehicle, alt.n.chargerKW!, Math.max(soc, 0), step.chargeTo, alt.n.ac);
            soc = step.chargeTo - trueEdgeWh(w, leg, { from: alt.n, to: here }) / cap; chargeStops++;
            minSoc = Math.min(minSoc, there);
          }
        }
      }
    }
    if (i === steps.length - 1) break;
    // live feed: a planned station ahead went down, replan before driving on
    if (adapt?.liveDown) {
      const down = steps.slice(i + 1).find((x) => x.chargeTo !== undefined && !exclude.has(x.node) && adapt.liveDown!(x.node, timeH));
      if (down) { exclude.add(down.node); if (tryReplan(step.node)) { i = -1; continue; } }
    }
    const e = g.adj.get(step.node)!.find((x) => x.to === steps[i + 1].node)!;
    soc -= trueEdgeWh(w, e, { from: nodes.get(e.from)!, to: nodes.get(e.to)! }) / cap;
    timeH += e.lengthKm / (e.speedKmh * w.driver.speedFactor);
    minSoc = Math.min(minSoc, soc);
    if (soc < 0) {
      return { completed: false, belowReserve: true, minSoc: soc, arriveSoc: soc, timeH, chargeStops, failedStations: failed, detours, replans, ...(w.waitH ? { waitH: waited } : {}) };
    }
  }
  return { completed: !deadInQueue, belowReserve: minSoc < socReserve, minSoc, arriveSoc: soc, timeH, chargeStops, failedStations: failed, detours, replans, ...(w.waitH ? { waitH: waited } : {}) };
}
