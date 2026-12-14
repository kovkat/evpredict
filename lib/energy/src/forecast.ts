// Personal trip forecast with explanation and what-if scenarios
import type { VehicleParams } from "./physics.ts";
import { type TripInput, tripKm, tripMinutes } from "./trip.ts";
import { type Factor, FACTORS, explainShapley, explanationText, factorName, energyWithFactors } from "./explain.ts";
import { num, list } from "./params.ts";
import { correctionRatio } from "./correction.ts";
import { CORRECTION_MODEL } from "./correction-model.ts";

export interface ForecastRequest {
  vehicle: VehicleParams;
  trip: TripInput;
  personalFactor?: number;        // k, default 1
  hybrid?: boolean;               // physics x ML correction; k and ratios then come from the hybrid replay
  historyRatios?: number[];       // history of actual / model ratios
  socStartPct: number;
  socArriveMinPct?: number;       // minimum SoC at arrival, default 10 %
  lang?: "uk" | "en";
}

export interface WhatIf {
  id: string;
  label: string;
  energyKWh: number;
  deltaKWh: number;
  deltaMinutes: number;
  socArrivePct: number;
}

export interface Forecast {
  km: number;
  minutes: number;
  energyKWh: number;
  energyLowKWh: number;
  energyHighKWh: number;
  whPerKm: number;
  socStartPct: number;
  socUsedPct: number;
  socArrivePct: number;
  socArriveWorstPct: number;      // at the upper interval bound
  socArriveMinPct: number;
  status: "ok" | "tight" | "insufficient";
  personalFactor: number;
  correction: number | null;      // ML correction ratio when the hybrid model is used
  historyTrips: number;
  baseKWh: number;
  contributions: { factor: Factor; label: string; kWh: number; socPct: number }[];
  explanation: string[];
  whatIf: WhatIf[];
}

const pct = (x: number) => Math.round(x * 100);

/** Order statistic for a finite sample (conformal prediction): the ceil((n+1)q)-th value of n */
export const conformalUpper = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((s.length + 1) * q) - 1)];
};
export const conformalLower = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.max(0, Math.floor((s.length + 1) * q) - 1)];
};

/** Relative prediction interval: from user history (at least J_min trips) or default */
export function predictionInterval(k: number, ratios: number[] = []): [number, number] {
  if (ratios.length < num("intervalMinTrips")) { const [a, b] = list("defaultInterval"); return [a, b]; }
  const rel = ratios.map((r) => r / k);
  const [qLo, qHi] = list("intervalQuantiles"), [wLo, wHi] = list("intervalMinWidth");
  return [Math.min(conformalLower(rel, qLo), wLo), Math.max(conformalUpper(rel, qHi), wHi)];
}

/** Planning safety factor: q_sigma bound of ratios normalised by k, clipped to [sigma_min, sigma_max]; sigma_0 with fewer than J_sigma trips */
export const DEFAULT_SAFETY = num("safetyDefault");
export function safetyFromHistory(k: number, ratios: number[] = []): number {
  if (ratios.length < num("safetyMinTrips")) return DEFAULT_SAFETY;
  const [lo, hi] = list("safetyClip");
  return Math.min(hi, Math.max(lo, conformalUpper(ratios.map((r) => r / k), num("safetyQuantile"))));
}

export function forecastTrip(req: ForecastRequest): Forecast {
  const correction = req.hybrid ? correctionRatio(CORRECTION_MODEL, req.vehicle, req.trip) : null;
  // the correction multiplies the physics model like k, so it is shown inside the driving style contribution
  const k = (req.personalFactor ?? 1) * (correction ?? 1);
  const lang = req.lang ?? "en";
  const p = req.vehicle, t = req.trip;
  const minArrive = req.socArriveMinPct ?? num("arriveReserveDefaultPct");
  const ex = explainShapley(p, t, k);
  const [lo, hi] = predictionInterval(req.personalFactor ?? 1, req.historyRatios);
  const cap = p.usableKWh * 1000;
  const socUsed = (ex.predWh / cap) * 100;
  const socArrive = req.socStartPct - socUsed;
  const socWorst = req.socStartPct - (ex.predWh * hi / cap) * 100;
  const km = tripKm(t), minutes = tripMinutes(t);
  const status = socArrive < minArrive ? "insufficient" : socWorst < minArrive ? "tight" : "ok";

  const scenario = (id: string, label: string, trip: TripInput, params: VehicleParams = p): WhatIf => {
    const e = energyWithFactors(params, trip, new Set(FACTORS), k);
    return { id, label, energyKWh: e / 1000, deltaKWh: (e - ex.predWh) / 1000,
      deltaMinutes: tripMinutes(trip) - minutes, socArrivePct: req.socStartPct - (e / cap) * 100 };
  };
  const whatIf: WhatIf[] = [];
  const hw = t.parts.find((x) => x.type === "highway" && x.km > 0);
  const floor = num("whatIfHighwayFloor");
  if (hw && hw.speedKmh > floor) {
    const v = Math.max(floor, hw.speedKmh - num("whatIfHighwayDrop"));
    whatIf.push(scenario("highway-slower", lang === "uk" ? `Траса ${v} км/год замість ${hw.speedKmh}` : `Highway at ${v} km/h instead of ${hw.speedKmh}`,
      { ...t, parts: t.parts.map((x) => (x === hw ? { ...x, speedKmh: v } : x)) }));
  }
  whatIf.push(scenario("all-10pct-slower", lang === "uk" ? `Усі ділянки на ${pct(1 - num("whatIfSlowerShare"))} % повільніше` : `All parts ${pct(1 - num("whatIfSlowerShare"))} % slower`,
    { ...t, parts: t.parts.map((x) => ({ ...x, speedKmh: x.speedKmh * num("whatIfSlowerShare") })) }));
  if (Math.abs(t.tempC - num("comfortTemp")) > num("whatIfClimateDelta")) {
    whatIf.push(scenario("eco-climate", lang === "uk" ? `Економний режим клімат-системи (−${pct(1 - num("whatIfEcoHvacShare"))} % потужності)` : `Eco climate mode (−${pct(1 - num("whatIfEcoHvacShare"))} % HVAC)`,
      t, { ...p, hvacWPerDeg: p.hvacWPerDeg * num("whatIfEcoHvacShare") }));
  }
  if (t.tempC < num("whatIfColdTemp")) {
    whatIf.push(scenario("warmer-departure", lang === "uk" ? `Виїзд удень, на ${num("whatIfWarmerBy")} °C тепліше` : `Daytime departure, ${num("whatIfWarmerBy")} °C warmer`,
      { ...t, tempC: t.tempC + num("whatIfWarmerBy") }));
  }

  return {
    km, minutes,
    energyKWh: ex.predWh / 1000, energyLowKWh: (ex.predWh * lo) / 1000, energyHighKWh: (ex.predWh * hi) / 1000,
    whPerKm: ex.predWh / km,
    socStartPct: req.socStartPct, socUsedPct: socUsed, socArrivePct: socArrive, socArriveWorstPct: socWorst,
    socArriveMinPct: minArrive, status,
    personalFactor: req.personalFactor ?? 1, correction, historyTrips: req.historyRatios?.length ?? 0,
    baseKWh: ex.baseWh / 1000,
    contributions: FACTORS.map((f) => ({ factor: f, label: factorName(f, lang), kWh: ex.phi[f] / 1000, socPct: (ex.phi[f] / cap) * 100 })),
    explanation: explanationText(ex, t, k, p.usableKWh, lang),
    whatIf,
  };
}
