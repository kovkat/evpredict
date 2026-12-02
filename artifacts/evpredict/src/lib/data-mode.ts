// Where station status comes from. Learning mode: the status simulator, labelled everywhere.
// Live mode: operator data over OCPI; without it the app shows "no current data", never the simulator.
import { useSyncExternalStore } from "react";
import type { DataMode } from "@workspace/energy";

const KEY = "evpredict.dataMode";
const listeners = new Set<() => void>();
const read = (): DataMode => { try { return localStorage.getItem(KEY) === "live" ? "live" : "simulation"; } catch { return "simulation"; } };

export function setDataMode(m: DataMode) {
  try { localStorage.setItem(KEY, m); } catch { /* storage unavailable */ }
  listeners.forEach((l) => l());
}
export const useDataMode = () => useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, read, () => "simulation" as DataMode);
export const MODE_LABEL: Record<DataMode, string> = { simulation: "Навчальний режим", live: "Реальні дані" };
