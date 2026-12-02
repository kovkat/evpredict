import { test } from "node:test";
import assert from "node:assert/strict";
import { OCPI_STATUSES, normalizeStatus, placeState, modelStatus, evsesForModel, SimulatedStatusProvider, type StationRecord } from "../src/index.ts";

test("OCPI statuses: working and availability are separate questions", () => {
  const m = Object.fromEntries(OCPI_STATUSES.map((s) => [s, [placeState(s).condition, placeState(s).availability, modelStatus(s)]]));
  assert.deepEqual(m.AVAILABLE, ["working", "free", "AVAILABLE"]);
  assert.deepEqual(m.CHARGING, ["working", "busy", "CHARGING"]);
  assert.deepEqual(m.RESERVED, ["working", "reserved", "CHARGING"]);
  assert.deepEqual(m.BLOCKED, ["working", "blocked", "CHARGING"]);
  assert.deepEqual(m.INOPERATIVE, ["unavailable", "none", "OUTOFORDER"]);
  assert.deepEqual(m.OUTOFORDER, ["faulty", "none", "OUTOFORDER"]);
  assert.deepEqual(m.UNKNOWN, ["unknown", "unknown", "UNKNOWN"]);
  assert.equal(modelStatus("PLANNED"), null);
  assert.equal(modelStatus("REMOVED"), null);
});

test("OCPI statuses: names outside the standard, unknown text is no data", () => {
  assert.equal(normalizeStatus("busy"), "CHARGING");
  assert.equal(normalizeStatus("Faulted"), "OUTOFORDER");
  assert.equal(normalizeStatus("offline"), "UNKNOWN");
  assert.equal(normalizeStatus("out_of_order"), "OUTOFORDER");
  assert.equal(normalizeStatus("whatever"), "UNKNOWN");
  assert.equal(normalizeStatus(undefined), "UNKNOWN");
});

test("places for the planner: no report is no data, planned places are dropped", async () => {
  assert.deepEqual(evsesForModel(undefined, 2), ["UNKNOWN", "UNKNOWN"]);
  assert.deepEqual(evsesForModel({ stationId: 1, places: ["PLANNED", "AVAILABLE"], updated: null, source: "operator" }, 2), ["AVAILABLE"]);
  const st = { id: 7, points: 2, connectors: ["CCS", "CHAdeMO"] } as StationRecord;
  const r = (await new SimulatedStatusProvider().status([st], new Date("2026-12-02T10:00:00Z"))).get(7)!;
  assert.equal(r.source, "simulation");
  assert.equal(r.places.length, 2);
});
