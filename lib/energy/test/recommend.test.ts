import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findVehicle, withStateOfHealth, DEFAULT_PARTS, recommendTrip, recommendRoute, planRoute, num, type TripInput, type StationRecord,
} from "../src/index.ts";

const leaf = withStateOfHealth(findVehicle("nissan-leaf-40")!.params, 88);
const winter: TripInput = { parts: [{ ...DEFAULT_PARTS.city, km: 10 }, { ...DEFAULT_PARTS.highway, km: 95 }], tempC: -5, elevGainM: 150, elevLossM: 100 };
const history = [1.0, 1.05, 1.1, 1.12, 1.2, 1.15, 0.98, 1.3, 1.08];

test("trip recommendations: only measurable savings, legal speeds, cheapest first", () => {
  const r = recommendTrip({ vehicle: leaf, trip: winter, personalFactor: 1.12, historyRatios: history, socStartPct: 90 });
  assert.ok(r.items.length > 0);
  for (const it of r.items) assert.ok(it.savedSocPct >= num("recoMinGainPct") && it.deltaKWh < 0);
  for (let i = 1; i < r.items.length; i++) assert.ok((r.items[i - 1].minutesPerSocPct ?? 0) <= (r.items[i].minutesPerSocPct ?? 0));
  // speeds go down in steps from 110 to the 90 km/h floor, energy and time move in opposite directions
  assert.deepEqual(r.speedTable.map((s) => s.speedKmh), [100, 90]);
  assert.ok(r.speedTable[0].energyKWh > r.speedTable[1].energyKWh && r.speedTable[0].minutes < r.speedTable[1].minutes);
  assert.ok(r.speedTable.every((s) => s.energyKWh < r.base.energyKWh));
});

test("trip recommendations: the fix is the least extra time that fits the reserve", () => {
  const r = recommendTrip({ vehicle: leaf, trip: winter, personalFactor: 1.12, historyRatios: history, socStartPct: 90 });
  assert.equal(r.goal, "reach");
  assert.ok(r.fix && r.fix.socArriveWorstPct >= num("arriveReserveDefaultPct"));
  // dropping to 90 km/h alone would also fit, but costs more time
  const slow = r.speedTable.find((s) => s.speedKmh === 90)!;
  assert.ok(r.fix!.deltaMinutes <= slow.minutes - r.base.minutes);
  assert.equal(r.needsCharging, false);
  // far beyond one charge: no set of actions helps, a route with stops is needed
  const far = recommendTrip({ vehicle: leaf, trip: { ...winter, parts: [{ ...DEFAULT_PARTS.highway, km: 300 }] }, personalFactor: 1.12, socStartPct: 90 });
  assert.equal(far.needsCharging, true);
});

test("trip recommendations: style needs history, climate only away from comfort", () => {
  const r = recommendTrip({ vehicle: leaf, trip: { ...winter, tempC: 20 }, personalFactor: 1.1, historyRatios: [1.1, 1.0], socStartPct: 90 });
  const ids = r.notEstimated.map((x) => x.id);
  assert.ok(ids.includes("driving-style") && ids.includes("cabin-temp"));
  assert.ok(!r.items.some((x) => x.ids.includes("driving-style") || x.ids.includes("cabin-temp")));
});

const station = (o: Partial<StationRecord>): StationRecord => ({ id: 1, title: "", town: "", lat: 50, lon: 30, maxKw: 50, dc: true,
  connectors: ["CHAdeMO"], points: 1, statusTypeId: 50, lastVerified: "2026-06-01T00:00:00Z", ...o }) as StationRecord;

test("route recommendations: a low start charge gets a change that makes the plan safe", () => {
  const m = findVehicle("nissan-leaf-40")!;
  const A = { id: "a", lat: 50, lon: 30 }, B = { id: "b", lat: 50, lon: 33 };
  const st = [1, 2, 3, 4].map((i) => station({ id: i, lat: 50.05, lon: 30 + i * 0.6 }));
  const req = { from: A, to: B, vehicle: m.params, ratedVehicle: m.params, connectors: m.connectors, maxDcKw: m.maxDcKw,
    socStartPct: 25, reservePct: 10, tempC: -5, personalFactor: 1, stations: st, now: new Date("2026-10-01") };
  const cur = planRoute(req);
  assert.ok(!cur.evpredict.found || cur.evpredict.risky);
  const r = recommendRoute(req, cur);
  assert.equal(r.goal, "reach");
  assert.ok(r.items.length > 0 && r.items.every((x) => x.makesSafe));
  // the same change applied to the request gives a safe plan
  const top = r.items[0];
  const again = planRoute(top.id === "start-soc" ? { ...req, socStartPct: top.value } : { ...req, highwayKmh: top.value });
  assert.ok(again.evpredict.found && !again.evpredict.risky);
});
