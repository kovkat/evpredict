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
  UA_CITIES,
  DEFAULT_SAFETY,
  list,
  haversineKm,
  simulatedStatus,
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
import { roadRoute, roadsEnabled, type LatLon } from "../lib/osrm.js";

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
  fromPoint: z.object({ lat: z.number().min(44).max(53), lon: z.number().min(22).max(41) }).optional(),  // current position, replanning en route
  toId: z.string(),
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
  highwayKmh: z.number().min(60).max(90).optional(),     // speed on highway edges chosen by the driver
  lang: z.enum(["uk", "en"]).optional(),
});
export type RouteRequest = z.infer<typeof routeRequestSchema>;

function hereAsCity(p: { lat: number; lon: number }): City {
  const near = [...UA_CITIES, ...STATIONS].reduce((a, c) => (haversineKm(p.lat, p.lon, c.lat, c.lon) < haversineKm(p.lat, p.lon, a.lat, a.lon) ? c : a));
  return { id: "here", name: "Поточне місце", nameEn: "Current position", lat: p.lat, lon: p.lon, elevM: near.elevM ?? 0 };
}

/** Validates the request, fetches weather, builds both plans; returns status and body */
export async function planRouteRequest(body: unknown, own: StationRecord[] = []): Promise<{ status: number; payload: Record<string, unknown>; request?: RouteRequest & { tempC: number }; planRequest?: RoutePlanRequest }> {
  const parsed = routeRequestSchema.safeParse(body);
  if (!parsed.success) return { status: 400, payload: { error: "Некоректний запит маршруту", details: z.flattenError(parsed.error) } };
  const b = parsed.data;
  if (b.fromId === b.toId && !b.fromPoint) return { status: 400, payload: { error: "Оберіть два різні міста" } };
  const to = UA_CITIES.find((c) => c.id === b.toId);
  // en route the trip starts where the car is; its elevation is taken from the nearest known point
  const from = b.fromPoint ? hereAsCity(b.fromPoint) : UA_CITIES.find((c) => c.id === b.fromId);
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
  const planReq = {
    from: flat(from), to: flat(to), vehicle, ratedVehicle: model.params, connectors: model.connectors, maxDcKw: model.maxDcKw,
    maxAcKw: model.maxAcKw,
    socStartPct: b.socStartPct, reservePct: b.reservePct, tempC, wind: weather?.wind, personalFactor: b.personalFactor ?? 1,
    roadFactors: b.roadFactors, safetyFactor: b.safetyFactor, highwayKmh: b.highwayKmh, stations: [...STATIONS, ...own].map((s) => (relief ? s : flat(s))),
    queue,
    // live status of station places now (simulated until operator feeds are connected)
    status: (s: StationRecord) => simulatedStatus(s, statusAt, { load, outage }).evses,
    statusLeadH: Math.max(departure.getTime() - statusAt.getTime(), 0) / 3.6e6,
  };
  // road corridor; plan legs are checked against road distances, checked legs become exact,
  // the rest are corrected by the median ratio of real to estimated legs, then the plan is rebuilt
  const axis = b.useRoads !== false && roadsEnabled() ? await roadRoute([from, to]) : null;
  const road = axis ? { points: axis.points.map(([lat, lon]) => ({ lat, lon })), km: axis.km, legKm: {} as Record<string, number>, scale: 1 } : undefined;
  let result = planRoute({ ...planReq, road });
  let verified: Awaited<ReturnType<typeof roadRoute>> = null;
  for (let i = 0; road && result.evpredict.found && i < 4; i++) {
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
    if (i === 3) break;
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
    payload: { from, to, dcCapable: model.maxDcKw > 0, ownStations: own.length, snapshot: STATIONS_SNAPSHOT, safetyFactor: b.safetyFactor ?? DEFAULT_SAFETY, conditions, roads, queue: queue ? { level: b.queueLoad ?? "none", load, outagePct: b.outagePct ?? 0, departureHour: queue.departureHour } : null, ...result },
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

// stations with live status of their places (simulated until operator feeds are connected)
router.get("/stations/nearby", (req, res) => {
  const parsed = z.object({
    lat: z.coerce.number().min(44).max(53),
    lon: z.coerce.number().min(22).max(41),
    radiusKm: z.coerce.number().min(1).max(200).default(25),
    minKw: z.coerce.number().min(0).max(400).default(0),
    connector: z.string().max(20).optional(),
    dcOnly: z.enum(["0", "1"]).optional(),
  }).safeParse(req.query);
  if (!parsed.success) return badRequest(res, "Вкажіть координати в межах України", z.flattenError(parsed.error));
  const q = parsed.data;
  const now = new Date(), load = list("queueLoadLevels")[0];
  const found = STATIONS.map((s) => ({ s, km: haversineKm(q.lat, q.lon, s.lat, s.lon) }))
    .filter(({ s, km }) => km <= q.radiusKm && s.maxKw >= q.minKw && (q.dcOnly !== "1" || s.dc)
      && (!q.connector || s.connectors.some((c) => c.toLowerCase() === q.connector!.toLowerCase())))
    .sort((a, b) => a.km - b.km)
    .slice(0, 60)
    .map(({ s, km }) => {
      const st = simulatedStatus(s, now, { load, outage: 0 });
      return { id: s.id, title: s.title, town: s.town, lat: s.lat, lon: s.lon, maxKw: s.maxKw, dc: s.dc, connectors: s.connectors,
        built: isBuilt(s), distanceKm: km, evses: st.evses, statusUpdated: st.updated, simulated: st.simulated };
    });
  return res.json({ snapshot: STATIONS_SNAPSHOT, total: STATIONS.length, stations: found });
});

export default router;
