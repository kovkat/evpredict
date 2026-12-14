// Hybrid model: physics energy times an ML correction learned on real trips (VED, Shanghai).
// The correction is a small gradient-boosted tree ensemble exported by
// research/ved/hybrid_export.py; it predicts the ratio actual / physics from what
// the app knows about a trip, so the personal factor k is learned on top of it (model M4a).
import type { VehicleParams } from "./physics.ts";
import { type TripInput, tripKm, tripEnergyWh } from "./trip.ts";

interface TreeNode { nodeid: number; depth?: number; leaf?: number; split?: string; split_condition?: number; yes?: number; no?: number; missing?: number; children?: TreeNode[]; }
export interface CorrectionModel {
  source: string;
  features: string[];
  base: number;
  ratioClip: [number, number] | number[];
  fluctM2S2PerKm: number;
  trees: TreeNode[];
  checks: { x: Record<string, number>; ratio: number }[];
  metrics: Record<string, unknown>;
}

function leaf(node: TreeNode, x: Record<string, number>): number {
  let n = node;
  while (n.leaf === undefined) {
    const v = x[n.split!];
    const next = v === undefined || Number.isNaN(v) ? n.missing : Math.fround(v) < Math.fround(n.split_condition!) ? n.yes : n.no;   // XGBoost compares in float32
    n = n.children!.find((c) => c.nodeid === next)!;
  }
  return n.leaf;
}

/** Raw ensemble output (no clipping), as XGBoost predict() */
export const correctionRaw = (m: CorrectionModel, x: Record<string, number>) =>
  m.trees.reduce((s, t) => s + leaf(t, x), m.base);

/** Trip features in the units the model was trained on */
export function correctionFeatures(m: CorrectionModel, p: VehicleParams, trip: TripInput): Record<string, number> {
  const km = tripKm(trip);
  const hours = trip.parts.reduce((s, x) => s + x.km / x.speedKmh, 0);
  const v = km / hours;                                         // mean moving speed, km/h
  // the app counts equivalent starts per km; VED counts full stops (research/ved/experiment.py)
  const full = trip.parts.reduce((s, x) => s + x.km * Math.max(0, x.stopsPerKm - m.fluctM2S2PerKm / (x.speedKmh / 3.6) ** 2), 0) / km;
  const flat: TripInput = { ...trip, elevGainM: 0, elevLossM: 0 };
  return {
    v_mean_moving: v, stops_per_km: full,
    share_highway: trip.parts.filter((x) => x.type === "highway").reduce((s, x) => s + x.km, 0) / km,
    oat: trip.tempC, mass_kg: p.massKg, phys_wh_km: tripEnergyWh(p, flat) / km,
  };
}

/** Correction ratio for a trip, clipped to the trained range */
export function correctionRatio(m: CorrectionModel, p: VehicleParams, trip: TripInput): number {
  const [lo, hi] = m.ratioClip;
  return Math.min(hi, Math.max(lo, correctionRaw(m, correctionFeatures(m, p, trip))));
}
