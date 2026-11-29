// Trip description without telemetry: parts by road type
import { type VehicleParams, segmentEnergyWh } from "./physics.ts";
import { num } from "./params.ts";

export type RoadType = "city" | "suburban" | "highway";

export interface TripPart {
  type: RoadType;
  km: number;          // length, km
  speedKmh: number;    // mean moving speed, km/h
  stopsPerKm: number;  // accelerations from standstill per km (PKE equivalent)
}

export interface TripInput {
  parts: TripPart[];
  tempC: number;       // air temperature, C
  elevGainM: number;   // total climb, m
  elevLossM: number;   // total descent, m
  headWindMs?: number; // mean headwind, m/s
}

export const DEFAULT_PARTS: Record<RoadType, Omit<TripPart, "km">> = {
  city: { type: "city", speedKmh: num("citySpeed"), stopsPerKm: num("cityStops") },
  suburban: { type: "suburban", speedKmh: num("suburbanSpeed"), stopsPerKm: num("suburbanStops") },
  highway: { type: "highway", speedKmh: num("highwaySpeed"), stopsPerKm: num("highwayStops") },
};

export const tripKm = (t: TripInput) => t.parts.reduce((s, p) => s + p.km, 0);
export const tripMinutes = (t: TripInput) => t.parts.reduce((s, p) => s + (p.km / p.speedKmh) * 60, 0);

/** Climb and descent energy: gravity work through drivetrain efficiency, regen on descents */
export function reliefEnergyWh(p: VehicleParams, gainM: number, lossM: number) {
  const g = num("g");
  return (p.massKg * g * gainM / p.drivetrainEff - p.massKg * g * lossM * p.regenEff) / 3600;
}

/** Physics estimate of trip energy, Wh */
export function tripEnergyWh(p: VehicleParams, t: TripInput) {
  let e = 0;
  for (const part of t.parts) {
    if (part.km <= 0) continue;
    e += segmentEnergyWh(p, { lengthM: part.km * 1000, speedMs: part.speedKmh / 3.6, gradePct: 0,
      tempC: t.tempC, headWindMs: t.headWindMs, stopsPerKm: part.stopsPerKm }).energyWh;
  }
  return e + reliefEnergyWh(p, t.elevGainM, t.elevLossM);
}

const PART_NAME: Record<RoadType, string> = { city: "міської ділянки", suburban: "приміської ділянки", highway: "траси" };

export function validateTrip(t: TripInput): string[] {
  const errors: string[] = [];
  if (!t.parts.length || tripKm(t) <= 0) errors.push("Довжина поїздки має бути більшою за 0 км");
  for (const p of t.parts) {
    if (p.km < 0 || p.km > 2000) errors.push(`Некоректна довжина ${PART_NAME[p.type]}`);
    if (p.km > 0 && (p.speedKmh < 5 || p.speedKmh > 200)) errors.push(`Швидкість ${PART_NAME[p.type]} має бути від 5 до 200 км/год`);
    if (p.stopsPerKm < 0 || p.stopsPerKm > 10) errors.push(`Некоректна кількість розгонів ${PART_NAME[p.type]}`);
  }
  if (t.tempC < -40 || t.tempC > 50) errors.push("Температура має бути від −40 до 50 °C");
  if (t.elevGainM < 0 || t.elevLossM < 0) errors.push("Набір і спуск висоти не можуть бути від'ємними");
  return errors;
}
