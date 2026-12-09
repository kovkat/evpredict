import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDrive, plannedSocAt, locateOnPlan, stationIdOf, type RouteOption } from "../src/index.ts";

// straight plan along a parallel: start, one charging stop at 100 km, destination at 200 km
const lon = (km: number) => 30 + km / (111.32 * Math.cos((50 * Math.PI) / 180));
const plan = {
  found: true, risky: false, km: 200, driveMinutes: 150, chargeMinutes: 30, waitMinutes: 0, totalMinutes: 180,
  arriveSocPct: 30, minSocPct: 20, energyKWh: 40, climbM: 0, descentM: 0,
  stops: [
    { nodeId: "A", kind: "origin", title: "A", town: "", lat: 50, lon: lon(0), socArrivePct: 90, kmFromStart: 0 },
    { nodeId: "s1", kind: "station", title: "S", town: "", lat: 50, lon: lon(100), socArrivePct: 20, chargeToPct: 80, kmFromStart: 100 },
    { nodeId: "B", kind: "destination", title: "B", town: "", lat: 50, lon: lon(200), socArrivePct: 30, kmFromStart: 200 },
  ],
} as RouteOption;

test("drive: position on the plan and the planned charge there", () => {
  const p = locateOnPlan(plan, 50.05, lon(40));
  assert.ok(Math.abs(p.km - 40) < 0.5 && Math.abs(p.offKm - 5.6) < 0.2);
  assert.equal(plannedSocAt(plan, 50), 55);            // halfway from 90 to 20
  assert.equal(plannedSocAt(plan, 150), 55);           // halfway from 80 to 30
});

test("drive: on plan, behind plan, station down, off route, arrived", () => {
  const ok = checkDrive(plan, { lat: 50, lon: lon(50) }, 54);
  assert.equal(ok.action, "ok");
  assert.equal(ok.next?.nodeId, "s1");
  assert.ok(Math.abs(ok.kmToNext! - 50) < 0.5);
  // 10 p.p. below plan: the plan is rebuilt; at this consumption the car reaches the stop with 0 %
  const low = checkDrive(plan, { lat: 50, lon: lon(50) }, 45);
  assert.equal(low.action, "replan-soc");
  assert.ok(Math.abs(low.projectedNextPct! - 0) < 1);
  assert.equal(checkDrive(plan, { lat: 50, lon: lon(50) }, 54, ["OUTOFORDER"]).action, "replan-station");
  assert.equal(checkDrive(plan, { lat: 50, lon: lon(50) }, 54, ["UNKNOWN"]).action, "ok");
  assert.equal(checkDrive(plan, { lat: 50.3, lon: lon(50) }, 54).action, "off-route");
  assert.equal(checkDrive(plan, { lat: 50, lon: lon(200) }, 30).action, "arrived");
  // a phone far from the trip projects onto the end of the line, but that is not an arrival
  assert.equal(checkDrive(plan, { lat: 41.3, lon: 19.8 }, 30).action, "off-route");
});

test("pointAt walks the plan line and locateOnPlan finds the same distance", async () => {
  const { pointAt, locateOnPlan } = await import("../src/drive.ts");
  const plan = { found: true, risky: false, km: 100, driveMinutes: 0, chargeMinutes: 0, waitMinutes: 0, totalMinutes: 0, arriveSocPct: 0, minSocPct: 0, energyKWh: 0, climbM: 0, descentM: 0,
    stops: [{ nodeId: "A", kind: "origin", lat: 50, lon: 30, kmFromStart: 0, socArrivePct: 90 }, { nodeId: "B", kind: "destination", lat: 50, lon: 31.4, kmFromStart: 100, socArrivePct: 60 }] } as never;
  for (const km of [0, 25, 50, 99]) {
    const p = pointAt(plan, km);
    assert.ok(Math.abs(locateOnPlan(plan, p.lat, p.lon).km - km) < 0.5, `${km}`);
  }
});

test("waypoints: legs are joined into one plan with a via stop", async () => {
  const { joinLegs } = await import("../src/index.ts");
  const leg = (from: number, to: number, socEnd: number) => ({
    found: true, risky: false, km: to - from, driveMinutes: to - from, chargeMinutes: 10, waitMinutes: 1, totalMinutes: to - from + 11,
    arriveSocPct: socEnd, minSocPct: socEnd, energyKWh: 10, climbM: 5, descentM: 3,
    stops: [
      { nodeId: "a", kind: "origin" as const, title: "", town: "", lat: 50, lon: lon(from), socArrivePct: 80, kmFromStart: 0 },
      { nodeId: "s", kind: "station" as const, title: "", town: "", lat: 50, lon: lon((from + to) / 2), socArrivePct: 20, chargeToPct: 70, kmFromStart: (to - from) / 2 },
      { nodeId: "b", kind: "destination" as const, title: "", town: "", lat: 50, lon: lon(to), socArrivePct: socEnd, kmFromStart: to - from },
    ],
  });
  const j = joinLegs([leg(0, 100, 40), leg(100, 250, 30)]);
  assert.deepEqual(j.stops.map((s) => s.kind), ["origin", "station", "via", "station", "destination"]);
  assert.deepEqual(j.stops.map((s) => s.kmFromStart), [0, 50, 100, 175, 250]);
  assert.equal(j.km, 250);
  assert.equal(j.totalMinutes, 111 + 161);
  assert.equal(j.minSocPct, 30);
  assert.equal(j.arriveSocPct, 30);
  assert.equal(new Set(j.stops.map((s) => s.nodeId)).size, 5);
  assert.ok(!joinLegs([leg(0, 100, 40), { ...leg(100, 200, 0), found: false }]).found);
});


test("replayed leg: a dynamic driver uses more than the model, an economical one less", async () => {
  const { simulateLeg, DRIVER_PROFILES, findVehicle } = await import("../src/index.ts");
  const p = findVehicle("kia-niro-ev-64")!.params;
  const r = (id: string) => { const x = simulateLeg(p, DRIVER_PROFILES.find((d) => d.id === id)!, 120, 0, 0); return x.trueKWh / x.modelKWh; };
  assert.ok(r("dynamic") > 1.05);
  assert.ok(r("eco") < 1);
  assert.ok(Math.abs(r("normal") - 1) < 1e-9);
});

test("drive advice: lower speed or cooler cabin brings the arrival charge back to the reserve", async () => {
  const { driveAdvice } = await import("../src/advice.ts");
  const { findVehicle } = await import("../src/vehicles.ts");
  const v = findVehicle("nissan-leaf-40")!.params;
  const base = { vehicle: v, tempC: -5, km: 80, speedKmh: 90, socNowPct: 40, targetPct: 20 };
  assert.deepEqual(driveAdvice({ ...base, projectedPct: 22 }), []);                 // enough already
  const a = driveAdvice({ ...base, projectedPct: 17 });
  assert.ok(a.length > 0 && a[0].enough, JSON.stringify(a[0]));
  // the first enough option adds the least time; each slower speed gives a higher arrival charge
  const enough = a.filter((o) => o.enough);
  assert.ok(enough.every((o) => o.extraMin >= a[0].extraMin - 1e-9));
  const sp = a.filter((o) => o.speedKmh && !o.cabinShiftC).sort((x, y) => y.speedKmh! - x.speedKmh!);
  assert.ok(sp.length >= 2 && sp.every((o, i) => i === 0 || o.arrivePct > sp[i - 1].arrivePct && o.extraMin > sp[i - 1].extraMin));
  // the cabin change costs no time and is offered only when the climate system works hard
  assert.ok(a.some((o) => o.cabinShiftC && !o.speedKmh && o.extraMin === 0 && o.arrivePct > 17));
  assert.ok(!driveAdvice({ ...base, tempC: 21, projectedPct: 17 }).some((o) => o.cabinShiftC));
  // only the speeds the route recommendation checks; when nothing helps, no option is enough and the plan has to be rebuilt
  const hopeless = driveAdvice({ ...base, projectedPct: 0 });
  assert.ok(hopeless.length > 0 && hopeless.every((o) => !o.enough && [undefined, 80, 70].includes(o.speedKmh)));
  // a driver faster than planned is first told to keep the planned speed
  const fast = driveAdvice({ ...base, actualKmh: 110, projectedPct: 17 });
  assert.ok(fast.some((o) => o.speedKmh === 90 && !o.cabinShiftC && o.enough), JSON.stringify(fast.slice(0, 3)));
});


test("station id of a stop, also in a plan joined through waypoints", () => {
  assert.equal(stationIdOf("s123"), 123);
  assert.equal(stationIdOf("1:s45"), 45);
  assert.equal(stationIdOf("own7"), undefined);
  assert.equal(stationIdOf("0:B"), undefined);
});
