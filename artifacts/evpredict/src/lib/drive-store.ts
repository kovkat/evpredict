// Active trip on this device: the plan, the request it was built from and the replans so far
import { useSyncExternalStore } from "react";
import type { MapPlan } from "@/components/route-map";

export interface ActiveTrip {
  body: Record<string, unknown>;     // route request, with resolved weather
  plan: MapPlan;
  startedAt: string;
  replans: number;
  log: { at: string; km: number; socPct: number }[];
  demo?: boolean;
  avoid?: number[];                  // stations the driver found not working on arrival, left out when replanning
  origin?: string;                   // the first departure place, kept after replanning                    // replayed trip: simulated position and charge
}

const KEY = "evpredict.drive";
const listeners = new Set<() => void>();
let cache: ActiveTrip | null | undefined;

function read(): ActiveTrip | null {
  if (cache === undefined) {
    try { cache = JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { cache = null; }
  }
  return cache ?? null;
}

export function setActiveTrip(t: ActiveTrip | null) {
  cache = t;
  try { if (t) localStorage.setItem(KEY, JSON.stringify(t)); else localStorage.removeItem(KEY); } catch { /* storage unavailable */ }
  listeners.forEach((l) => l());
}

export const useActiveTrip = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, read, () => null);
