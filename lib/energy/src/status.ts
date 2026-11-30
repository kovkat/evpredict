// Live status of charging places (EVSE) in OCPI 2.2.1 terms and the probability that a station
// still works when the car arrives.
// Each place alternates between working and failed periods with exponential durations
// (two-state Markov process): failure rate λ, repair rate μ = 1/D, long-run availability A = μ/(λ+μ).
//   P(up at t | up now)   = A + (1 − A)·e^{−(λ+μ)t}
//   P(up at t | down now) = A·(1 − e^{−(λ+μ)t})
// A station works if at least one of its places works.
// Until operators share their feeds, the same process drives a status simulator.
import { createRng } from "./rng.ts";
import { num } from "./params.ts";
import { type QueueScenario, placeLoad, stationPlaces } from "./queue.ts";
import type { StationRecord } from "./stations.ts";

/** OCPI 2.2.1 EVSE statuses used here */
export type EvseStatus = "AVAILABLE" | "CHARGING" | "OUTOFORDER" | "UNKNOWN";

export interface StationStatus {
  stationId: number;
  evses: EvseStatus[];
  updated: string;          // ISO time of the snapshot
  simulated: boolean;       // true until an operator feed is connected
}

const rates = () => {
  const A = num("placeAvailability"), mu = 1 / num("meanDowntimeH");
  return { A, mu, lambda: (mu * (1 - A)) / A };
};

/** Probability that a place works hoursAhead from now, given its status now */
export function placeWorkProb(status: EvseStatus, hoursAhead: number): number {
  const { A, mu, lambda } = rates();
  const e = Math.exp(-(lambda + mu) * Math.max(hoursAhead, 0));
  if (status === "OUTOFORDER") return A * (1 - e);
  if (status === "UNKNOWN") return A;           // no link to this place only
  return A + (1 - A) * e;
}

/** Probability that at least one place works hoursAhead from now.
 *  Places fail independently; a station with no data from any place is offline as a whole
 *  (shared power or link), so the outage share s applies once per station, not per place. */
export function stationWorkProb(evses: readonly EvseStatus[], hoursAhead: number, outage = 0): number {
  const A = num("placeAvailability");
  if (!evses.length || evses.every((e) => e === "UNKNOWN"))
    return (1 - outage) * (1 - (1 - A) ** Math.max(evses.length, 1));
  return 1 - evses.reduce((q, s) => q * (1 - placeWorkProb(s, hoursAhead)), 1);
}


/** Is the place up t hours after the start of its process (stationary at t = 0) */
export function placeUp(seed: number, tHours: number): boolean {
  const { A, mu, lambda } = rates();
  const rng = createRng(seed);
  let up = rng.next() < A, t = 0;
  for (;;) {
    const d = -Math.log(1 - rng.next()) / (up ? lambda : mu);
    if (t + d > tHours) return up;
    t += d; up = !up;
  }
}

const hash = (...xs: number[]) => xs.reduce((h, x) => Math.imul(h ^ (x >>> 0), 0x9e3779b1) >>> 0, 0x811c9dc5);
const EPOCH = Date.UTC(2026, 0, 1);

/** Kyiv local hour of a moment */
export const kyivHour = (d: Date) => {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(d).split(":").map(Number);
  return h + m / 60;
};

/** Simulated live status of a station at a moment; deterministic for the same station and time */
export function simulatedStatus(s: Pick<StationRecord, "id" | "points" | "connectors">, at: Date,
  scenario?: Pick<QueueScenario, "load" | "outage">): StationStatus {
  const t = Math.abs(at.getTime() - EPOCH) / 3.6e6;
  const places = stationPlaces(s);
  const offline = (scenario?.outage ?? 0) > 0 && createRng(hash(s.id, 7)).next() < scenario!.outage;
  const slot = Math.floor(t * 4);                                    // occupancy changes every 15 min
  const load = scenario?.load ? placeLoad({ load: scenario.load, outage: scenario.outage, departureHour: kyivHour(at) }, kyivHour(at)) : 0;
  const evses: EvseStatus[] = Array.from({ length: places }, (_, i) => {
    if (offline) return "UNKNOWN";
    if (!placeUp(hash(s.id, i, 1), t)) return "OUTOFORDER";
    return load > 0 && createRng(hash(s.id, i, slot)).next() < load ? "CHARGING" : "AVAILABLE";
  });
  return { stationId: s.id, evses, updated: at.toISOString(), simulated: true };
}
