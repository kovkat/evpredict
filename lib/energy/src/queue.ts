// Station queue as M/G/c. Wait probability: Erlang C; mean wait: Allen-Cunneen approximation
//   W_q = C(c, a) * S / (c - a) * (1 + cs^2) / 2,  a = c * rho
// Place load rho(h) = u * g(h) / (1 - s), s = share of stations without power.
// S, cs^2, g(h) and u come from UK rapid charger sessions (research/params/queue_uk.py).
import type { StationRecord } from "./stations.ts";
import { list, num } from "./params.ts";

export interface QueueScenario {
  load: number;              // mean share of time a place is busy
  outage: number;            // share of stations without power
  departureHour: number;     // local departure hour
}

/** Erlang C wait probability, a = offered load in erlangs */
export function erlangC(c: number, a: number): number {
  if (a <= 0) return 0;
  if (a >= c) return 1;
  // Erlang B recursion, then C
  let b = 1;
  for (let k = 1; k <= c; k++) b = (a * b) / (k + a * b);
  return b / (1 - (a / c) * (1 - b));
}

/** Charging places: OCM NumberOfPoints, capped by the number of connectors */
export function stationPlaces(s: Pick<StationRecord, "points" | "connectors">): number {
  const p = Math.max(1, Math.round(s.points || 1));
  return s.connectors.length ? Math.min(p, s.connectors.length) : p;
}

/** Load of one place at hour h */
export function placeLoad(q: QueueScenario, hour: number): number {
  if (q.load <= 0) return 0;
  const g = list("queueProfile");
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  return Math.min((q.load * g[h]) / Math.max(1 - q.outage, 1e-6), num("queueRhoMax"));
}

/** Mean wait, h */
export function expectedWaitH(places: number, rho: number): number {
  if (rho <= 0) return 0;
  const S = num("queueServiceMin") / 60, a = places * rho;
  return (erlangC(places, a) * S) / (places - a) * (1 + num("queueServiceCv2")) / 2;
}

/** Sampled wait: exponential with mean W_q / C, with probability C */
export function sampleWaitH(places: number, rho: number, u1: number, u2: number): number {
  if (rho <= 0) return 0;
  const C = erlangC(places, places * rho);
  if (u1 >= C) return 0;
  return -Math.log(1 - u2) * (expectedWaitH(places, rho) / C);
}

/** Local hour after elapsedH */
export const clockHour = (q: QueueScenario, elapsedH: number) => (q.departureHour + elapsedH) % 24;
