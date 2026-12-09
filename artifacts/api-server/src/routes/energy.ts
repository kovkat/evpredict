import { Router, type IRouter, type Response } from "express";
import { z } from "zod/v4";
import {
  VEHICLE_CATALOG,
  DRIVER_PROFILES,
  findVehicle,
  forecastTrip,
  recommendTrip,
  recommendRoute,
  type RoutePlanRequest,
  type RoutePlanResult,
  generateTrips,
  replayHistory,
  validateTrip,
  withStateOfHealth,
  planRoute,
  joinLegs,
  type RouteOption,
  UA_CITIES,
  DEFAULT_SAFETY,
  list,
  haversineKm,
  SimulatedStatusProvider,
  evsesForModel,
  placeState,
  stationPlaces,
  type DataMode,
  type StationStatusProvider,
  isBuilt,
  kyivHour,
  type StationRecord,
  type City,
  type VehicleParams,
} from "@workspace/energy";
// Open Charge Map snapshot for Ukraine (research/stations/prepare_ocm.py)
import uaStations from "../data/ua_stations.json" with { type: "json" };
import { combineTrip, tripWeather, weatherAt } from "../lib/open-meteo.js";
import { ownStationsForRequest } from "../lib/own-stations.js";
import { OcpiStatusProvider, liveConfigured } from "../lib/ocpi";
import { roadRoute, roadsEnabled, type LatLon } from "../lib/osrm.js";
import { geocode } from "../lib/geocode.js";

export const STATIONS = uaStations as StationRecord[];
export const STATIONS_SNAPSHOT = "2026-10-10"; // export date

const router: IRouter = Router();

// validation schemas
const partSchema = z.object({
  type: z.enum(["city", "suburban", "highway"]),
  km: z.number().min(0).max(2000),
  speedKmh: z.number().min(5).max(200),
  stopsPerKm: z.number().min(0).max(10),
});
const tripSchema = z.object({
  parts: z.array(partSchema).min(1).max(10),
  tempC: z.number().min(-40).max(50),
  elevGainM: z.number().min(0).max(10000),
  elevLossM: z.number().min(0).max(10000),
  headWindMs: z.number().min(-30).max(30).optional(),
});
export const vehicleRefSchema = z.object({
  vehicleId: z.string(),
  sohPct: z.number().min(40).max(100).optional(),
  usableKWh: z.number().min(5).max(200).optional(),
});
const forecastSchema = vehicleRefSchema.extend({
  trip: tripSchema,
  socStartPct: z.number().min(0).max(100),
  socArriveMinPct: z.number().min(0).max(50).optional(),
  personalFactor: z.number().min(0.5).max(2).optional(),
  historyRatios: z.array(z.number().min(0.2).max(5)).max(1000).optional(),
  hybrid: z.boolean().optional(),                        // physics x ML correction chosen on the driver's own history
  lang: z.enum(["uk", "en"]).optional(),
});
export const recordSchema = z.object({
  id: z.string(),
  date: z.string(),
  trip: tripSchema,
  socStartPct: z.number().min(0).max(100),
  socEndPct: z.number().min(0).max(100),
  actualKWh: z.number().min(0),
  source: z.enum(["manual", "csv", "simulator", "dataset", "bluetooth-obd"]),
  profile: z.string().optional(),
});

function badRequest(res: Response, error: string, details?: unknown) {
  return res.status(400).json({ error, details });
}

/** Catalogue vehicle with SoH or manual capacity */
export function resolveVehicle(ref: z.infer<typeof vehicleRefSchema>): VehicleParams | null {
  const model = findVehicle(ref.vehicleId);
  if (!model) return null;
  let p = model.params;
  if (ref.usableKWh) p = { ...p, usableKWh: ref.usableKWh };
  if (ref.sohPct) p = withStateOfHealth(p, ref.sohPct);
  return p;
}

// routes
router.get("/vehicles/catalog", (_req, res) => {
  res.json(VEHICLE_CATALOG.map(({ params, ...v }) => ({ ...v, usableKWh: params.usableKWh, massKg: params.massKg, cd: params.cd })));
});

router.get("/simulator/profiles", (_req, res) => {
  res.json(DRIVER_PROFILES);
});

router.post("/forecast", (req, res) => {
  const parsed = forecastSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Некоректний запит прогнозу", z.flattenError(parsed.error));
  const body = parsed.data;
  const tripErrors = validateTrip(body.trip);
  if (tripErrors.length) return badRequest(res, tripErrors[0], tripErrors);
  const vehicle = resolveVehicle(body);
  if (!vehicle) return res.status(404).json({ error: "Невідома модель автомобіля" });
  return res.json(forecastTrip({ ...body, vehicle }));
});

router.post("/simulator/trips", (req, res) => {
  const parsed = vehicleRefSchema.extend({
    profileId: z.string(),
    count: z.number().int().min(1).max(200),
    seed: z.number().int().min(0).max(2 ** 31),
    startDate: z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Некоректний запит до симулятора", z.flattenError(parsed.error));
  const vehicle = resolveVehicle(parsed.data);
  const profile = DRIVER_PROFILES.find((d) => d.id === parsed.data.profileId);
  if (!vehicle || !profile) return res.status(404).json({ error: "Невідома модель автомобіля або профіль водія" });
  return res.json(generateTrips(vehicle, profile, parsed.data));
});

router.post("/personalization/replay", (req, res) => {
  const parsed = vehicleRefSchema.extend({
    records: z.array(recordSchema).max(2000),
    alpha: z.number().min(0.01).max(1).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Некоректна історія поїздок", z.flattenError(parsed.error));
  const vehicle = resolveVehicle(parsed.data);
  if (!vehicle) return res.status(404).json({ error: "Невідома модель автомобіля" });
  return res.json(replayHistory(vehicle, parsed.data.records, parsed.data.alpha));
});

router.get("/route/cities", (_req, res) => {
  res.json({ cities: UA_CITIES, stations: STATIONS.length, snapshot: STATIONS_SNAPSHOT });
});

const roadFactorsSchema = z.object({ city: z.number().min(0.3).max(3), suburban: z.number().min(0.3).max(3), highway: z.number().min(0.3).max(3) });

const weatherPoint = z.object({
  time: z.string().max(40), tempC: z.number().min(-60).max(60), windMs: z.number().min(0).max(80),
  windFromDeg: z.number().min(0).max(360), source: z.enum(["forecast", "archive"]),
});

export const routeRequestSchema = vehicleRefSchema.extend({
  fromId: z.string(),
  fromPoint: z.object({ lat: z.number().min(44).max(53), lon: z.number().min(22).max(41), name: z.string().max(80).optional() }).optional(),  // current position or a point on the map
  toId: z.string(),
  via: z.array(z.object({ lat: z.number().min(44).max(53), lon: z.number().min(22).max(41), name: z.string().max(80).optional() })).max(3).optional(),  // waypoints in order
  toPoint: z.object({ lat: z.number().min(44).max(53), lon: z.number().min(22).max(41), name: z.string().max(80).optional() }).optional(),    // destination picked on the map
  socStartPct: z.number().min(5).max(100),
  reservePct: z.number().min(0).max(30),
  tempC: z.number().min(-40).max(50).optional(),       // required without forecast weather
  useWeather: z.boolean().optional(),                   // forecast temperature and wind at departure
  weather: z.object({ from: weatherPoint, to: weatherPoint }).optional(),  // fetched by the client
  departure: z.iso.datetime({ offset: true }).optional(),
  useRelief: z.boolean().optional(),                    // DEM elevations (default on)
  useRoads: z.boolean().optional(),                     // road corridor via OSRM (default on)
  queueLoad: z.enum(["none", "low", "high", "very-high"]).optional(),  // station load scenario
  outagePct: z.number().min(0).max(80).optional(),     // share of stations without power, %
  personalFactor: z.number().min(0.5).max(2).optional(),
  roadFactors: roadFactorsSchema.optional(),
  safetyFactor: z.number().min(1).max(1.5).optional(),
  hybrid: z.boolean().optional(),                       // physics x ML correction chosen on the driver's own history
  avoidStations: z.array(z.number().int()).max(50).optional(), // stations the driver found out of order on the way
  highwayKmh: z.number().min(60).max(90).optional(),     // speed on highway edges chosen by the driver
  fewerStops: z.boolean().optional(),                   // fewest charging stops first, then the shortest time
  dataMode: z.enum(["simulation", "live"]).optional(),    // where station status comes from
  lang: z.enum(["uk", "en"]).optional(),
});
export type RouteRequest = z.infer<typeof routeRequestSchema>;

/** Status source for the request; live mode never falls back to the simulator */
function statusProvider(mode: DataMode | undefined, scenario: { load: number; outage: number }): StationStatusProvider {
  return mode === "live" ? new OcpiStatusProvider() : new SimulatedStatusProvider(scenario);
}

/** A point instead of a city: elevation from the nearest known city or station */
function pointAsCity(p: { lat: number; lon: number; name?: string }, id: string, name: string, nameEn: string): City {
  const near = [...UA_CITIES, ...STATIONS].reduce((a, c) => (haversineKm(p.lat, p.lon, c.lat, c.lon) < haversineKm(p.lat, p.lon, a.lat, a.lon) ? c : a));
  return { id, name: p.name || name, nameEn, lat: p.lat, lon: p.lon, elevM: near.elevM ?? 0 };
}

type PlanOut = { status: number; payload: Record<string, unknown>; request?: RouteRequest & { tempC: number }; planRequest?: RoutePlanRequest };

/**
 * With waypoints the trip is planned leg by leg: each leg starts with the charge, time and place
 * where the previous one ended. EVPredict and the baseline are chained separately, each with its own
 * arrival charge, then the legs are joined into one plan.
 */
export async function planRouteRequest(body: unknown, own: StationRecord[] = []): Promise<PlanOut> {
  const parsed = routeRequestSchema.safeParse(body);
  if (!parsed.success || !parsed.data.via?.length) return planLeg(body, own);
  const b = parsed.data;
  // validation of the whole request; road geometry is fetched per leg below
  const first = await planLeg({ ...b, via: undefined, useRoads: false }, own);
  if (first.status !== 200) return first;
  const ends = [
    ...(b.via ?? []).map((p, i) => ({ lat: p.lat, lon: p.lon, name: p.name || `Проміжна точка ${i + 1}` })),
    (first.payload.to as City),
  ];
  // the baseline chain does not re-check road distances of our plan: fewer calls to the routing service
  const chain = async (which: "evpredict" | "baseline") => {
    const out: PlanOut[] = [];
    let from: { lat: number; lon: number; name: string } = first.payload.from as City;
    let soc = b.socStartPct, dep = b.departure ? new Date(b.departure) : new Date();
    for (const to of ends) {
      const leg = await planLeg({ ...b, via: undefined, weather: undefined, tempC: first.request!.tempC,
        fromId: "here", fromPoint: { lat: from.lat, lon: from.lon, name: from.name },
        toId: "point-to", toPoint: { lat: to.lat, lon: to.lon, name: to.name },
        socStartPct: soc, departure: dep.toISOString() }, own, which === "evpredict");
      out.push(leg);
      const o = leg.payload[which] as RouteOption | undefined;
      if (leg.status !== 200 || !o?.found) break;
      soc = o.arriveSocPct; dep = new Date(dep.getTime() + o.totalMinutes * 60e3); from = to;
      if (soc <= b.reservePct && to !== ends[ends.length - 1]) break;
    }
    return out;
  };
  const [ev, base] = await Promise.all([chain("evpredict"), chain("baseline")]);
  const bad = ev.find((l) => l.status !== 200);
  if (bad) return bad;
  const option = (legs: PlanOut[], which: "evpredict" | "baseline") => {
    const opts = legs.map((l) => l.payload[which] as RouteOption);
    // a leg that could not be reached leaves the whole plan not found
    if (opts.length < ends.length) opts.push({ ...opts[opts.length - 1], found: false });
    const j = joinLegs(opts);
    let k = 0;
    for (const st of j.stops) if (st.kind === "via") st.title = ends[k++]?.name ?? "";
    return j;
  };
  const p0 = ev[0].payload;
  const corridor = ev.flatMap((l) => l.payload.corridorStations as unknown[]);
  return {
    status: 200, request: first.request,
    payload: {
      ...p0, from: p0.from, to: first.payload.to, via: ends.slice(0, -1),
      evpredict: option(ev, "evpredict"), baseline: option(base, "baseline"),
      corridorStations: corridor, stationsInCorridor: ev.reduce((a, l) => a + (l.payload.stationsInCorridor as number), 0),
      roads: { ...(p0.roads as object), verified: ev.every((l) => (l.payload.roads as { verified: boolean }).verified) },
    },
  };
}

/** Validates the request, fetches weather, builds both plans for one leg; returns status and body */
async function planLeg(body: unknown, own: StationRecord[] = [], verify = true): Promise<{ status: number; payload: Record<string, unknown>; request?: RouteRequest & { tempC: number }; planRequest?: RoutePlanRequest }> {
  const parsed = routeRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, payload: { error: "Некоректний запит маршруту", details: z.flattenError(parsed.error) } };
  const b = parsed.data;
  if (b.fromId === b.toId && !b.fromPoint && !b.toPoint) return { status: 400, payload: { error: "Оберіть два різні міста" } };
  // a point on the map or the current position en route; its elevation is taken from the nearest known point
  const to = b.toPoint ? pointAsCity(b.toPoint, "point-to", "Точка на карті", "Map point") : UA_CITIES.find((c) => c.id === b.toId);
  const from = b.fromPoint ? pointAsCity(b.fromPoint, "here", "Поточне місце", "Current position") : UA_CITIES.find((c) => c.id === b.fromId);
  if (from && to && haversineKm(from.lat, from.lon, to.lat, to.lon) < 5) return { status: 400, payload: { error: "Пункти відправлення і призначення надто близько" } };
  const model = findVehicle(b.vehicleId);
  const vehicle = resolveVehicle(b);
  if (!from || !to || !model || !vehicle) return { status: 404, payload: { error: "Невідоме місто або модель автомобіля" } };
  if (b.socStartPct <= b.reservePct) return { status: 400, payload: { error: "Заряд на старті має бути більшим за резерв" } };

  if (!b.useWeather && b.tempC === undefined) return { status: 400, payload: { error: "Вкажіть температуру повітря або увімкніть прогноз погоди" } };
  const departure = b.departure ? new Date(b.departure) : new Date();
  const weather = !b.useWeather ? null : b.weather ? combineTrip(b.weather.from, b.weather.to, from, to) : await tripWeather(from, to, departure);
  const tempC = weather?.tempC ?? b.tempC;
  if (tempC === undefined) {
    return { status: 503, payload: { error: "Прогноз погоди зараз недоступний. Вимкніть прогноз і вкажіть температуру вручну." } };
  }
  // DEM elevations; without relief all nodes are at 0
  const relief = b.useRelief !== false;
  const flat = <T extends { elevM?: number }>(p: T) => (relief ? p : { ...p, elevM: 0 });
  // queue scenario, departure hour in Kyiv time
  const levels = list("queueLoadLevels");
  const load = { none: 0, low: levels[0], high: levels[1], "very-high": levels[2] }[b.queueLoad ?? "none"];
  const outage = (b.outagePct ?? 0) / 100;
  const queue = load > 0 || outage > 0 ? { load, outage, departureHour: kyivHour(departure) } : undefined;
  const statusAt = new Date();
  const avoid = new Set(b.avoidStations ?? []);
  const allStations = [...STATIONS.filter((s) => !avoid.has(s.id)), ...own];
  const source = statusProvider(b.dataMode, { load, outage });
  const reports = await source.status(STATIONS, statusAt);
  const planReq = {
    from: flat(from), to: flat(to), vehicle, connectors: model.connectors, maxDcKw: model.maxDcKw,
    maxAcKw: model.maxAcKw,
    socStartPct: b.socStartPct, reservePct: b.reservePct, tempC, wind: weather?.wind, personalFactor: b.personalFactor ?? 1,
    roadFactors: b.roadFactors, safetyFactor: b.safetyFactor, highwayKmh: b.highwayKmh, fewerStops: b.fewerStops, hybrid: b.hybrid, baselineFallback: true, stations: allStations.map((s) => (relief ? s : flat(s))),
    queue,
    // status of station places now, from the simulator or an operator feed; no data means UNKNOWN
    status: (s: StationRecord) => evsesForModel(reports.get(s.id), stationPlaces(s)),
    statusLeadH: Math.max(departure.getTime() - statusAt.getTime(), 0) / 3.6e6,
  };
  // road corridor; plan legs are checked against road distances, checked legs become exact,
  // the rest are corrected by the median ratio of real to estimated legs, then the plan is rebuilt
  const axis = b.useRoads !== false && roadsEnabled() ? await roadRoute([from, to]) : null;
  const road = axis ? { points: axis.points.map(([lat, lon]) => ({ lat, lon })), km: axis.km, legKm: {} as Record<string, number>, scale: 1 } : undefined;
  let result = planRoute({ ...planReq, road });
  let verified: Awaited<ReturnType<typeof roadRoute>> = null;
  for (let i = 0; verify && road && result.evpredict.found && i < 3; i++) {
    // every edge of the path is checked, including those through stations passed without charging
    const stops = result.evpredict.path ?? result.evpredict.stops;
    const r = await roadRoute(stops);
    if (!r || r.legs.length !== stops.length - 1) break;
    const ratios: number[] = [];
    let ok = true;
    r.legs.forEach((l, j) => {
      const planned = stops[j + 1].kmFromStart - stops[j].kmFromStart;
      const key = `${stops[j].nodeId}>${stops[j + 1].nodeId}`;
      if (!(key in road.legKm) && planned > 0) ratios.push(l.km / planned);
      if (Math.abs(l.km - planned) > Math.max(0.5, 0.01 * l.km)) ok = false;
      road.legKm[key] = l.km;
    });
    if (ok) { verified = r; break; }
    if (i === 2) break;
    if (ratios.length) road.scale *= ratios.sort((x, y) => x - y)[Math.floor(ratios.length / 2)];
    result = planRoute({ ...planReq, road });
  }
  const line = async (o: { found: boolean; stops: LatLon[] }) => (o.found && road ? (await roadRoute(o.stops))?.points : undefined);
  const [evLine, baseLine] = await Promise.all([verified ? verified.points : line(result.evpredict), line(result.baseline)]);
  if (evLine) result.evpredict.geometry = evLine;
  if (baseLine) result.baseline.geometry = baseLine;
  const roads = { used: !!road, verified: !!verified, roadKm: axis?.km ?? null, straightKm: haversineKm(from.lat, from.lon, to.lat, to.lon) };
  const conditions = {
    tempC, headWindMs: weather?.headWindMs ?? 0, departure: departure.toISOString(),
    weather: weather ? { from: weather.from, to: weather.to, bearingDeg: weather.bearingDeg, wind: weather.wind } : null,
    weatherRequested: !!b.useWeather, weatherAvailable: !!weather,
    relief, fromElevM: relief ? from.elevM : null, toElevM: relief ? to.elevM : null,
  };
  return {
    status: 200, request: { ...b, tempC }, planRequest: { ...planReq, road },
    payload: { from, to, dcCapable: model.maxDcKw > 0, ownStations: own.length, snapshot: STATIONS_SNAPSHOT, safetyFactor: b.safetyFactor ?? DEFAULT_SAFETY, conditions, roads, queue: queue ? { level: b.queueLoad ?? "none", load, outagePct: b.outagePct ?? 0, departureHour: queue.departureHour } : null,
      statusSource: { mode: source.mode, name: source.name, liveConfigured: liveConfigured(), stationsWithData: reports.size, stations: STATIONS.length },
      ...result },
  };
}

router.post("/route/plan", async (req, res, next) => {
  try {
    const r = await planRouteRequest(req.body, await ownStationsForRequest(req, STATIONS));
    res.status(r.status).json(r.payload);
  } catch (e) { next(e); }
});

// changes to the trip or plan, each evaluated with the personal model
router.post("/forecast/recommendations", (req, res) => {
  const parsed = forecastSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, "Некоректний запит прогнозу", z.flattenError(parsed.error));
  const body = parsed.data;
  const tripErrors = validateTrip(body.trip);
  if (tripErrors.length) return badRequest(res, tripErrors[0], tripErrors);
  const vehicle = resolveVehicle(body);
  if (!vehicle) return res.status(404).json({ error: "Невідома модель автомобіля" });
  return res.json(recommendTrip({ ...body, vehicle }));
});

router.post("/route/recommendations", async (req, res, next) => {
  try {
    const r = await planRouteRequest(req.body, await ownStationsForRequest(req, STATIONS));
    if (r.status === 200 && r.payload.via) {
      // with waypoints each leg is a separate search; changes are not evaluated for the joined plan
      const o = r.payload.evpredict as RouteOption;
      return res.json({ goal: o.found && !o.risky ? "faster" : "reach", base: { found: o.found, risky: o.risky, stops: o.stops.filter((x) => x.kind === "station").length, totalMinutes: o.totalMinutes, minSocPct: o.minSocPct }, items: [], checked: 0, checkedKinds: [] });
    }
    if (r.status !== 200 || !r.planRequest) return res.status(r.status).json(r.payload);
    const current = { evpredict: r.payload.evpredict } as RoutePlanResult;
    return res.json(recommendRoute(r.planRequest, current, r.request?.lang ?? "uk"));
  } catch (e) { return next(e); }
});

// weather at a point and hour (Open-Meteo)
router.get("/weather", async (req, res, next) => {
  try {
    const parsed = z.object({ lat: z.coerce.number().min(-90).max(90), lon: z.coerce.number().min(-180).max(180), time: z.iso.datetime({ offset: true }).optional() }).safeParse(req.query);
    if (!parsed.success) return badRequest(res, "Вкажіть координати і час", z.flattenError(parsed.error));
    const w = await weatherAt(parsed.data.lat, parsed.data.lon, parsed.data.time ? new Date(parsed.data.time) : new Date());
    if (!w) return res.status(503).json({ error: "Прогноз погоди для цього часу недоступний" });
    return res.json(w);
  } catch (e) { return next(e); }
});

// address search for points of the route
router.get("/geocode", async (req, res, next) => {
  try {
    const parsed = z.object({ q: z.string().trim().min(3).max(120) }).safeParse(req.query);
    if (!parsed.success) return badRequest(res, "Введіть адресу", z.flattenError(parsed.error));
    const places = await geocode(parsed.data.q);
    if (!places) return res.status(503).json({ error: "Пошук адрес зараз недоступний, позначте точку на карті" });
    return res.json({ places });
  } catch (e) { return next(e); }
});

// where the data comes from: the client shows it, live mode is available only with an operator feed
router.get("/data-sources", (_req, res) => {
  res.json({
    stationStatus: { simulation: true, live: { configured: liveConfigured(), protocol: "OCPI 2.2.1, Locations" } },
    vehicle: { manual: true, csv: true, bluetoothObd: false, manufacturerApi: false },
  });
});

// stations with the status of their places: simulated in simulation mode, from the operator in live mode
router.get("/stations/nearby", async (req, res, next) => {
  const parsed = z.object({
    lat: z.coerce.number().min(44).max(53),
    lon: z.coerce.number().min(22).max(41),
    radiusKm: z.coerce.number().min(1).max(200).default(25),
    minKw: z.coerce.number().min(0).max(400).default(0),
    connector: z.string().max(20).optional(),
    dcOnly: z.enum(["0", "1"]).optional(),
    mode: z.enum(["simulation", "live"]).default("simulation"),
  }).safeParse(req.query);
  if (!parsed.success) return badRequest(res, "Вкажіть координати в межах України", z.flattenError(parsed.error));
  const q = parsed.data;
  try {
    const now = new Date();
    const near = STATIONS.map((s) => ({ s, km: haversineKm(q.lat, q.lon, s.lat, s.lon) }))
      .filter(({ s, km }) => km <= q.radiusKm && s.maxKw >= q.minKw && (q.dcOnly !== "1" || s.dc)
        && (!q.connector || s.connectors.some((c) => c.toLowerCase() === q.connector!.toLowerCase())))
      .sort((a, b) => a.km - b.km)
      .slice(0, 60);
    const source = statusProvider(q.mode, { load: list("queueLoadLevels")[0], outage: 0 });
    const reports = await source.status(near.map((x) => x.s), now);
    const stations = near.map(({ s, km }) => {
      const r = reports.get(s.id);
      return { id: s.id, title: s.title, town: s.town, lat: s.lat, lon: s.lon, maxKw: s.maxKw, dc: s.dc, connectors: s.connectors,
        built: isBuilt(s), distanceKm: km,
        // the model's four states, and the operator's status of each place as is
        evses: evsesForModel(r, stationPlaces(s)), places: (r?.places ?? []).map((p) => placeState(p)),
        statusUpdated: r?.updated ?? null, source: r?.source ?? "none", simulated: r?.source === "simulation", stale: !!r?.stale };
    });
    return res.json({ snapshot: STATIONS_SNAPSHOT, total: STATIONS.length, mode: source.mode, liveConfigured: liveConfigured(), stations });
  } catch (e) { return next(e); }
});

export default router;
