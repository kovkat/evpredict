// Recommendations: candidate changes to the trip or the plan, each evaluated with the
// personal model. Nothing is suggested that the model cannot quantify.
import type { VehicleParams } from "./physics.ts";
import { type TripInput, tripMinutes } from "./trip.ts";
import { energyWithFactors, FACTORS } from "./explain.ts";
import { conformalLower, predictionInterval } from "./forecast.ts";
import { type RoutePlanRequest, type RoutePlanResult, type RouteOption, planRoute } from "./route-planner.ts";
import { num, list } from "./params.ts";
import { correctionRatio } from "./correction.ts";
import { CORRECTION_MODEL } from "./correction-model.ts";

export type ActionId = "highway-speed" | "cabin-temp" | "driving-style";

export interface TripAction {
  id: ActionId;
  label: string;
  basis: "model" | "history";      // physics model or the driver's own trips
  value?: number;                   // speed, km/h, for the speed table
  apply: (t: TripInput, p: VehicleParams, k: number) => { trip: TripInput; vehicle: VehicleParams; k: number };
}

export interface Recommendation {
  ids: ActionId[];
  label: string;
  basis: "model" | "history";
  energyKWh: number;
  deltaKWh: number;
  deltaMinutes: number;
  socArrivePct: number;
  socArriveWorstPct: number;
  savedSocPct: number;
  minutesPerSocPct: number | null; // extra minutes per percentage point saved; null if no time cost
}

export interface TripRecommendations {
  goal: "reach" | "save";          // reach: the trip does not fit the reserve; save: it fits
  base: { energyKWh: number; minutes: number; socArrivePct: number; socArriveWorstPct: number };
  items: Recommendation[];          // single actions, cheapest in time first
  fix?: Recommendation;             // goal = reach: least time-costly set of actions that fits the reserve
  needsCharging: boolean;           // goal = reach and no set of actions fits: plan a route with stops
  speedTable: { speedKmh: number; energyKWh: number; minutes: number; socArrivePct: number }[];
  notEstimated: { id: ActionId; reason: string }[];
}

export interface TripRecommendationRequest {
  vehicle: VehicleParams;
  trip: TripInput;
  personalFactor?: number;
  historyRatios?: number[];
  hybrid?: boolean;               // physics x ML correction (correction.ts)
  socStartPct: number;
  socArriveMinPct?: number;
  lang?: "uk" | "en";
}

const tr = (lang: "uk" | "en", uk: string, en: string) => (lang === "uk" ? uk : en);

/** Candidate actions for a trip; speed has one candidate per step down to the legal floor */
export function tripActions(t: TripInput, k: number, ratios: number[], lang: "uk" | "en"):
  { actions: TripAction[][]; notEstimated: { id: ActionId; reason: string }[] } {
  const groups: TripAction[][] = [];
  const notEstimated: { id: ActionId; reason: string }[] = [];

  // 1. lower highway speed, in steps, not below the limit for ordinary roads outside settlements
  const hw = t.parts.filter((x) => x.type === "highway" && x.km > 0);
  const floor = num("whatIfHighwayFloor"), step = num("recoSpeedStep");
  if (hw.length) {
    const vMax = Math.max(...hw.map((x) => x.speedKmh));
    const speeds: number[] = [];
    for (let v = Math.ceil((vMax - step) / step) * step; v >= floor; v -= step) speeds.push(v);
    if (speeds.length) groups.push(speeds.map((v) => ({
      id: "highway-speed" as const, basis: "model" as const, value: v,
      label: tr(lang, `Траса ${v} км/год замість ${vMax}`, `Highway at ${v} km/h instead of ${vMax}`),
      apply: (tt, p, kk) => ({ trip: { ...tt, parts: tt.parts.map((x) => (x.type === "highway" && x.speedKmh > v ? { ...x, speedKmh: v } : x)) }, vehicle: p, k: kk }),
    })));
  }

  // 2. cabin set point closer to the outside temperature: HVAC load is h|T - T_c|
  const gap = Math.abs(t.tempC - num("comfortTemp")), shift = num("recoCabinShift");
  if (gap > num("whatIfClimateDelta")) {
    const heat = t.tempC < num("comfortTemp");
    groups.push([{
      id: "cabin-temp", basis: "model",
      label: tr(lang, `Салон на ${shift} °C ${heat ? "прохолодніше" : "тепліше"}`, `Cabin ${shift} °C ${heat ? "cooler" : "warmer"}`),
      apply: (tt, p, kk) => ({ trip: tt, vehicle: { ...p, hvacWPerDeg: p.hvacWPerDeg * (gap - shift) / gap }, k: kk }),
    }]);
  } else {
    notEstimated.push({ id: "cabin-temp", reason: tr(lang, "клімат-система майже не працює за цієї температури", "the climate system barely works at this temperature") });
  }

  // 3. driving style of the driver's own most economical trips
  if (ratios.length >= num("intervalMinTrips")) {
    const eco = conformalLower(ratios, num("recoStyleQuantile"));
    if (eco < k) groups.push([{
      id: "driving-style", basis: "history",
      label: tr(lang, "Їхати як у ваших найекономніших поїздках", "Drive as on your most economical trips"),
      apply: (tt, p) => ({ trip: tt, vehicle: p, k: eco }),
    }]);
  } else {
    notEstimated.push({ id: "driving-style", reason: tr(lang, `потрібно щонайменше ${num("intervalMinTrips")} поїздок в історії`, `needs at least ${num("intervalMinTrips")} trips in history`) });
  }
  return { actions: groups, notEstimated };
}

export function recommendTrip(req: TripRecommendationRequest): TripRecommendations {
  const lang = req.lang ?? "en";
  const k = req.personalFactor ?? 1, ratios = req.historyRatios ?? [];
  const p = req.vehicle, t = req.trip;
  const cap = p.usableKWh * 1000;
  const [, hi] = predictionInterval(k, ratios);
  const corr = (tt: TripInput, pp: VehicleParams) => (req.hybrid ? correctionRatio(CORRECTION_MODEL, pp, tt) : 1);
  const minArrive = req.socArriveMinPct ?? num("arriveReserveDefaultPct");
  const energy = (tt: TripInput, pp: VehicleParams, kk: number) => energyWithFactors(pp, tt, new Set(FACTORS), kk * corr(tt, pp));
  const e0 = energy(t, p, k), m0 = tripMinutes(t);
  const soc = (wh: number) => req.socStartPct - (wh / cap) * 100;
  const base = { energyKWh: e0 / 1000, minutes: m0, socArrivePct: soc(e0), socArriveWorstPct: soc(e0 * hi) };

  const { actions, notEstimated } = tripActions(t, k, ratios, lang);
  const evaluate = (set: TripAction[]): Recommendation => {
    let s = { trip: t, vehicle: p, k };
    for (const a of set) s = a.apply(s.trip, s.vehicle, s.k);
    const e = energy(s.trip, s.vehicle, s.k), dm = tripMinutes(s.trip) - m0;
    const saved = ((e0 - e) / cap) * 100;
    return { ids: set.map((a) => a.id), label: set.map((a) => a.label).join("; "),
      basis: set.some((a) => a.basis === "history") ? "history" : "model",
      energyKWh: e / 1000, deltaKWh: (e - e0) / 1000, deltaMinutes: dm,
      socArrivePct: soc(e), socArriveWorstPct: soc(e * hi), savedSocPct: saved,
      minutesPerSocPct: dm > 0 && saved > 0 ? dm / saved : null };
  };

  // single actions: for speed, the step with the least time per saved point
  const minGain = num("recoMinGainPct");
  const items = actions.map((g) => g.map((a) => evaluate([a]))
    .filter((r) => r.savedSocPct >= minGain)
    .sort((a, b) => (a.minutesPerSocPct ?? 0) - (b.minutesPerSocPct ?? 0))[0])
    .filter((r): r is Recommendation => !!r)
    .sort((a, b) => (a.minutesPerSocPct ?? 0) - (b.minutesPerSocPct ?? 0) || b.savedSocPct - a.savedSocPct);

  // goal "reach": all combinations (one option per group or none), least extra time that fits the reserve
  const goal = base.socArriveWorstPct >= minArrive ? "save" : "reach";
  let fix: Recommendation | undefined;
  if (goal === "reach") {
    const combos: TripAction[][] = [[]];
    for (const g of actions) combos.splice(0, combos.length, ...combos.flatMap((c) => [c, ...g.map((a) => [...c, a])]));
    for (const c of combos) {
      if (!c.length) continue;
      const r = evaluate(c);
      if (r.socArriveWorstPct < minArrive) continue;
      if (!fix || r.deltaMinutes < fix.deltaMinutes - 1e-9 || (Math.abs(r.deltaMinutes - fix.deltaMinutes) < 1e-9 && r.ids.length < fix.ids.length)) fix = r;
    }
  }

  const speedTable = (actions.find((g) => g[0]?.id === "highway-speed") ?? []).map((a) => {
    const r = evaluate([a]);
    return { speedKmh: a.value!, energyKWh: r.energyKWh, minutes: m0 + r.deltaMinutes, socArrivePct: r.socArrivePct };
  });
  return { goal, base, items, ...(fix ? { fix } : {}), needsCharging: goal === "reach" && !fix, speedTable, notEstimated };
}

// ---- route level: the same planner with one input changed ----

export type RouteActionId = "route-speed" | "start-soc" | "departure";

export interface RouteRecommendation {
  id: RouteActionId;
  label: string;
  value: number;                    // km/h, % or hours of shift
  found: boolean;
  risky: boolean;
  stops: number;
  totalMinutes: number;
  deltaMinutes: number;
  waitMinutes: number;
  arriveSocPct: number;
  minSocPct: number;
  energyKWh: number;
  makesSafe: boolean;               // the current plan is risky or missing, this one is not
}

export interface RouteRecommendations {
  goal: "reach" | "faster";
  base: { found: boolean; risky: boolean; stops: number; totalMinutes: number; minSocPct: number };
  items: RouteRecommendation[];
  checked: number;                  // candidate plans evaluated
  checkedKinds: RouteActionId[];
}

const stopsOf = (o: RouteOption) => o.stops.filter((s) => s.kind === "station").length;
const safe = (o: RouteOption) => o.found && !o.risky;

/** Candidate route changes: slower highway edges, higher start charge, other departure hour */
export function routeCandidates(req: RoutePlanRequest, lang: "uk" | "en" = "en") {
  const out: { id: RouteActionId; value: number; label: string; req: RoutePlanRequest }[] = [];
  const vNow = Math.min(req.highwayKmh ?? num("edgeSpeedHighway"), num("edgeSpeedHighway"));
  for (const v of list("recoRouteSpeeds").filter((v) => v < vNow))
    out.push({ id: "route-speed", value: v, label: tr(lang, `Їхати трасою ${v} км/год замість ${vNow}`, `Drive ${v} km/h instead of ${vNow} on highways`), req: { ...req, highwayKmh: v } });
  for (const s of list("recoStartSoc").filter((s) => s > req.socStartPct))
    out.push({ id: "start-soc", value: s, label: tr(lang, `Зарядитися перед виїздом до ${s} %`, `Charge to ${s} % before departure`), req: { ...req, socStartPct: s } });
  if (req.queue) for (const h of list("recoDepartureShiftsH")) {
    const lead = (req.statusLeadH ?? 0) + h;
    if (lead < 0) continue;                       // cannot leave before now
    const hour = (((req.queue.departureHour + h) % 24) + 24) % 24;
    const tm = Math.round(hour * 60) % 1440;
    const hm = `${String(Math.floor(tm / 60)).padStart(2, "0")}:${String(tm % 60).padStart(2, "0")}`;
    out.push({ id: "departure", value: h, label: tr(lang, `Виїхати на ${Math.abs(h)} год ${h > 0 ? "пізніше" : "раніше"}, о ${hm}`, `Leave ${Math.abs(h)} h ${h > 0 ? "later" : "earlier"}, at ${hm}`),
      req: { ...req, statusLeadH: lead, queue: { ...req.queue, departureHour: hour } } });
  }
  return out;
}

export function recommendRoute(req: RoutePlanRequest, current?: RoutePlanResult, lang: "uk" | "en" = "en"): RouteRecommendations {
  const cur = (current ?? planRoute(req)).evpredict;
  const goal = safe(cur) ? "faster" : "reach";
  const items: RouteRecommendation[] = [];
  const cands = routeCandidates(req, lang);
  for (const c of cands) {
    const o = planRoute(c.req).evpredict;
    const r: RouteRecommendation = { id: c.id, label: c.label, value: c.value, found: o.found, risky: o.risky, stops: stopsOf(o),
      totalMinutes: o.totalMinutes, deltaMinutes: o.totalMinutes - cur.totalMinutes, waitMinutes: o.waitMinutes,
      arriveSocPct: o.arriveSocPct, minSocPct: o.minSocPct, energyKWh: o.energyKWh, makesSafe: !safe(cur) && safe(o) };
    // keep a change if it makes the trip feasible with the margins, or saves enough time without losing safety
    if (r.makesSafe || (goal === "faster" && safe(o) && -r.deltaMinutes >= num("recoMinTimeGainMin"))) items.push(r);
  }
  // per action, the best value; fixes by least time, speed-ups by most time saved
  const best = new Map<RouteActionId, RouteRecommendation>();
  // the lowest start charge that helps (home charging time is not part of the trip), else the fastest plan
  const better = (r: RouteRecommendation, b: RouteRecommendation) => r.id === "start-soc" ? r.value < b.value : r.totalMinutes < b.totalMinutes;
  for (const r of items) { const b = best.get(r.id); if (!b || better(r, b)) best.set(r.id, r); }
  return {
    goal,
    base: { found: cur.found, risky: cur.risky, stops: stopsOf(cur), totalMinutes: cur.totalMinutes, minSocPct: cur.minSocPct },
    items: [...best.values()].sort((a, b) => a.totalMinutes - b.totalMinutes),
    checked: cands.length,
    checkedKinds: [...new Set(cands.map((c) => c.id))],
  };
}
