// HTTP tests (run after build: pnpm --filter @workspace/api-server test)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { startFakeOpenMeteo, fakeTemp } from "./fake-open-meteo.mjs";
import { startFakeOsrm, fakeLegKm } from "./fake-osrm.mjs";
import { startFakeOcpi, ocpiLocation, FRESH } from "./fake-ocpi.mjs";
import { startFakeNominatim } from "./fake-nominatim.mjs";

let server, base, meteo, osrm, nominatim, api;
before(async () => {
  process.env.PGLITE_DIR = "memory";
  delete process.env.DATABASE_URL;
  meteo = await startFakeOpenMeteo();
  process.env.OPEN_METEO_URL = meteo.url;
  process.env.OPEN_METEO_ARCHIVE_URL = meteo.url;
  osrm = await startFakeOsrm();
  process.env.OSRM_URL = osrm.url;
  nominatim = await startFakeNominatim();
  process.env.NOMINATIM_URL = nominatim.url;
  // built server by default; API_ENTRY=../src/index.ts for coverage
  api = await import(process.env.API_ENTRY ?? "../dist/index.mjs");
  const app = api.default;
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server?.close(); meteo?.close(); osrm?.close(); nominatim?.close(); });

const post = (path, body) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const trip = { parts: [{ type: "city", km: 8, speedKmh: 35, stopsPerKm: 1.5 }, { type: "highway", km: 70, speedKmh: 110, stopsPerKm: 0 }], tempC: -5, elevGainM: 350, elevLossM: 260 };

test("healthz", async () => {
  const r = await fetch(base + "/healthz");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { status: "ok" });
});

test("vehicle catalogue", async () => {
  const list = await (await fetch(base + "/vehicles/catalog")).json();
  assert.ok(list.length >= 8 && list.every((v) => v.id && v.usableKWh > 0));
});

test("forecast with explanation", async () => {
  const r = await post("/forecast", { vehicleId: "fiat-500e-2013", trip, socStartPct: 90, personalFactor: 1.1, lang: "uk" });
  assert.equal(r.status, 200);
  const f = await r.json();
  const sum = f.contributions.reduce((s, c) => s + c.kWh, 0);
  assert.ok(Math.abs(f.baseKWh + sum - f.energyKWh) < 1e-6);
  assert.ok(f.whatIf.length >= 2);
});

test("forecast: SoH reduces capacity and raises SoC use", async () => {
  const a = await (await post("/forecast", { vehicleId: "nissan-leaf-40", trip, socStartPct: 90 })).json();
  const b = await (await post("/forecast", { vehicleId: "nissan-leaf-40", sohPct: 75, trip, socStartPct: 90 })).json();
  assert.ok(Math.abs(a.energyKWh - b.energyKWh) < 1e-9 && b.socUsedPct > a.socUsedPct);
});

test("forecast: bad input 400, unknown vehicle 404", async () => {
  assert.equal((await post("/forecast", { vehicleId: "fiat-500e-2013", trip: { ...trip, tempC: 90 }, socStartPct: 90 })).status, 400);
  assert.equal((await post("/forecast", { vehicleId: "fiat-500e-2013", trip: { ...trip, parts: [] }, socStartPct: 90 })).status, 400);
  assert.equal((await post("/forecast", { vehicleId: "nope", trip, socStartPct: 90 })).status, 404);
});

test("simulator and personalization", async () => {
  const trips = await (await post("/simulator/trips", { vehicleId: "fiat-500e-2013", profileId: "dynamic", count: 30, seed: 3 })).json();
  assert.equal(trips.length, 30);
  assert.ok(trips.every((t) => t.source === "simulator"));
  const r = await (await post("/personalization/replay", { vehicleId: "fiat-500e-2013", records: trips })).json();
  assert.equal(r.trips, 30);
  assert.ok(r.personalFactor > 1);
});

test("nearby stations with simulated live status", async () => {
  const r = await (await fetch(base + "/stations/nearby?lat=50.45&lon=30.52&radiusKm=10&dcOnly=1")).json();
  assert.ok(r.stations.length > 5 && r.stations.every((s) => s.dc && s.distanceKm <= 10 && s.simulated && s.evses.length >= 1
    && s.evses.every((e) => ["AVAILABLE", "CHARGING", "OUTOFORDER", "UNKNOWN"].includes(e))));
  assert.ok(r.stations.every((s, i, a) => i === 0 || a[i - 1].distanceKm <= s.distanceKm));
  assert.equal((await fetch(base + "/stations/nearby?lat=10&lon=30")).status, 400);
});

test("cities and station snapshot", async () => {
  const r = await (await fetch(base + "/route/cities")).json();
  assert.ok(r.cities.length >= 20 && r.stations > 500);
});

test("Kyiv to Odesa: EVPredict arrives with reserve, compared with the baseline", async () => {
  const res = await post("/route/plan", { vehicleId: "kia-niro-ev-64", sohPct: 90, fromId: "kyiv", toId: "odesa", socStartPct: 90, reservePct: 10, tempC: 20, personalFactor: 1.1 });
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.ok(r.evpredict.found && !r.evpredict.risky);
  assert.ok(r.evpredict.minSocPct >= 10 - 1e-6);
  assert.equal(r.evpredict.stops[0].kind, "origin");
  assert.equal(r.evpredict.stops.at(-1).kind, "destination");
  assert.ok(r.evpredict.stops.slice(1, -1).every((s) => s.chargeMinutes > 0 && s.workProbPct >= 50));
  assert.ok(r.baseline.found);
});

test("recommendations: trip changes and route changes, each with its effect", async () => {
  const trip = { parts: [{ type: "city", km: 10, speedKmh: 34, stopsPerKm: 2 }, { type: "highway", km: 95, speedKmh: 110, stopsPerKm: 0.1 }], tempC: -5, elevGainM: 150, elevLossM: 100 };
  const f = await (await post("/forecast/recommendations", { vehicleId: "nissan-leaf-40", sohPct: 88, trip, socStartPct: 90, personalFactor: 1.12, lang: "uk" })).json();
  assert.ok(f.items.length > 0 && f.items.every((x) => x.deltaKWh < 0));
  assert.deepEqual(f.speedTable.map((s) => s.speedKmh), [100, 90]);
  assert.ok(f.notEstimated.some((x) => x.id === "driving-style"));
  assert.equal((await post("/forecast/recommendations", { vehicleId: "nissan-leaf-40", trip: { ...trip, tempC: 90 }, socStartPct: 90 })).status, 400);
  // low start charge in winter: a safe plan exists; driving slower or charging before departure saves a stop
  const r = await (await post("/route/recommendations", { vehicleId: "nissan-leaf-40", sohPct: 85, fromId: "kyiv", toId: "zhytomyr", socStartPct: 35, reservePct: 10, tempC: -8, useRoads: false, lang: "uk" })).json();
  assert.equal(r.goal, "faster");
  assert.ok(r.items.length > 0 && r.items.every((x) => x.deltaMinutes <= -5 && !x.risky && x.stops < r.base.stops), JSON.stringify(r));
  assert.ok(r.items.some((x) => x.id === "start-soc"));
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].totalMinutes <= r.items[i].totalMinutes);
  assert.equal((await post("/route/recommendations", { vehicleId: "nissan-leaf-40", fromId: "kyiv", toId: "kyiv", socStartPct: 35, reservePct: 10, tempC: 0 })).status, 400);
});

test("route from the current position: en route replanning", async () => {
  const r = await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", fromPoint: { lat: 50.40, lon: 29.70 }, toId: "lviv", socStartPct: 50, reservePct: 10, tempC: 5, useRoads: false });
  assert.equal(r.status, 200);
  const p = await r.json();
  assert.equal(p.from.id, "here");
  assert.ok(p.evpredict.found && p.evpredict.stops[0].lat === 50.40);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", fromPoint: { lat: 10, lon: 29.7 }, toId: "lviv", socStartPct: 50, reservePct: 10, tempC: 5 })).status, 400);
});

test("route to and from points on the map", async () => {
  // Bila Tserkva area to a village near Uman: neither is in the city list
  const r = await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "here", fromPoint: { lat: 49.80, lon: 30.11, name: "Дім" }, toId: "point-to", toPoint: { lat: 48.75, lon: 30.22 }, socStartPct: 80, reservePct: 10, tempC: 10, useRoads: false });
  assert.equal(r.status, 200);
  const p = await r.json();
  assert.equal(p.from.name, "Дім");
  assert.equal(p.to.id, "point-to");
  assert.equal(p.to.lat, 48.75);
  assert.ok(p.evpredict.found);
  const last = p.evpredict.stops.at(-1);
  assert.ok(last.lat === 48.75 && last.lon === 30.22);
  // a city to a point, and two points almost in the same place
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "point-to", toPoint: { lat: 50.45, lon: 30.60 }, socStartPct: 80, reservePct: 10, tempC: 10, useRoads: false })).status, 200);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "point-to", toPoint: { lat: 50.45, lon: 30.52 }, socStartPct: 80, reservePct: 10, tempC: 10 })).status, 400);
});

test("baseline keeps the reserve by its own consumption, not by the driver's", async () => {
  const p = await (await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 90, reservePct: 10, tempC: 0, personalFactor: 1.33, useRoads: false })).json();
  assert.ok(p.baseline.found);
  assert.ok(p.baseline.ownMinSocPct >= 10 - 1e-6);
  assert.ok(p.baseline.minSocPct < p.baseline.ownMinSocPct);
});

test("route with waypoints: legs are chained and joined", async () => {
  const body = { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 90, reservePct: 10, tempC: 10, useRoads: false };
  const direct = await (await post("/route/plan", body)).json();
  const r = await post("/route/plan", { ...body, via: [{ lat: 49.23, lon: 28.47, name: "Вінниця" }] });
  assert.equal(r.status, 200);
  const p = await r.json();
  assert.equal(p.via.length, 1);
  assert.ok(p.evpredict.found);
  const kinds = p.evpredict.stops.map((s) => s.kind);
  assert.equal(kinds[0], "origin"); assert.equal(kinds.at(-1), "destination");
  const v = p.evpredict.stops.find((s) => s.kind === "via");
  assert.ok(v && v.lat === 49.23 && v.title === "Вінниця");
  // the detour through Vinnytsia is longer than the direct trip, kilometres grow along the plan
  assert.ok(p.evpredict.km > direct.evpredict.km);
  const km = p.evpredict.stops.map((s) => s.kmFromStart);
  assert.deepEqual(km, [...km].sort((a, b) => a - b));
  assert.ok(p.baseline.stops.some((s) => s.kind === "via") || !p.baseline.found);
  const rec = await (await post("/route/recommendations", { ...body, via: [{ lat: 49.23, lon: 28.47 }] })).json();
  assert.deepEqual(rec.items, []);
  assert.equal((await post("/route/plan", { ...body, via: [1, 2, 3, 4].map(() => ({ lat: 49.2, lon: 28.4 })) })).status, 400);
});

test("address search: results in Ukraine, cache, errors", async () => {
  const r = await fetch(base + "/geocode?q=" + encodeURIComponent("Хрещатик 22"));
  assert.equal(r.status, 200);
  const { places } = await r.json();
  assert.equal(places.length, 1);
  assert.equal(places[0].lat, 50.4477);
  const n = nominatim.calls.search;
  await fetch(base + "/geocode?q=" + encodeURIComponent("хрещатик 22"));
  assert.equal(nominatim.calls.search, n);                         // the same query is answered from the cache
  assert.equal((await fetch(base + "/geocode?q=ab")).status, 400);
  assert.equal((await fetch(base + "/geocode?q=fail%20street")).status, 503);
});

test("station status sources: simulation, live without a feed, live over OCPI", async () => {
  const at = "/stations/nearby?lat=50.4501&lon=30.5234&radiusKm=2&dcOnly=1";
  // simulation: every station has a simulated status
  const sim = await (await fetch(base + at)).json();
  assert.equal(sim.mode, "simulation");
  assert.ok(sim.stations.length >= 3 && sim.stations.every((s) => s.simulated && s.source === "simulation"));
  // live mode without a configured feed: no data, never the simulator
  delete process.env.OCPI_LOCATIONS_URL; delete process.env.OCPI_TOKEN;
  const none = await (await fetch(base + at + "&mode=live")).json();
  assert.equal(none.liveConfigured, false);
  assert.ok(none.stations.every((s) => !s.simulated && s.source === "none" && s.evses.every((e) => e === "UNKNOWN") && s.statusUpdated === null));
  const ds = await (await fetch(base + "/data-sources")).json();
  assert.equal(ds.stationStatus.live.configured, false);
  // live mode over OCPI: statuses as operators send them, vendor names normalized
  const ocpi = await startFakeOcpi([
    ocpiLocation("L1", 50.4517939405051, 30.521141025814586, ["BUSY"]),
    ocpiLocation("L2", 50.4450619950971, 30.5202391237049, ["AVAILABLE", "OUTOFORDER", "RESERVED"]),
    ocpiLocation("L3", 50.45123125002462, 30.53176639297169, ["AVAILABLE"], "2026-01-01T00:00:00Z"),  // too old: shown as unknown, marked stale
    ocpiLocation("far", 48.0, 24.0, ["AVAILABLE"]),
  ]);
  try {
    process.env.OCPI_LOCATIONS_URL = ocpi.url; process.env.OCPI_TOKEN = "test-token";
    const live = await (await fetch(base + at + "&mode=live")).json();
    const by = Object.fromEntries(live.stations.map((s) => [s.id, s]));
    assert.equal(live.liveConfigured, true);
    assert.deepEqual(by[296621].evses, ["CHARGING"]);
    assert.deepEqual(by[296621].places.map((p) => p.availability), ["busy"]);
    assert.deepEqual(by[118589].evses, ["AVAILABLE", "OUTOFORDER", "CHARGING"]);
    assert.deepEqual(by[118589].places.map((p) => p.condition), ["working", "faulty", "working"]);
    assert.deepEqual(by[279577].places.map((p) => p.ocpi), ["UNKNOWN"]);
    assert.ok(by[118589].source === "operator" && by[118589].statusUpdated === FRESH && !by[118589].simulated && !by[118589].stale);
    assert.equal(by[279577].stale, true);
    // the plan in live mode reports where its status came from
    const plan = await (await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "zhytomyr", socStartPct: 40, reservePct: 10, tempC: 5, useRoads: false, dataMode: "live" })).json();
    assert.equal(plan.statusSource.mode, "live");
    assert.equal(plan.statusSource.stationsWithData, 3);
  } finally {
    delete process.env.OCPI_LOCATIONS_URL; delete process.env.OCPI_TOKEN; ocpi.close();
  }
});

test("route validation errors", async () => {
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "kyiv", socStartPct: 90, reservePct: 10, tempC: 20 })).status, 400);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "paris", socStartPct: 90, reservePct: 10, tempC: 20 })).status, 404);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 8, reservePct: 10, tempC: 20 })).status, 400);
});

// accounts and stored data (in-memory PostgreSQL)
const jar = () => {
  let cookie = "";
  const req = async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0].endsWith("=") ? "" : set.split(";")[0];
    return r;
  };
  return req;
};

test("register, login, logout", async () => {
  const a = jar();
  assert.equal((await a("GET", "/auth/me")).status, 401);
  assert.equal((await a("POST", "/auth/register", { email: "x", password: "short" })).status, 400);
  const reg = await a("POST", "/auth/register", { email: "Test@Example.com", password: "correct horse", name: "Тест" });
  assert.equal(reg.status, 201);
  assert.equal((await reg.json()).user.email, "test@example.com");
  assert.equal((await a("POST", "/auth/register", { email: "test@example.com", password: "another one" })).status, 409);
  assert.equal((await (await a("GET", "/auth/me")).json()).user.name, "Тест");
  await a("POST", "/auth/logout");
  assert.equal((await a("GET", "/auth/me")).status, 401);
  assert.equal((await a("POST", "/auth/login", { email: "test@example.com", password: "wrong password" })).status, 401);
  assert.equal((await a("POST", "/auth/login", { email: "TEST@example.com", password: "correct horse" })).status, 200);
  assert.equal((await a("GET", "/auth/me")).status, 200);
});

test("user data: vehicle, history, model, plan, deletion", async () => {
  const a = jar(), b = jar();
  await a("POST", "/auth/register", { email: "driver@example.com", password: "12345678" });
  await b("POST", "/auth/register", { email: "other@example.com", password: "12345678" });
  assert.equal((await fetch(base + "/me/state")).status, 401);
  assert.equal((await a("PUT", "/me/vehicle", { vehicleId: "nope", sohPct: 90 })).status, 400);
  const v = await (await a("PUT", "/me/vehicle", { vehicleId: "nissan-leaf-40", sohPct: 88 })).json();
  assert.equal(v.vehicle.label, "Nissan Leaf 40 kWh");
  const recs = await (await post("/simulator/trips", { vehicleId: "nissan-leaf-40", sohPct: 88, profileId: "dynamic", count: 25, seed: 5 })).json();
  const put = await (await a("PUT", "/me/trips/nissan-leaf-40", { records: recs })).json();
  assert.equal(put.saved, 25);
  assert.ok(put.personalModel.k > 1 && put.personalModel.sigma >= 1);
  const st = await (await a("GET", "/me/state")).json();
  assert.equal(st.vehicle.vehicleId, "nissan-leaf-40");
  assert.equal(st.trips["nissan-leaf-40"].length, 25);
  assert.deepEqual(st.trips["nissan-leaf-40"].map((r) => r.id).sort(), recs.map((r) => r.id).sort());
  assert.equal(st.trips["nissan-leaf-40"].find((r) => r.id === recs[0].id).actualKWh, recs[0].actualKWh);
  // users do not see each other's data
  const other = await (await b("GET", "/me/state")).json();
  assert.equal(other.vehicle, null);
  assert.deepEqual(other.trips, {});
  // route plan is stored
  const saved = await a("POST", "/me/routes", { vehicleId: "nissan-leaf-40", sohPct: 88, fromId: "kyiv", toId: "zhytomyr", socStartPct: 90, reservePct: 10, tempC: 5 });
  assert.equal(saved.status, 201);
  const routes = await (await a("GET", "/me/routes")).json();
  assert.equal(routes.length, 1);
  assert.equal(routes[0].toCity, "zhytomyr");
  const exp = await (await a("GET", "/me/export")).json();
  assert.equal(exp.vehicles[0].trips.length, 25);
  // clear history and delete account
  await a("PUT", "/me/trips/nissan-leaf-40", { records: [] });
  assert.equal((await (await a("GET", "/me/state")).json()).trips["nissan-leaf-40"].length, 0);
  assert.equal((await a("DELETE", "/me")).status, 200);
  assert.equal((await a("POST", "/auth/login", { email: "driver@example.com", password: "12345678" })).status, 401);
});

test("own charging points: add, owner-only use, delete", async () => {
  const a = jar(), b = jar();
  await a("POST", "/auth/register", { email: "own@example.com", password: "12345678" });
  await b("POST", "/auth/register", { email: "own2@example.com", password: "12345678" });
  assert.equal((await fetch(base + "/me/stations")).status, 401);
  assert.equal((await a("POST", "/me/stations", { title: "Дача", lat: 60, lon: 30, maxKw: 7, dc: false })).status, 400);
  assert.equal((await a("POST", "/me/stations", { title: "", lat: 50.35, lon: 29.6, maxKw: 7, dc: false })).status, 400);
  const created = await a("POST", "/me/stations", { title: "Дача", lat: 50.35, lon: 29.6, maxKw: 7.4, dc: false });
  assert.equal(created.status, 201);
  const own = await created.json();
  assert.deepEqual((await (await a("GET", "/me/stations")).json()).map((s) => s.title), ["Дача"]);
  assert.deepEqual(await (await b("GET", "/me/stations")).json(), []);
  // Fiat 500e without DC: Kyiv to Zhytomyr (~164 km) only via an own point
  const req = { vehicleId: "fiat-500e-2013", sohPct: 100, fromId: "kyiv", toId: "zhytomyr", socStartPct: 100, reservePct: 10, tempC: 15 };
  const anon = await (await post("/route/plan", req)).json();
  assert.equal(anon.evpredict.found, false);
  assert.equal(anon.ownStations, 0);
  const mine = await (await a("POST", "/route/plan", req)).json();
  assert.equal(mine.ownStations, 1);
  const stop = mine.evpredict.stops.find((s) => s.kind === "station");
  assert.ok(mine.evpredict.found && stop.own && stop.ac && stop.title === "Дача" && stop.maxKw === 6.6, JSON.stringify(stop));
  assert.equal((await (await b("POST", "/route/plan", req)).json()).evpredict.found, false);
  assert.equal((await a("POST", "/me/routes", req)).status, 201);
  assert.equal((await a("GET", "/me/export").then((r) => r.json())).ownStations[0].title, "Дача");
  // cannot delete another user's point
  assert.equal((await b("DELETE", `/me/stations/${own.id}`)).status, 404);
  assert.equal((await a("DELETE", `/me/stations/${own.id}`)).status, 200);
  assert.deepEqual(await (await a("GET", "/me/stations")).json(), []);
  assert.equal((await a("DELETE", "/me")).status, 200);
});

// weather (fake Open-Meteo) and relief
const day = 86400000;
const weather = (lat, lon, t) => fetch(`${base}/weather?lat=${lat}&lon=${lon}${t ? `&time=${new Date(t).toISOString()}` : ""}`);

test("weather: forecast, archive, 503 beyond horizon", async () => {
  api.resetOpenMeteo();
  const now = await (await weather(50.45, 30.52)).json();
  assert.ok(Math.abs(now.tempC - fakeTemp(50.45)) < 1e-9 && now.windMs === 5 && now.windFromDeg === 270 && now.source === "forecast");
  assert.equal((await (await weather(50.45, 30.52, Date.now() - 10 * day)).json()).source, "archive");
  assert.equal((await weather(50.45, 30.52, Date.now() + 30 * day)).status, 503);
});

test("weather: archive fallback and cache", async () => {
  api.resetOpenMeteo();
  const before = { ...meteo.calls };
  const w = await (await weather(65, 30)).json();
  assert.equal(w.source, "archive");
  assert.equal(meteo.calls.forecast - before.forecast, 1);
  assert.equal(meteo.calls.archive - before.archive, 1);
  await weather(65, 30);
  assert.equal(meteo.calls.forecast - before.forecast, 1);           // cache
});

test("weather: paused after failure, rest of API works", async () => {
  api.resetOpenMeteo();
  assert.equal((await weather(85, 30)).status, 503);
  const calls = meteo.calls.forecast + meteo.calls.archive;
  assert.equal((await weather(50.1, 30.1)).status, 503);              // paused after failure
  assert.equal(meteo.calls.forecast + meteo.calls.archive, calls);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "odesa", socStartPct: 90, reservePct: 10, tempC: 5, useWeather: true })).status, 200);
  api.resetOpenMeteo();
  assert.equal((await weather(50.1, 30.1)).status, 200);
});

const kyivLviv = { vehicleId: "kia-niro-ev-64", sohPct: 90, fromId: "kyiv", toId: "lviv", socStartPct: 90, reservePct: 10 };

test("route with weather and relief: westbound headwind, Lviv higher than Kyiv", async () => {
  api.resetOpenMeteo();
  const r = await (await post("/route/plan", { ...kyivLviv, useWeather: true })).json();
  const c = r.conditions;
  assert.ok(c.weatherAvailable && c.relief);
  assert.ok(Math.abs(c.tempC - (fakeTemp(50.4501) + fakeTemp(49.8397)) / 2) < 1e-6);
  assert.ok(c.headWindMs > 4.5 && c.headWindMs <= 5);
  assert.equal(c.fromElevM, 155);                                     // Copernicus DEM: Kyiv
  assert.equal(c.toElevM, 280);                                       // Lviv
  assert.ok(r.evpredict.found && Math.abs(r.evpredict.climbM - r.evpredict.descentM - (c.toElevM - c.fromElevM)) < 1e-6);
  // reverse direction: tailwind and descent
  const back = await (await post("/route/plan", { ...kyivLviv, fromId: "lviv", toId: "kyiv", useWeather: true })).json();
  assert.ok(back.conditions.headWindMs < -4.5 && back.evpredict.energyKWh < r.evpredict.energyKWh);
});

test("route: no forecast and no temperature 400; beyond horizon manual temperature or 503", async () => {
  api.resetOpenMeteo();
  assert.equal((await post("/route/plan", { ...kyivLviv })).status, 400);
  const far = new Date(Date.now() + 40 * day).toISOString();
  const manual = await (await post("/route/plan", { ...kyivLviv, useWeather: true, departure: far, tempC: 3 })).json();
  assert.ok(!manual.conditions.weatherAvailable && manual.conditions.tempC === 3 && manual.evpredict.found);
  assert.equal((await post("/route/plan", { ...kyivLviv, useWeather: true, departure: far })).status, 503);
  const flat = await (await post("/route/plan", { ...kyivLviv, tempC: 3, useRelief: false })).json();
  assert.ok(!flat.conditions.relief && flat.evpredict.climbM === 0 && flat.conditions.fromElevM === null);
});

// service responses and input errors
test("API errors: unknown path, bad JSON, simulator, personalization, weather, stations", async () => {
  const nf = await fetch(base + "/nope");
  assert.equal(nf.status, 404);
  assert.ok((await nf.json()).error);
  const badJson = await fetch(base + "/forecast", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad" });
  assert.equal(badJson.status, 400);
  assert.equal((await post("/simulator/trips", {})).status, 400);
  assert.equal((await post("/simulator/trips", { vehicleId: "kia-niro-ev-64", profileId: "nope", count: 2, seed: 1 })).status, 404);
  assert.equal((await post("/personalization/replay", { vehicleId: "kia-niro-ev-64", records: "bad" })).status, 400);
  assert.equal((await post("/personalization/replay", { vehicleId: "nope", records: [] })).status, 404);
  assert.equal((await fetch(base + "/weather?lat=abc&lon=30")).status, 400);
  const st = await (await fetch(base + "/stations/nearby?lat=50.45&lon=30.52&radiusKm=30&connector=CHAdeMO&minKw=50")).json();
  assert.ok(st.stations.length > 0 && st.stations.every((s) => s.connectors.includes("CHAdeMO") && s.maxKw >= 50));
});

test("accounts: input errors, login rate limit, history checks, personal models", async () => {
  const a = jar();
  assert.equal((await a("POST", "/auth/login", { email: "x" })).status, 400);
  await a("POST", "/auth/register", { email: "limit@example.com", password: "12345678" });
  await a("POST", "/auth/logout");
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await a("POST", "/auth/login", { email: "limit@example.com", password: "wrong-password" })).status);
  assert.equal(codes.at(-1), 429);
  const b = jar();
  await b("POST", "/auth/register", { email: "models@example.com", password: "12345678" });
  assert.equal((await b("PUT", "/me/trips/nope", { records: [] })).status, 404);
  assert.equal((await b("PUT", "/me/trips/kia-niro-ev-64", { records: [{ id: 1 }] })).status, 400);
  const recs = await (await post("/simulator/trips", { vehicleId: "kia-niro-ev-64", profileId: "eco", count: 12, seed: 9 })).json();
  assert.equal((await b("PUT", "/me/trips/kia-niro-ev-64", { records: [...recs, recs[0]] })).status, 400);   // duplicate id
  assert.equal((await b("PUT", "/me/trips/kia-niro-ev-64", { records: recs })).status, 200);
  const models = await (await b("GET", "/me/personal-models")).json();
  assert.equal(models.length, 1);
  assert.ok(models[0].vehicleId === "kia-niro-ev-64" && models[0].k < 1 && models[0].trips === 12);   // economical driver
});

test("road routing: OSRM corridor and distances, checked legs, map line; straight line without roads", async () => {
  const req = { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 80, reservePct: 10, tempC: 15 };
  const road = await (await post("/route/plan", req)).json();
  const flat = await (await post("/route/plan", { ...req, useRoads: false })).json();
  assert.ok(road.roads.used && road.road && road.evpredict.found);
  assert.ok(road.roads.verified, "leg distances checked");
  assert.ok(road.evpredict.geometry.length > road.evpredict.stops.length, "road line for the map");
  // leg distances follow the fake road, not straight × κ, on every edge of the path
  const st = road.evpredict.path;
  for (let i = 1; i < st.length; i++) {
    const exp = fakeLegKm([st[i - 1].lat, st[i - 1].lon], [st[i].lat, st[i].lon]);
    assert.ok(Math.abs(st[i].kmFromStart - st[i - 1].kmFromStart - exp) < 0.6, `leg ${i}: ${st[i].kmFromStart - st[i - 1].kmFromStart} vs ${exp}`);
  }
  assert.ok(road.roads.roadKm > road.roads.straightKm * 1.05 && road.evpredict.km >= road.roads.roadKm * 0.98);
  assert.ok(!flat.roads.used && !flat.road && flat.evpredict.geometry === undefined);
  assert.ok(Math.abs(flat.evpredict.km - flat.roads.straightKm * 1.25) / flat.evpredict.km < 0.08);
});

test("queues and outages: waits at noon stops, outages lengthen queues", async () => {
  const req = { vehicleId: "nissan-leaf-40", fromId: "kyiv", toId: "lviv", socStartPct: 90, reservePct: 10, tempC: 10, useRoads: false,
    departure: "2026-06-10T08:30:00Z" };   // 11:30 Kyiv time
  const none = await (await post("/route/plan", req)).json();
  const busy = await (await post("/route/plan", { ...req, queueLoad: "very-high" })).json();
  const dark = await (await post("/route/plan", { ...req, queueLoad: "very-high", outagePct: 50 })).json();
  assert.equal(none.queue, null);
  assert.ok(Math.abs(busy.queue.departureHour - 11.5) < 1e-9 && busy.queue.load > 0.2);
  const waits = (r) => r.evpredict.stops.filter((s) => s.kind === "station").map((s) => s.waitMinutes);
  assert.ok(waits(busy).length > 0 && waits(busy).every((w) => w > 0));
  assert.ok(busy.evpredict.waitMinutes > 0 && busy.evpredict.totalMinutes >= none.evpredict.totalMinutes);
  assert.ok(dark.evpredict.waitMinutes > busy.evpredict.waitMinutes, `${dark.evpredict.waitMinutes} > ${busy.evpredict.waitMinutes}`);
  assert.equal((await post("/route/plan", { ...req, outagePct: 95 })).status, 400);
});

test("route: weather sent by the client is used instead of the server fetch", async () => {
  const w = (tempC) => ({ time: "2026-06-10T09:00:00Z", tempC, windMs: 3, windFromDeg: 270, source: "forecast" });
  const before = meteo.calls.forecast;
  const r = await (await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 80, reservePct: 10,
    useWeather: true, useRoads: false, departure: "2026-06-10T09:00:00Z", weather: { from: w(-4), to: w(-8) } })).json();
  assert.equal(r.conditions.tempC, -6);
  assert.ok(r.conditions.weatherAvailable && r.conditions.headWindMs > 0);
  assert.equal(meteo.calls.forecast, before);
  assert.equal((await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "lviv", socStartPct: 80, reservePct: 10,
    useWeather: true, weather: { from: w(-4), to: { ...w(0), tempC: 99 } } })).status, 400);
});

// last: after a failure the router is paused
test("router unavailable: plan without roads", async () => {
  process.env.OSRM_URL = "http://127.0.0.1:9";
  const r = await (await post("/route/plan", { vehicleId: "kia-niro-ev-64", fromId: "kyiv", toId: "vinnytsia", socStartPct: 80, reservePct: 10, tempC: 15 })).json();
  assert.ok(!r.roads.used && r.evpredict.found);
  process.env.OSRM_URL = osrm.url;
});
