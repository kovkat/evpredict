// Advice en route: when the charge falls faster than planned, what the driver can change on the rest of the leg
// (lower highway speed, cabin set point closer to the outside temperature) to reach the next stop with the reserve.
// The effect is computed by the same physics model as the plan; the excess consumption observed so far
// is assumed to persist, so the change scales the remaining consumption by the model ratio.
import type { VehicleParams } from "./physics.ts";
import { segmentEnergyWh } from "./physics.ts";
import { num, list } from "./params.ts";

export interface DriveAdviceInput {
  vehicle: VehicleParams;
  tempC: number;
  headWindMs?: number;
  km: number;              // distance left to the next stop
  speedKmh: number;        // planned cruising speed on the rest of the leg
  actualKmh?: number;      // cruising speed so far (GPS), when the driver goes faster than planned
  socNowPct: number;
  projectedPct: number;    // charge on arrival at the next stop at the consumption so far
  targetPct: number;       // charge needed on arrival: the reserve, plus the arrival reserve at a station
}

export interface DriveAdviceOption {
  speedKmh?: number;       // keep at most this speed
  cabinShiftC?: number;    // cabin set point this much closer to the outside temperature
  arrivePct: number;       // expected charge on arrival with the change
  extraMin: number;        // longer drive to the next stop, min
  enough: boolean;         // arrival charge reaches the target
}

/** Remaining energy per km at a speed with the HVAC load scaled, Wh */
function whPerKm(i: DriveAdviceInput, speedKmh: number, hvacScale: number) {
  const p = { ...i.vehicle, hvacWPerDeg: i.vehicle.hvacWPerDeg * hvacScale };
  return segmentEnergyWh(p, { lengthM: 1000, speedMs: speedKmh / 3.6, gradePct: 0, tempC: i.tempC, headWindMs: i.headWindMs,
    stopsPerKm: num("edgeStopsHighway") }).energyWh;
}

/** Candidate changes for the rest of the leg; empty when the charge already suffices or the leg is too short to matter */
export function driveAdvice(i: DriveAdviceInput): DriveAdviceOption[] {
  const drop = i.socNowPct - i.projectedPct;             // charge the rest of the leg takes at the consumption so far
  if (i.projectedPct >= i.targetPct || drop <= 0 || i.km <= 0) return [];
  // the speed the consumption so far corresponds to: the planned one, or the actual one if higher
  const now = Math.max(i.actualKmh ?? i.speedKmh, i.speedKmh);
  const base = whPerKm(i, now, 1);
  const gap = Math.abs(i.tempC - num("comfortTemp")), shift = num("recoCabinShift");
  const shifts = gap > num("whatIfClimateDelta") ? [0, shift] : [0];
  // the planned speed if the driver goes faster, then the speeds the route recommendation checks (3.8.2)
  const speeds = [now, ...new Set([i.speedKmh, ...list("recoRouteSpeeds")].filter((v) => v < now))];
  const out: DriveAdviceOption[] = [];
  for (const v of speeds) for (const s of shifts) {
    if (v === now && s === 0) continue;
    const scale = s ? (gap - s) / gap : 1;
    const arrivePct = i.socNowPct - drop * (whPerKm(i, v, scale) / base);
    out.push({ ...(v !== now ? { speedKmh: v } : {}), ...(s ? { cabinShiftC: s } : {}), arrivePct,
      extraMin: 60 * i.km * (1 / v - 1 / now), enough: arrivePct >= i.targetPct });
  }
  // the cheapest change that is enough first (least added time, then the smallest change), then the rest by arrival charge
  const size = (o: DriveAdviceOption) => (o.speedKmh ? 1 : 0) + (o.cabinShiftC ? 1 : 0);
  return out.sort((a, b) => Number(b.enough) - Number(a.enough)
    || (a.enough ? a.extraMin - b.extraMin || size(a) - size(b) : b.arrivePct - a.arrivePct));
}
