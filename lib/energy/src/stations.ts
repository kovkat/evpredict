// Charging stations from the open registry and the corridor graph.
import type { Connector } from "./vehicles.ts";
import type { Graph, RouteEdge, RouteNode } from "./routing.ts";
import { buildGraph } from "./routing.ts";
import { num } from "./params.ts";
import { stationPlaces } from "./queue.ts";
import type { EvseStatus } from "./status.ts";

export interface StationRecord {
  id: number;
  title: string;
  town: string;
  lat: number;
  lon: number;
  maxKw: number;
  dc: boolean;
  connectors: string[];
  points: number;
  statusTypeId: number | null;
  operatorId?: number | null;
  lastVerified: string | null;
  elevM?: number;          // elevation, m
  own?: boolean;           // user-defined charging point
}

/** OCM status 150 planned, 200+ removed: such stations do not exist on the road yet or any more */
export const isBuilt = (s: Pick<StationRecord, "statusTypeId">) => s.statusTypeId === null || s.statusTypeId < 150;

export const haversineKm = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(a));
};

export interface Place { id: string; lat: number; lon: number; elevM?: number; }

/** Initial bearing from a to b, degrees from north */
export function bearingDeg(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, f1 = a.lat * r, f2 = b.lat * r, dl = (b.lon - a.lon) * r;
  const y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

/** Wind speed and the direction it blows from, degrees */
export interface Wind { speedMs: number; fromDeg: number; }

/** Headwind component for a given bearing, m/s (negative = tailwind) */
export const headWindComponent = (w: Wind, bearing: number) => w.speedMs * Math.cos(((w.fromDeg - bearing) * Math.PI) / 180);

/** Vector mean of several wind observations */
export function meanWind(ws: Wind[]): Wind {
  const r = Math.PI / 180;
  const x = ws.reduce((s, w) => s + w.speedMs * Math.sin(w.fromDeg * r), 0) / ws.length;
  const y = ws.reduce((s, w) => s + w.speedMs * Math.cos(w.fromDeg * r), 0) / ws.length;
  return { speedMs: Math.hypot(x, y), fromDeg: ((Math.atan2(x, y) / r) + 360) % 360 };
}

export interface CorridorOptions {
  corridorKm: number;        // max distance from the corridor axis
  circuity: number;          // road/straight distance ratio
  maxEdgeKm: number;         // max edge length
  highwayKmh: number;        // average intercity speed
  connectors: Connector[];   // vehicle connectors
  vehicleMaxDcKw: number;
  vehicleMaxAcKw?: number;   // onboard charger limit for AC points
  now?: Date;
  road?: RoadAxis;           // road geometry A–B
  status?: (s: StationRecord) => EvseStatus[];   // live status of the places, if known
}

/** Road A–B from the router (OSRM) */
export interface RoadAxis {
  points: { lat: number; lon: number }[];   // simplified road polyline
  km: number;                               // road length
  legKm?: Record<string, number>;           // exact road distance per edge "u>v"
  scale?: number;                           // correction of estimated edges from checked legs
}

export interface CorridorNode extends RouteNode { lat: number; lon: number; evses?: EvseStatus[]; station?: StationRecord; }

/** Graph of A, B and compatible stations in the corridor; edges go forward along the route */
export function buildCorridorGraph(a: Place, b: Place, stations: StationRecord[], o: CorridorOptions): { graph: Graph; nodes: CorridorNode[] } {
  const toXY = (lat: number, lon: number) => ({
    x: haversineKm(a.lat, a.lon, a.lat, lon) * Math.sign(lon - a.lon),
    y: haversineKm(a.lat, a.lon, lat, a.lon) * Math.sign(lat - a.lat),
  });
  // corridor axis: road polyline or straight line; along = position of the projection, across = offset
  // the map line has a point every ~150 m; for the corridor one point per ~1 km is enough
  const axis: { x: number; y: number }[] = [];
  for (const q of (o.road && o.road.points.length >= 2 ? o.road.points : [a, b]).map((p) => toXY(p.lat, p.lon))) {
    const last = axis[axis.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) >= 1) axis.push(q);
  }
  if (o.road && o.road.points.length >= 2) {
    const e = o.road.points[o.road.points.length - 1], q = toXY(e.lat, e.lon), last = axis[axis.length - 1];
    if (last.x !== q.x || last.y !== q.y) axis.push(q);
  }
  const cum = [0];
  for (let i = 1; i < axis.length; i++) cum.push(cum[i - 1] + Math.hypot(axis[i].x - axis[i - 1].x, axis[i].y - axis[i - 1].y));
  const total = cum[cum.length - 1];
  // polyline is simplified, scale along-distances to the road length
  const scale = o.road && total > 0 ? Math.max(o.road.km / total, 1) : 1;
  const B = toXY(b.lat, b.lon);
  const straightTotal = haversineKm(a.lat, a.lon, b.lat, b.lon);
  const project = (p: { x: number; y: number }) => {
    // straight line A–B
    if (!o.road) return { along: (p.x * B.x + p.y * B.y) / straightTotal, across: Math.abs(-p.x * B.y + p.y * B.x) / straightTotal };
    let best = { along: 0, across: Infinity };
    for (let i = 1; i < axis.length; i++) {
      const ax = axis[i - 1], dx = axis[i].x - ax.x, dy = axis[i].y - ax.y, len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(Math.max(((p.x - ax.x) * dx + (p.y - ax.y) * dy) / len2, 0), 1) : 0;
      const across = Math.hypot(p.x - (ax.x + t * dx), p.y - (ax.y + t * dy));
      if (across < best.across) best = { along: cum[i - 1] + t * Math.sqrt(len2), across };
    }
    return best;
  };
  const endAlong = o.road ? total : project(B).along;
  const nodes: (CorridorNode & { along: number; across: number })[] = [
    { id: a.id, lat: a.lat, lon: a.lon, x: 0, y: 0, elevM: a.elevM ?? 0, along: 0, across: 0 },
    { id: b.id, lat: b.lat, lon: b.lon, x: B.x, y: B.y, elevM: b.elevM ?? 0, along: endAlong, across: 0 },
  ];
  const margin = num("corridorAlongMarginKm");
  const pad = o.corridorKm + margin;
  const box = { x0: Math.min(...axis.map((q) => q.x), B.x) - pad, x1: Math.max(...axis.map((q) => q.x), B.x) + pad,
    y0: Math.min(...axis.map((q) => q.y), B.y) - pad, y1: Math.max(...axis.map((q) => q.y), B.y) + pad };
  for (const s of stations) {
    // own points: connectors are not checked
    const ac = !!s.own && !s.dc;
    if (ac ? !(o.vehicleMaxAcKw! > 0) : !s.dc || o.vehicleMaxDcKw <= 0) continue;
    if (!s.own && !s.connectors.some((c) => (o.connectors as string[]).includes(c))) continue;
    const p = toXY(s.lat, s.lon);
    if (p.x < box.x0 || p.x > box.x1 || p.y < box.y0 || p.y > box.y1) continue;   // far from the axis
    const { along, across } = project(p);
    if (along < -margin || along > (o.road ? total : straightTotal) + margin || across > o.corridorKm) continue;
    if (!s.own && !isBuilt(s)) continue;
    nodes.push({ id: s.own ? `own${s.id}` : `s${s.id}`, lat: s.lat, lon: s.lon, x: p.x, y: p.y, elevM: s.elevM ?? 0,
      chargerKW: Math.min(s.maxKw || num("defaultStationKw"), ac ? o.vehicleMaxAcKw! : o.vehicleMaxDcKw), station: s, along, across,
      ...(!s.own && o.status ? { evses: o.status(s) } : {}),
      // no queue at own points
      ...(s.own ? {} : { places: stationPlaces(s) }),
      ...(ac ? { ac } : {}) });
  }
  const edges: RouteEdge[] = [];
  for (const u of nodes) for (const v of nodes) {
    if (u === v || v.along <= u.along || v.id === a.id || u.id === b.id) continue;
    const straight = haversineKm(u.lat, u.lon, v.lat, v.lon);
    // road estimate: axis section plus access legs × κ, capped at straight × κ
    // without a road: straight distance × κ
    const km = o.road?.legKm?.[`${u.id}>${v.id}`]
      ?? (o.road && u.id === a.id && v.id === b.id ? o.road.km : undefined)
      ?? (o.road ? Math.max(Math.min((v.along - u.along) * scale + (u.across + v.across) * o.circuity, straight * o.circuity), straight) * (o.road.scale ?? 1)
        : straight * o.circuity);
    if (km > o.maxEdgeKm) continue;
    edges.push({ from: u.id, to: v.id, lengthKm: km, speedKmh: km > num("highwayEdgeMinKm") ? o.highwayKmh : num("edgeSpeedCity") });
  }
  const plain = nodes.map(({ along: _a, across: _c, ...n }) => n as CorridorNode);
  return { graph: buildGraph(plain, edges, true), nodes: plain };
}
