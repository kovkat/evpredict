// Car simulator (console). Writes the trips a car would pass to the system as a CSV file that the
// "Історія поїздок" page imports. Consumption depends on a hidden driver profile; SoC is read in 1 % steps.
// Usage:
//   pnpm sim:trips -- --vehicle kia-niro-ev-64 --soh 90 --profile dynamic --count 40 --seed 1 --out trips.csv
// Profiles: eco, normal, dynamic. Vehicles: ids from lib/energy/src/vehicles.ts.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DRIVER_PROFILES, VEHICLE_CATALOG, findVehicle, generateTrips, withStateOfHealth, type RoadType } from "../lib/energy/src/index.ts";

const { values: a } = parseArgs({ options: {
  vehicle: { type: "string", default: "kia-niro-ev-64" }, soh: { type: "string", default: "100" },
  profile: { type: "string", default: "normal" }, count: { type: "string", default: "40" },
  seed: { type: "string", default: "1" }, start: { type: "string" }, out: { type: "string", default: "trips.csv" },
} });
const model = findVehicle(a.vehicle!);
const profile = DRIVER_PROFILES.find((d) => d.id === a.profile);
if (!model || !profile) {
  console.error(`Unknown vehicle or profile. Vehicles: ${VEHICLE_CATALOG.map((v) => v.id).join(", ")}; profiles: ${DRIVER_PROFILES.map((d) => d.id).join(", ")}`);
  process.exit(1);
}
const count = Math.min(500, Math.max(1, Number(a.count)));
const trips = generateTrips(withStateOfHealth(model.params, Number(a.soh)), profile, { count, seed: Number(a.seed), startDate: a.start });
const km = (parts: { type: RoadType; km: number }[], t: RoadType) => parts.filter((p) => p.type === t).reduce((s, p) => s + p.km, 0).toFixed(1);
const lines = trips.map((r) => [r.date, km(r.trip.parts, "city"), km(r.trip.parts, "suburban"), km(r.trip.parts, "highway"),
  r.trip.tempC, r.trip.elevGainM, r.trip.elevLossM, r.socStartPct, r.socEndPct, "simulator"].join(","));
writeFileSync(a.out!, ["date,km_city,km_suburban,km_highway,temp_c,elev_gain_m,elev_loss_m,soc_start,soc_end,source", ...lines].join("\n") + "\n");
console.log(`${trips.length} trips of a ${profile.id} driver, ${model.make} ${model.model}, SoH ${a.soh} % -> ${a.out}`);
