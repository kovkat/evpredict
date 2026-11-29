// Stress station registry for sensitivity analysis: 568 of 572 stations in the OCM snapshot are
// operational with few check-ins, so some index parameters have no effect there.
// Location, power and connectors stay real; status, verification age and check-ins are drawn
// with a fixed seed so that every index parameter affects a share of stations.
import { createRng, type StationRecord } from "../../lib/energy/src/index.ts";

const STATUS: [number | null, number][] = [[50, 0.55], [null, 0.15], [75, 0.1], [30, 0.1], [100, 0.06], [150, 0.04]];

export function diverseStations(stations: StationRecord[], now: Date, seed = 7): StationRecord[] {
  const rng = createRng(seed);
  return stations.map((s) => {
    let u = rng.next(), status: number | null = 50;
    for (const [st, p] of STATUS) { if (u < p) { status = st; break; } u -= p; }
    const never = rng.next() < 0.2;
    const ageYears = rng.next() * 6;
    const ok = rng.next() < 0.3 ? 1 + Math.floor(rng.next() * 4) : 0;
    const failed = rng.next() < 0.2 ? 1 + Math.floor(rng.next() * 2) : 0;
    return { ...s, statusTypeId: status, checkinsOk: ok, checkinsFailed: failed,
      lastVerified: never ? null : new Date(now.getTime() - ageYears * 365.25 * 86400000).toISOString() };
  });
}
