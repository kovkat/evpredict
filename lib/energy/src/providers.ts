// Data sources. The models take station status and trips in one format; where the data comes from
// is a provider: the simulator for controlled experiments, an operator feed (OCPI 2.2.1) in live mode.
// Live mode never falls back to the simulator: without data a place is UNKNOWN.
import type { EvseStatus } from "./status.ts";
import { simulatedStatus } from "./status.ts";
import type { StationRecord } from "./stations.ts";
import type { QueueScenario } from "./queue.ts";

export type DataMode = "simulation" | "live";

/** EVSE statuses of OCPI 2.2.1, module Locations */
export const OCPI_STATUSES = ["AVAILABLE", "BLOCKED", "CHARGING", "INOPERATIVE", "OUTOFORDER", "PLANNED", "REMOVED", "RESERVED", "UNKNOWN"] as const;
export type OcpiStatus = (typeof OCPI_STATUSES)[number];

/** Two separate questions about a place: does it work, and can I charge on it now */
export interface PlaceState {
  ocpi: OcpiStatus;
  condition: "working" | "faulty" | "unavailable" | "unknown" | "absent";
  availability: "free" | "busy" | "reserved" | "blocked" | "none" | "unknown";
}

// names some feeds use outside the standard
const ALIASES: Record<string, OcpiStatus> = {
  BUSY: "CHARGING", OCCUPIED: "CHARGING", PREPARING: "CHARGING", FINISHING: "CHARGING", SUSPENDEDEV: "CHARGING", SUSPENDEDEVSE: "CHARGING",
  FAULTED: "OUTOFORDER", FAULT: "OUTOFORDER", BROKEN: "OUTOFORDER", ERROR: "OUTOFORDER",
  UNAVAILABLE: "INOPERATIVE", MAINTENANCE: "INOPERATIVE",
  OFFLINE: "UNKNOWN", NOCOMMUNICATION: "UNKNOWN", FREE: "AVAILABLE",
};

export function normalizeStatus(raw: string | undefined | null): OcpiStatus {
  const s = String(raw ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  return (OCPI_STATUSES as readonly string[]).includes(s) ? (s as OcpiStatus) : ALIASES[s] ?? "UNKNOWN";
}

export function placeState(raw: string | undefined | null): PlaceState {
  const ocpi = normalizeStatus(raw);
  switch (ocpi) {
    case "AVAILABLE": return { ocpi, condition: "working", availability: "free" };
    case "CHARGING": return { ocpi, condition: "working", availability: "busy" };
    case "RESERVED": return { ocpi, condition: "working", availability: "reserved" };
    case "BLOCKED": return { ocpi, condition: "working", availability: "blocked" };
    case "INOPERATIVE": return { ocpi, condition: "unavailable", availability: "none" };
    case "OUTOFORDER": return { ocpi, condition: "faulty", availability: "none" };
    case "PLANNED": case "REMOVED": return { ocpi, condition: "absent", availability: "none" };
    default: return { ocpi, condition: "unknown", availability: "unknown" };
  }
}

/** The four states the availability model uses; null for places that do not exist (planned, removed) */
export function modelStatus(s: OcpiStatus): EvseStatus | null {
  const st = placeState(s);
  if (st.condition === "absent") return null;
  if (st.condition === "working") return st.availability === "free" ? "AVAILABLE" : "CHARGING";
  if (st.condition === "unknown") return "UNKNOWN";
  return "OUTOFORDER";
}

export interface StationStatusReport {
  stationId: number;
  places: OcpiStatus[];
  updated: string | null;          // time the source reported, null without data
  source: "simulation" | "operator" | "none";
  stale?: boolean;                 // the operator reported, but too long ago
}

/** Common contract of status sources; the planner does not know which one it got */
export interface StationStatusProvider {
  readonly mode: DataMode;
  readonly name: string;
  status(stations: readonly StationRecord[], at: Date): Promise<Map<number, StationStatusReport>>;
}

/** Controlled experiments: places fail and get repaired by the model of section 3.5, occupancy by a scenario */
export class SimulatedStatusProvider implements StationStatusProvider {
  readonly mode = "simulation" as const;
  readonly name = "Симулятор статусу";
  private scenario?: Pick<QueueScenario, "load" | "outage">;
  constructor(scenario?: Pick<QueueScenario, "load" | "outage">) { this.scenario = scenario; }
  async status(stations: readonly StationRecord[], at: Date) {
    return new Map(stations.map((s) => {
      const st = simulatedStatus(s, at, this.scenario);
      return [s.id, { stationId: s.id, places: st.evses, updated: st.updated, source: "simulation" as const }];
    }));
  }
}

/** Places of a station for the planner; no report means no data */
export function evsesForModel(r: StationStatusReport | undefined, places: number): EvseStatus[] {
  if (!r || !r.places.length) return Array(places).fill("UNKNOWN");
  const out = r.places.map(modelStatus).filter((s): s is EvseStatus => s !== null);
  return out.length ? out : Array(places).fill("UNKNOWN");
}
