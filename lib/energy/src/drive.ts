// En route: where the car is on the plan, how far the charge is from the planned one,
// and whether the plan has to be rebuilt from here.
import type { RouteOption, RouteStop } from "./route-planner.ts";
import type { EvseStatus } from "./status.ts";
import { haversineKm } from "./stations.ts";
import { num } from "./params.ts";

export type DriveAction = "ok" | "replan-soc" | "replan-station" | "off-route" | "arrived";

export interface DriveCheck {
  kmDone: number;                 // along the plan
  kmLeft: number;
  offRouteKm: number;             // distance from the plan line
  plannedSocPct: number;          // planned charge at this point
  deviationPct: number;           // planned minus actual, p.p.
  next?: RouteStop;               // next charging stop
  kmToNext?: number;
  projectedNextPct?: number;      // charge on arrival at the next stop at the consumption so far
  action: DriveAction;
}

interface Track { pts: { lat: number; lon: number; km: number }[] }

/** Plan line with distance from the start; road geometry is scaled to the plan length */
function track(plan: RouteOption): Track {
  const raw = plan.geometry?.length ? plan.geometry.map(([lat, lon]) => ({ lat, lon })) : plan.stops.map((s) => ({ lat: s.lat, lon: s.lon }));
  const pts = [{ ...raw[0], km: 0 }];
  for (let i = 1; i < raw.length; i++) pts.push({ ...raw[i], km: pts[i - 1].km + haversineKm(raw[i - 1].lat, raw[i - 1].lon, raw[i].lat, raw[i].lon) });
  const scale = pts.at(-1)!.km > 0 ? plan.km / pts.at(-1)!.km : 1;
  return { pts: pts.map((p) => ({ ...p, km: p.km * scale })) };
}

/** Point of the plan line at a distance from the start, km (used to replay a trip) */
export function pointAt(plan: RouteOption, km: number): { lat: number; lon: number } {
  const { pts } = track(plan);
  if (km <= 0) return { lat: pts[0].lat, lon: pts[0].lon };
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].km >= km) {
      const a = pts[i - 1], b = pts[i], t = b.km > a.km ? (km - a.km) / (b.km - a.km) : 1;
      return { lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon) };
    }
  }
  return { lat: pts.at(-1)!.lat, lon: pts.at(-1)!.lon };
}

/** Nearest point of the plan line: distance along the plan and from it, km */
export function locateOnPlan(plan: RouteOption, lat: number, lon: number): { km: number; offKm: number } {
  const { pts } = track(plan);
  let best = { km: 0, offKm: Infinity };
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180), ky = 110.57;   // local flat projection, km per degree
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const ax = (a.lon - lon) * kx, ay = (a.lat - lat) * ky, bx = (b.lon - lon) * kx, by = (b.lat - lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(Math.max(-(ax * dx + ay * dy) / len2, 0), 1) : 0;
    const off = Math.hypot(ax + t * dx, ay + t * dy);
    if (off < best.offKm) best = { km: a.km + t * (b.km - a.km), offKm: off };
  }
  return best;
}

/** Planned charge at a distance along the plan: linear between departure from one stop and arrival at the next */
export function plannedSocAt(plan: RouteOption, km: number): number {
  const s = plan.stops;
  for (let i = 1; i < s.length; i++) {
    if (km <= s[i].kmFromStart || i === s.length - 1) {
      const dep = s[i - 1].chargeToPct ?? s[i - 1].socArrivePct;
      const leg = s[i].kmFromStart - s[i - 1].kmFromStart;
      const t = leg > 0 ? Math.min(Math.max((km - s[i - 1].kmFromStart) / leg, 0), 1) : 1;
      return dep + t * (s[i].socArrivePct - dep);
    }
  }
  return s.at(-1)?.socArrivePct ?? 0;
}

/** Station id of a plan stop: "s123", or "1:s123" in a plan joined from legs through waypoints */
export function stationIdOf(nodeId: string): number | undefined {
  const m = /(?:^|:)s(\d+)$/.exec(nodeId);
  return m ? Number(m[1]) : undefined;
}

const works = (e: EvseStatus) => e === "AVAILABLE" || e === "CHARGING";

export function checkDrive(plan: RouteOption, at: { lat: number; lon: number }, socNowPct: number,
  nextStatus?: readonly EvseStatus[]): DriveCheck {
  const { km, offKm } = locateOnPlan(plan, at.lat, at.lon);
  const planned = plannedSocAt(plan, km);
  const dev = planned - socNowPct;
  const nextIdx = plan.stops.findIndex((s) => s.kind !== "origin" && s.kmFromStart > km + 0.5);
  const next = nextIdx >= 0 ? plan.stops[nextIdx] : undefined;
  const base = { kmDone: km, kmLeft: Math.max(plan.km - km, 0), offRouteKm: offKm, plannedSocPct: planned, deviationPct: dev };
  // the end of the line counts as arrival only near it: a phone far away projects onto the end too
  if (!next) return { ...base, action: offKm > num("driveOffRouteKm") ? "off-route" : "arrived" };

  // consumption on the current leg so far, scaled to what remains of it
  const prev = plan.stops[nextIdx - 1];
  const dep = prev.chargeToPct ?? prev.socArrivePct;
  const legKm = next.kmFromStart - prev.kmFromStart, doneKm = km - prev.kmFromStart;
  const plannedDrop = dep - next.socArrivePct;
  const ratio = doneKm >= num("driveMinLegKm") && dep - planned > 0 ? (dep - socNowPct) / (dep - planned) : 1;
  const projected = socNowPct - Math.max(plannedDrop * (1 - doneKm / Math.max(legKm, 1e-9)), 0) * ratio;
  const withNext = { ...base, next, kmToNext: next.kmFromStart - km, projectedNextPct: projected };

  let action: DriveAction = "ok";
  if (offKm > num("driveOffRouteKm")) action = "off-route";
  else if (next.kind === "station" && !next.own && nextStatus?.some((e) => e !== "UNKNOWN") && !nextStatus.some(works)) action = "replan-station";
  else if (dev > num("replanDeviation") * 100) action = "replan-soc";
  return { ...withNext, action };
}
