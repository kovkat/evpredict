// Intercity route with charging stops: EVPredict next to the Dijkstra baseline.
// Stations come from the Open Charge Map snapshot.
import { AlertTriangle, BatteryCharging, CarFront, CheckCircle2, Clock, Mountain, Navigation, PlugZap, Route as RouteIcon, Save, Thermometer, PlayCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import type { City, RouteOption, RoutePlanResult, RouteRecommendation, RouteRecommendations } from "@workspace/energy";
import { list, num, safetyFromHistory } from "@workspace/energy";
import { EmptyState, Notice, NumberInput, PageHeader, SelectField, StatusPill, Surface } from "@/components/kit";
import { ChargeProfile } from "@/components/charge-profile";
import { RouteRecommendationsCard } from "@/components/recommendations";
import { PlaceStatus } from "@/components/place-status";
import { RouteMap, SocLegend } from "@/components/route-map";
import { PointPicker, type MapPoint } from "@/components/point-picker";
import { apiFetch } from "@/lib/api";
import { useKept } from "@/lib/kept";
import { roadLine } from "@/lib/road-line";
import { tripWeather } from "@/lib/open-meteo";
import { useTrips, useVehicle } from "@/lib/storage";
import { setActiveTrip } from "@/lib/drive-store";
import { useDataMode } from "@/lib/data-mode";
import { usePersonalization } from "@/lib/use-energy";
import { day, dayTime, fmt, hm, nextHourLocal, plural, signed, windFrom } from "@/lib/format";

interface CitiesResponse { cities: City[]; stations: number; snapshot: string }
interface WeatherPoint { time: string; tempC: number; windMs: number; windFromDeg: number; source: "forecast" | "archive" }
interface Conditions {
  tempC: number; headWindMs: number; departure: string; weatherRequested: boolean; weatherAvailable: boolean;
  weather: { from: WeatherPoint; to: WeatherPoint; bearingDeg: number } | null;
  relief: boolean; fromElevM: number | null; toElevM: number | null;
}
interface Roads { used: boolean; verified: boolean; roadKm: number | null; straightKm: number }
interface QueueInfo { level: string; load: number; outagePct: number; departureHour: number }
type PlanResponse = RoutePlanResult & { from: City; to: City; dcCapable: boolean; ownStations: number; snapshot: string; safetyFactor: number; conditions: Conditions; roads: Roads; queue: QueueInfo | null; statusSource?: { mode: "simulation" | "live"; name: string; liveConfigured: boolean; stationsWithData: number; stations: number }; lineFromBrowser?: boolean };
interface SavedPlan { id: number; fromCity: string; toCity: string; km: number; totalMinutes: number; chargeMinutes: number; minSocPct: number; arriveSocPct: number; tempC: number; risky: boolean; createdAt: string; vehicleId: string }

const stopsCount = (o: RouteOption) => o.stops.length - 2;
const stopsWord = (n: number) => plural(n, ["зарядна зупинка", "зарядні зупинки", "зарядних зупинок"]);

function OptionCard({ title, subtitle, option, highlight, reservePct, testId, live }: { title: string; subtitle: string; option: RouteOption; highlight?: boolean; reservePct: number; testId: string; live?: boolean }) {
  if (!option.found) {
    return (
      <Surface className="p-5" data-testid={`card-${testId}`}>
        <h3 className="text-[16px] font-semibold">{title}</h3>
        <div className="mb-3 text-[13px] text-dim">{subtitle}</div>
        <div className="text-[13.5px] text-dim">Плану немає. Можна додати власну точку заряду на сторінці «Зарядні станції».</div>
      </Surface>
    );
  }
  const stranded = option.minSocPct < 0;
  const below = !stranded && option.minSocPct < reservePct - 1e-6;
  let station = 0;
  return (
    <Surface className={`p-5 ${highlight ? "border-t-[3px] border-t-[hsl(var(--primary))]" : "border-t-[3px] border-t-[hsl(var(--muted-foreground)/.45)]"}`} data-testid={`card-${testId}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[16px] font-semibold">{title}</h3>
          <div className="text-[13px] text-dim">{subtitle}</div>
        </div>
        {option.risky && <StatusPill muted>Без запасу на невизначеність</StatusPill>}
      </div>
      <dl className="mt-4 grid grid-cols-[1.25fr_1fr_1fr] gap-3 text-[13px]">
        <div><dt className="text-dim">У дорозі</dt><dd className="num mt-0.5 whitespace-nowrap text-[18px] font-bold" data-testid={`text-${testId}-time`}>{hm(option.totalMinutes)}</dd><dd className="text-dim">заряджання {fmt(option.chargeMinutes, 0)} хв{option.waitMinutes > 0.5 ? `, черги ${fmt(option.waitMinutes, 0)} хв` : ""}</dd></div>
        <div><dt className="text-dim">Зупинки</dt><dd className="num mt-0.5 text-[19px] font-bold">{stopsCount(option)}</dd><dd className="text-dim">{fmt(option.km, 0)} км{option.climbM > 0 ? `, підйоми ${fmt(option.climbM, 0)} м` : ""}</dd></div>
        <div><dt className="text-dim">Найменший заряд</dt><dd className={`num mt-0.5 text-[19px] font-bold ${stranded || below ? "text-[hsl(var(--destructive))]" : ""}`} data-testid={`text-${testId}-min-soc`}>{stranded ? "0 %" : `${fmt(option.minSocPct, 0)} %`}</dd><dd className="text-dim">{option.ownMinSocPct !== undefined ? "за вашим споживанням" : "за прогнозом EVPredict"}</dd>
          {option.ownMinSocPct !== undefined && <dd className="mt-1 text-dim" data-testid={`text-${testId}-own-min-soc`}>сам планувальник очікував {fmt(option.ownMinSocPct, 0)} %</dd>}</div>
      </dl>
      {(stranded || below) && (
        <div className="mt-3 flex items-start gap-2 rounded-r-md border-l-[3px] border-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/.07)] px-3 py-2.5 text-[13px] text-[hsl(var(--destructive))]" data-testid={`text-${testId}-warning`}>
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          {stranded ? "З цим автомобілем, погодою і вашим стилем водіння батарея, за прогнозом, розрядиться на одній з ділянок." : `Заряд, за прогнозом, опуститься нижче вашого резерву ${fmt(reservePct, 0)} %.`}
        </div>
      )}
      <ol className="mt-5 border-l-2 border-[hsl(var(--border))] pl-0">
        {option.stops.map((st) => {
          const n = st.kind === "station" ? ++station : 0;
          return (
            <li key={st.nodeId + st.kmFromStart} className="relative grid grid-cols-[64px_1fr] gap-3 pb-4 pl-5 text-[13.5px] last:pb-0">
              <span className={`absolute -left-[9px] top-0.5 flex h-4 w-4 items-center justify-center rounded-[4px] text-[10px] font-bold ${st.kind === "station" ? (highlight ? "bg-[hsl(var(--primary))] text-white" : "bg-[hsl(var(--muted-foreground))] text-[hsl(var(--background))]") : "border-2 border-[hsl(var(--foreground))] bg-[hsl(var(--card))]"}`}>{n || ""}</span>
              <span className="num text-dim">{fmt(st.kmFromStart, 0)} км</span>
              <span>
                <span className="font-semibold">{st.kind === "station" ? (st.title || "Зарядна станція") : st.kind === "origin" ? "Старт" : st.kind === "via" ? `Через: ${st.title || "проміжна точка"}` : "Прибуття"}</span>
                {st.kind === "station" && (st.own
                  ? <span className="text-dim" data-testid="text-own-stop">, моя точка, {fmt(st.maxKw ?? 0, 1)} кВт {st.ac ? "AC" : "DC"}</span>
                  : <span className="text-dim">, {st.town}, {fmt(st.maxKw ?? 0, 0)} кВт</span>)}
                <span className="block text-dim">
                  {st.kind === "origin" ? `виїзд з ${fmt(st.socArrivePct, 0)} %` : `прибуття з ${st.socArrivePct < 0 ? "0" : fmt(st.socArrivePct, 0)} %`}
                  {st.chargeToPct !== undefined && <>, зарядити до <b className="font-semibold text-[hsl(var(--foreground))]">{fmt(st.chargeToPct, 0)}&nbsp;%</b> за {fmt(st.chargeMinutes ?? 0, 0)} хв</>}
                </span>
                {st.kind === "station" && !st.own && st.evses && (
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12.5px] text-dim" data-testid="text-stop-status">
                    <PlaceStatus evses={st.evses} noData={live} />
                    {st.state && <span data-testid="text-stop-state">станція {({ free: "вільна", busy: "зайнята", down: "не працює", unknown: "без даних" } as const)[st.state]}</span>}
                  </span>
                )}
                {st.waitMinutes !== undefined && st.loadPct !== undefined && (
                  <span className={`block ${st.waitMinutes >= 15 ? "font-medium text-[hsl(var(--warn))]" : "text-dim"}`} data-testid="text-stop-wait">
                    черга ≈ {fmt(st.waitMinutes, 0)} хв, місце зайняте {fmt(st.loadPct, 0)} % часу, {st.places} {plural(st.places ?? 1, ["місце", "місця", "місць"])}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </Surface>
  );
}

export function RoutePlannerPage() {
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary } = usePersonalization(vehicle, trips);
  const [meta, setMeta] = useState<CitiesResponse | null>(null);
  const url = new URLSearchParams(window.location.search);
  const [fromId, setFromId] = useKept("routes.from", "", url.get("from") || undefined);
  const [toId, setToId] = useKept("routes.to", "", url.get("to") || undefined);
  // "point" in a select means a point picked on the map
  const [fromPt, setFromPt] = useKept<MapPoint | null>("routes.fromPt", null);
  const [toPt, setToPt] = useKept<MapPoint | null>("routes.toPt", null);
  // waypoints in order: a city of the list or a point on the map
  const [via, setVia] = useKept<{ key: number; id: string; pt: MapPoint | null }[]>("routes.via", []);
  const setViaAt = (key: number, patch: Partial<{ id: string; pt: MapPoint | null }>) => setVia((v) => v.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const [temp, setTemp] = useKept("routes.temp", "");
  const [useWeather, setUseWeather] = useKept("routes.useWeather", true);
  const [departure, setDeparture] = useKept("routes.departure", nextHourLocal);
  const [socStart, setSocStart] = useKept("routes.socStart", "90");
  const [reserve, setReserve] = useKept("routes.reserve", String(num("arriveReserveDefaultPct")));
  const [usePersonal, setUsePersonal] = useKept("routes.usePersonal", true);
  const [queueLoad, setQueueLoad] = useKept<"none" | "low" | "high" | "very-high">("routes.queueLoad", "none");
  const [outagePct, setOutagePct] = useKept("routes.outagePct", 0);
  const [highwayKmh, setHighwayKmh] = useKept<number | undefined>("routes.highwayKmh", undefined);
  const [fewerStops, setFewerStops] = useKept("routes.fewerStops", false);
  const dataMode = useDataMode();
  const [reco, setReco] = useKept<(RouteRecommendations & { forKey?: string }) | null>("routes.reco", null);
  const [recoLoading, setRecoLoading] = useState(false);
  const [plan, setPlan] = useKept<PlanResponse | null>("routes.plan", null);
  // the request the shown plan was built for: coming back to the page does not rebuild the same plan
  const [planKey, setPlanKey] = useKept("routes.planKey", "");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState<SavedPlan[]>([]);
  const [saveState, setSaveState] = useState<"" | "saving" | "saved">("");

  const loadSaved = useCallback(() => { apiFetch<SavedPlan[]>("/me/routes").then(setSaved).catch(() => undefined); }, []);
  useEffect(() => {
    apiFetch<CitiesResponse>("/route/cities").then(setMeta).catch((e: Error) => setError(e.message));
    loadSaved();
  }, [loadSaved]);

  const roadFactorsOk = !!summary && summary.reliableTrips >= num("safetyMinTrips");
  const viaPoints = useMemo(() => via.flatMap((x) => {
    if (x.id === "point") return x.pt ? [{ ...x.pt, name: x.pt.name ?? "Точка на карті" }] : [];
    const c = meta?.cities.find((m) => m.id === x.id);
    return c ? [{ lat: c.lat, lon: c.lon, name: c.name }] : [];
  }), [via, meta]);
  const request = useMemo(() => {
    if (!vehicle || (!useWeather && temp === "")) return null;
    const dep = new Date(departure);
    return {
      vehicleId: vehicle.vehicleId, sohPct: vehicle.sohPct, fromId: fromId === "point" ? "here" : fromId, toId: toId === "point" ? "point-to" : toId,
      ...(fromId === "point" && fromPt ? { fromPoint: { ...fromPt, name: fromPt.name ?? "Точка на карті" } } : {}),
      ...(toId === "point" && toPt ? { toPoint: toPt } : {}),
      ...(viaPoints.length ? { via: viaPoints } : {}),
      socStartPct: Number(socStart), reservePct: Number(reserve),
      tempC: temp !== "" ? Number(temp) : undefined, useWeather, departure: Number.isNaN(dep.getTime()) ? undefined : dep.toISOString(),
      // the hybrid model only when it was more accurate on this driver's trips; its own k and margin
      ...(usePersonal && summary?.hybrid?.active
        ? { hybrid: true, personalFactor: summary.hybrid.personalFactor, safetyFactor: safetyFromHistory(summary.hybrid.personalFactor, summary.hybrid.ratios) }
        : { personalFactor: usePersonal && summary ? summary.personalFactor : 1,
            roadFactors: usePersonal && roadFactorsOk ? summary!.roadFactors : undefined,
            safetyFactor: usePersonal && summary ? safetyFromHistory(summary.personalFactor, summary.ratios) : undefined }),
      queueLoad, outagePct, highwayKmh, fewerStops, dataMode,
    };
  }, [vehicle, fromId, toId, socStart, reserve, temp, useWeather, departure, usePersonal, summary, roadFactorsOk, queueLoad, outagePct, highwayKmh, fewerStops, dataMode, fromPt, toPt, viaPoints]);

  // weather is fetched by the browser; without it the server tries itself
  const withWeather = useCallback(async <T extends { useWeather: boolean; fromId: string; toId: string; departure?: string; fromPoint?: MapPoint; toPoint?: MapPoint }>(r: T) => {
    const a = r.fromPoint ?? meta?.cities.find((c) => c.id === r.fromId), b = r.toPoint ?? meta?.cities.find((c) => c.id === r.toId);
    if (!r.useWeather || !a || !b) return r;
    const weather = await tripWeather(a, b, r.departure ? new Date(r.departure) : new Date());
    return weather ? { ...r, weather } : r;
  }, [meta]);

  useEffect(() => {
    if (!request) return;
    setSaveState("");
    if (!fromId || !toId) { setPlan(null); setError(""); return; }   // nothing chosen yet
    if ((fromId === "point" && !fromPt) || (toId === "point" && !toPt) || via.some((x) => x.id === "point" && !x.pt)) { setPlan(null); setError("Позначте точку на карті."); return; }
    if (fromId !== "point" && fromId === toId) { setPlan(null); setError("Оберіть два різні міста."); return; }
    const key = JSON.stringify(request);
    if (plan && key === planKey) return;
    let stale = false;
    const timer = setTimeout(() => {
      setLoading(true);
      withWeather(request)
        .then((json) => apiFetch<PlanResponse>("/route/plan", { json }))
        .then((p) => {
          if (stale) return;
          setPlan(p); setPlanKey(key); setError("");
          // the server got no road geometry: draw the line from the browser
          if (!p.road) void Promise.all([p.evpredict, p.baseline].map((o) => (o.found && !o.geometry?.length ? roadLine(o.path ?? o.stops) : Promise.resolve(null))))
            .then(([ev, base]) => {
              if (stale || (!ev && !base)) return;
              setPlan({ ...p, lineFromBrowser: true, evpredict: ev ? { ...p.evpredict, geometry: ev } : p.evpredict, baseline: base ? { ...p.baseline, geometry: base } : p.baseline });
            });
        })
        .catch((e: Error) => { if (!stale) { setPlan(null); setError(e.message); } })
        .finally(() => { if (!stale) setLoading(false); });
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [request, withWeather, fromId, toId, fromPt, toPt, via]);

  // recommendations after the plan: the same request with one input changed
  useEffect(() => {
    if (!request || !plan) { setReco(null); return; }
    if (reco && reco.forKey === planKey) return;
    const key = planKey;
    let stale = false;
    setRecoLoading(true);
    withWeather(request)
      .then((json) => apiFetch<RouteRecommendations>("/route/recommendations", { json }))
      .then((r) => { if (!stale) setReco({ ...r, forKey: key }); })
      .catch(() => { if (!stale) setReco(null); })
      .finally(() => { if (!stale) setRecoLoading(false); });
    return () => { stale = true; };
  }, [plan]); // eslint-disable-line react-hooks/exhaustive-deps

  const applyRecommendation = (r: RouteRecommendation) => {
    if (r.id === "start-soc") setSocStart(String(r.value));
    else if (r.id === "route-speed") setHighwayKmh(r.value);
    else {
      const d = new Date(departure);
      d.setHours(d.getHours() + r.value);
      const pad = (n: number) => String(n).padStart(2, "0");
      setDeparture(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }
  };

  // the plan on screen is for other inputs (a new one is being built): it cannot be started or saved
  const planStale = loading || !request || planKey !== JSON.stringify(request);
  const [, navigate] = useLocation();
  const startTrip = async (demo = false) => {
    if (!request || !plan || planStale) return;
    setActiveTrip({ body: await withWeather(request), plan, startedAt: new Date().toISOString(), replans: 0, log: [], demo, origin: plan.from.name });
    navigate("/drive");
  };

  const savePlan = async () => {
    if (!request) return;
    setSaveState("saving");
    try { await apiFetch("/me/routes", { json: await withWeather(request) }); setSaveState("saved"); loadSaved(); }
    catch (e) { setSaveState(""); setError((e as Error).message); }
  };

  const cityName = (id: string) => meta?.cities.find((c) => c.id === id)?.name ?? id;
  const header = (
    <PageHeader title="Маршрути із заряджанням" description="Зарядні зупинки між містами України для вашого авто."
      action={meta ? <div className="text-[13px] text-dim lg:text-right">Станцій у реєстрі Open Charge Map: <span className="num font-semibold text-[hsl(var(--foreground))]">{meta.stations}</span><br className="hidden lg:block" /> знімок від {day(meta.snapshot)}</div> : undefined} />
  );

  if (!vehicle) {
    return (
      <div className="animate-enter">
        {header}
        <Surface><EmptyState icon={CarFront} title="Автомобіль не обрано" detail="Маршрут залежить від ємності батареї, роз'ємів і потужності заряджання вашого автомобіля."
          action={<Link href="/vehicle" className="action-secondary">Обрати автомобіль</Link>} /></Surface>
      </div>
    );
  }

  const cities = [...(meta?.cities ?? []).map((c) => ({ value: c.id, label: c.name })), { value: "point", label: "Адреса або точка на карті…" }];
  const cityDots = useMemo(() => meta?.cities ?? [], [meta]);
  const ev = plan?.evpredict, bl = plan?.baseline;
  const reserveNum = Number(reserve);

  return (
    <div className="animate-enter">
      {header}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[360px_1fr]">
        {/* on a phone the plan comes right after the form, saved plans go last */}
        <div className="contents xl:block xl:space-y-6">
          <Surface className="order-1 p-5 xl:order-none">
            <div className="mb-6 flex items-center justify-between gap-3 border-b border-[hsl(var(--border))] pb-4">
              <div className="flex items-center gap-2 text-[14px] font-semibold"><CarFront size={16} className="text-[hsl(var(--primary))]" />{vehicle.label}</div>
              <Link href="/vehicle" className="text-[13px] font-medium text-[hsl(var(--primary))] hover:underline">SoH {fmt(vehicle.sohPct, 0)} %, змінити</Link>
            </div>
            <h2 className="mb-3 text-[14.5px] font-semibold">Поїздка</h2>
            <div className="grid grid-cols-2 gap-3">
              <SelectField id="from" label="Звідки" value={fromId} onChange={setFromId}><option value="" disabled>Оберіть…</option>{cities.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</SelectField>
              <SelectField id="to" label="Куди" value={toId} onChange={setToId}><option value="" disabled>Оберіть…</option>{cities.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</SelectField>
            </div>
            {fromId === "point" && <PointPicker id="map-pick-from" label="Звідки" value={fromPt} onChange={setFromPt} cities={cityDots} />}
            {toId === "point" && <PointPicker id="map-pick-to" label="Куди" value={toPt} onChange={setToPt} cities={cityDots} />}
            {via.map((x, i) => (
              <div key={x.key} className="mt-3" data-testid={`row-via-${i}`}>
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <SelectField id={`via-${i}`} label={`Через (${i + 1})`} value={x.id} onChange={(v) => setViaAt(x.key, { id: v })}>{cities.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</SelectField>
                  </div>
                  <button type="button" data-testid={`button-remove-via-${i}`} onClick={() => setVia((v) => v.filter((y) => y.key !== x.key))}
                    className="h-11 rounded-md border border-[hsl(var(--border))] px-3 text-[13px] font-medium hover:bg-[hsl(var(--muted))]">Прибрати</button>
                </div>
                {x.id === "point" && <PointPicker id={`map-pick-via-${i}`} label={`Через (${i + 1})`} value={x.pt} onChange={(p) => setViaAt(x.key, { pt: p })} cities={cityDots} />}
              </div>
            ))}
            {via.length < 3 && (
              <button type="button" data-testid="button-add-via" onClick={() => setVia((v) => [...v, { key: Date.now(), id: "point", pt: null }])}
                className="mt-2 text-[13px] font-medium text-[hsl(var(--primary))] hover:underline">+ Додати проміжну точку</button>
            )}
            <label className="mt-3 block">
              <span className="label">Час виїзду</span>
              <input type="datetime-local" data-testid="input-route-departure" value={departure} onChange={(e) => setDeparture(e.target.value)} className="field" />
            </label>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <NumberInput id="route-soc" label="Заряд на старті" unit="%" value={socStart} onChange={setSocStart} />
              <NumberInput id="route-reserve" label="Резерв" unit="%" value={reserve} onChange={setReserve} />
            </div>
            <fieldset className="mt-3">
              <legend className="label">Що важливіше</legend>
              <div className="grid grid-cols-2 gap-1 rounded-md bg-[hsl(var(--muted))] p-1" role="radiogroup">
                {([[false, "Швидше доїхати"], [true, "Менше зупинок"]] as const).map(([v, label]) => (
                  <button key={label} type="button" role="radio" aria-checked={fewerStops === v} data-testid={v ? "button-fewer-stops" : "button-fastest"}
                    onClick={() => setFewerStops(v)}
                    className={`rounded-[5px] px-2 py-2 text-[13px] font-medium transition-colors ${fewerStops === v ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-sm" : "text-dim hover:text-[hsl(var(--foreground))]"}`}>
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>
            <label className="mt-4 flex cursor-pointer items-start gap-3">
              <input type="checkbox" checked={useWeather} onChange={(e) => setUseWeather(e.target.checked)} data-testid="checkbox-route-weather" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" />
              <span>
                <span className="block text-[13.5px] font-medium">Погода за прогнозом</span>
                <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-dim">Температура і вітер на час виїзду і прибуття (Open-Meteo).</span>
              </span>
            </label>
            {(!useWeather || (plan?.conditions.weatherRequested && !plan.conditions.weatherAvailable) || error.toLowerCase().includes("прогноз")) && (
              <div className="mt-3"><NumberInput id="route-temp" label={useWeather ? "Температура, якщо прогноз недоступний" : "Температура повітря"} unit="°C" value={temp} onChange={setTemp} /></div>
            )}
            <label className="mt-3 flex cursor-pointer items-start gap-3">
              <input type="checkbox" checked={usePersonal} onChange={(e) => setUsePersonal(e.target.checked)} data-testid="checkbox-route-personal" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" />
              <span>
                <span className="block text-[13.5px] font-medium">Враховувати мою історію поїздок</span>
                <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-dim">
                  {summary ? `k = ${fmt(summary.personalFactor, 3)} за ${summary.trips} ${plural(summary.trips, ["поїздкою", "поїздками", "поїздками"])}${roadFactorsOk ? ", окремо за типами доріг" : ""}.` : "Поїздок ще немає, тому використовується споживання за моделлю."}
                </span>
              </span>
            </label>

            <h2 className="mb-3 mt-6 border-t border-[hsl(var(--border))] pt-5 text-[14.5px] font-semibold">Стан станцій</h2>
            <SelectField id="queue-load" label="Завантаженість" value={queueLoad} onChange={(v) => setQueueLoad(v as typeof queueLoad)}>
              <option value="none">Без черг</option>
              <option value="low">Низька, {fmt(list("queueLoadLevels")[0] * 100, 1)} % часу</option>
              <option value="high">Висока, {fmt(list("queueLoadLevels")[1] * 100, 1)} % часу</option>
              <option value="very-high">Дуже висока, {fmt(list("queueLoadLevels")[2] * 100, 1)} % часу</option>
            </SelectField>
            <label className="mt-3 block">
              <span className="label flex justify-between"><span>Станції не працюють</span><span className="num font-semibold text-[hsl(var(--foreground))]">{outagePct} % станцій</span></span>
              <input type="range" min={0} max={80} step={10} value={outagePct} onChange={(e) => setOutagePct(Number(e.target.value))}
                data-testid="input-route-outage" className="w-full accent-[hsl(var(--primary))]" />
            </label>
          </Surface>


          <section className="order-3 xl:order-none">
            <h2 className="mb-3 text-[17px] font-semibold">Збережені плани</h2>
            {saved.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[hsl(var(--border))] px-4 py-4 text-[13.5px] text-dim" data-testid="text-saved-empty">Збережених планів ще немає.</div>
            ) : (
              <ul className="space-y-2" data-testid="list-saved-routes">
                {saved.map((p) => (
                  <li key={p.id} className="sign px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="display text-[16px] font-bold">{cityName(p.toCity)}</span>
                      <span className="num text-[16px] font-bold">{fmt(p.km, 0)}</span>
                    </div>
                    <div className="mt-0.5 flex justify-between gap-3 text-[12.5px] text-white/90">
                      <span>з міста {cityName(p.fromCity)}, {day(p.createdAt)}, {signed(p.tempC, 0)} °C</span>
                      <span className="num">{hm(p.totalMinutes)}, {fmt(p.arriveSocPct, 0)} %</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="order-2 min-w-0 space-y-6 xl:order-none">
          {error && <div className="rounded-r-md border-l-[3px] border-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/.07)] px-4 py-3 text-[14px] text-[hsl(var(--destructive))]" data-testid="text-route-error">{error}</div>}
          {!plan && !error && <Surface><EmptyState icon={RouteIcon} title={loading ? "Будуємо план" : !fromId || !toId ? "Куди їдемо?" : "Маршруту ще немає"}
            detail={!fromId || !toId ? "Оберіть, звідки і куди ви їдете: місто зі списку, адресу або точку на карті. План з'явиться одразу." : "План оновлюється автоматично, щойно ви змінюєте поїздку."} /></Surface>}
          {plan && !plan.dcCapable && (
            <Notice tone="warn" testId="text-route-no-dc">
              {plan.ownStations
                ? "Авто без швидкого DC-заряджання: у дорозі використовуються лише ваші AC-точки."
                : "Авто без швидкого DC-заряджання: можлива лише пряма поїздка або ваші власні точки заряду."}
            </Notice>
          )}
          {plan && ev && bl && (
            <>
              {ev.found && (
                <div className={`sign px-6 py-5 transition-opacity ${loading ? "opacity-80" : ""}`}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <div className="text-[13.5px] text-white/90">{plan.from.name}</div>
                      <div className="display flex items-center gap-2 text-[30px] font-bold leading-tight md:text-[36px]">
                        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true" className="shrink-0"><path d="M4 12h13M12 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
                        {plan.to.name}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="display num text-[30px] font-bold leading-tight md:text-[36px]">{fmt(ev.km, 0)} <span className="text-[18px] font-semibold">км</span></div>
                      <div className="num text-[13.5px] text-white/90">{hm(ev.totalMinutes)} у дорозі</div>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-col gap-3 border-t border-white/25 pt-4 sm:flex-row sm:items-center sm:justify-between">
                    <p data-testid="text-route-summary" className="text-[14px] leading-[1.5]">
                      <b>{`${stopsCount(ev)} ${stopsWord(stopsCount(ev))}, прибуття з ${fmt(ev.arriveSocPct, 0)} %. `}</b>
                      <span className="text-white/90">
                        {bl.found
                          ? bl.minSocPct < 0
                            ? `Простий план ${ev.totalMinutes >= bl.totalMinutes ? "коротший" : "довший"} на ${fmt(Math.abs(ev.totalMinutes - bl.totalMinutes), 0)} хв, але за вашим споживанням заряду на нього не вистачить.`
                            : bl.minSocPct < reserveNum
                              ? `Простий план ${ev.totalMinutes >= bl.totalMinutes ? "коротший" : "довший"} на ${fmt(Math.abs(ev.totalMinutes - bl.totalMinutes), 0)} хв, але за вашим споживанням заряд у ньому падає до ${fmt(bl.minSocPct, 0)} %, нижче резерву.`
                              : `Різниця з простим планом: ${ev.totalMinutes >= bl.totalMinutes ? "+" : "−"}${fmt(Math.abs(ev.totalMinutes - bl.totalMinutes), 0)} хв.`
                          : "Простий планувальник плану не знайшов."}
                      </span>
                    </p>
                    <div className="flex flex-wrap gap-2 md:shrink-0">
                    <button type="button" className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-white/70 px-4 py-2.5 text-[13.5px] font-semibold text-white transition-transform active:scale-[.98] disabled:opacity-60" data-testid="button-start-trip" disabled={planStale} onClick={() => void startTrip(false)}>
                      <Navigation size={16} />Почати поїздку
                    </button>
                    <button type="button" className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md border border-white/70 px-4 py-2.5 text-[13.5px] font-semibold text-white transition-transform active:scale-[.98] disabled:opacity-60" data-testid="button-demo-trip" disabled={planStale} onClick={() => void startTrip(true)}>
                      <PlayCircle size={16} />Програти поїздку
                    </button>
                    <button type="button" className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-white px-4 py-2.5 text-[13.5px] font-semibold text-[#0f5bb5] transition-transform active:scale-[.98] disabled:opacity-70" data-testid="button-save-route" disabled={saveState !== "" || planStale} onClick={() => void savePlan()}>
                      {saveState === "saved" ? <CheckCircle2 size={16} /> : <Save size={16} />}{saveState === "saved" ? "Збережено" : saveState === "saving" ? "Зберігаємо" : "Зберегти план"}
                    </button>
                    </div>
                  </div>
                </div>
              )}

              {ev.found && (
                <Surface className="p-5">
                  <div className="mb-6 flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-[17px] font-semibold">Заряд у дорозі</h2>
                    <div className="flex flex-wrap gap-4 text-[12.5px] text-dim">
                      <span className="flex items-center gap-1.5"><span className="inline-block h-0.5 w-5 bg-[hsl(var(--primary))]" />EVPredict</span>
                      {bl.found && <span className="flex items-center gap-1.5"><span className="inline-block h-0 w-5 border-t-2 border-dashed border-[hsl(var(--muted-foreground))]" />Простий план за вашим споживанням</span>}
                    </div>
                  </div>
                  <ChargeProfile ev={ev} baseline={bl} reservePct={reserveNum} />
                </Surface>
              )}

              <Surface className="overflow-hidden">
                <RouteMap plan={plan} reservePct={reserveNum} />
                <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-[hsl(var(--border))] px-4 py-3 text-[12.5px] text-dim">
                  {!plan.road && <span className="w-full text-[hsl(var(--destructive))]" data-testid="text-no-roads">{plan.lineFromBrowser ? "Сервіс доріг не відповів серверу, тому відстані між зупинками оцінено, а лінію дорогами побудовано в браузері." : "Сервіс доріг зараз не відповів, тому лінія між зупинками пряма, а відстані оцінено. Побудуйте план ще раз за хвилину."}</span>}
                  <SocLegend reservePct={reserveNum} />
                  <span className="flex items-center gap-1.5"><span className="inline-block h-0 w-5 border-t-2 border-dashed border-[hsl(var(--muted-foreground))]" />Простий планувальник</span>
                  <span className="flex items-center gap-1.5"><BatteryCharging size={13} />{plan.stationsInCorridor} сумісних {plan.ownStations ? "станцій і власних точок" : "DC-станцій"} у смузі {plan.corridorKm} км від {plan.road ? "дороги" : "прямої"}</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-[#2f9e64]" />вільна<span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-[#e8890c]" />зайнята<span className="ml-1.5 inline-block h-2 w-2 rounded-full bg-[#e5484d]" />не працює{plan.statusSource?.mode === "live"
                    ? <span className="ml-1" data-testid="tag-route-live">{plan.statusSource.liveConfigured ? `статус від оператора для ${plan.statusSource.stationsWithData} з ${plan.statusSource.stations} станцій, решта без даних` : "реальне джерело статусу не підключене, статус невідомий"}</span>
                    : <span className="ml-1 rounded bg-[hsl(var(--accent)/.3)] px-1.5 py-0.5 font-medium text-[hsl(var(--foreground))]" data-testid="tag-route-simulation">статус – симуляція</span>}</span>
                  {plan.corridorStations.some((c) => c.own) && <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rotate-45 bg-[hsl(var(--accent))]" />мої точки заряду</span>}
                  <span className="flex items-center gap-1.5"><Clock size={13} />час заряджання враховує {num("connectMinutes")} хв на підключення</span>
                </div>
              </Surface>

              <RouteRecommendationsCard data={reco} loading={recoLoading} onApply={applyRecommendation} />
              {highwayKmh !== undefined && (
                <Notice testId="text-route-speed">
                  План розраховано для {highwayKmh} км/год на трасі. <button type="button" className="font-medium text-[hsl(var(--primary))] hover:underline" onClick={() => setHighwayKmh(undefined)}>Повернути {num("edgeSpeedHighway")} км/год</button>
                </Notice>
              )}

              {(!usePersonal || !roadFactorsOk) && (
                <Notice testId="cold-start-note">
                  Поки у вас менше {num("safetyMinTrips")} надійних поїздок, план закладає, що споживання може бути на {fmt((num("safetyDefault") - 1) * 100, 0)} % вищим за модельне (запас σ = {fmt(num("safetyDefault"), 2)}). Тому зупинок може бути більше; з вашою історією запас зменшиться.
                </Notice>
              )}

              <div className="grid gap-6 lg:grid-cols-2">
                <OptionCard title="EVPredict" subtitle={`Персональне споживання, статус станцій, запас σ = ${fmt(plan.safetyFactor, 2)}`} option={ev} highlight reservePct={reserveNum} testId="evpredict" live={plan.statusSource?.mode === "live"} />
                <OptionCard title="Простий планувальник" subtitle={`Алгоритм Дейкстри, постійне споживання на ${num("baselineSpeed")} км/год за температури поїздки, заряджання до ${fmt(num("baselineChargeTo") * 100, 0)} %${bl?.found && bl.chargeLimitPct ? `; на цьому маршруті цього не вистачає, тому до ${fmt(bl.chargeLimitPct, 0)} %` : ""}`} option={bl} reservePct={reserveNum} testId="baseline" live={plan.statusSource?.mode === "live"} />
              </div>

              <Surface className="p-5 text-[13.5px] leading-[1.55]" data-testid="text-route-conditions">
                <h2 className="mb-3 text-[17px] font-semibold">Умови розрахунку</h2>
                <ul className="space-y-2.5">
                  <li className="flex gap-3">
                    <Thermometer size={17} className="mt-0.5 shrink-0 text-dim" />
                    {plan.conditions.weather ? (
                      <div>
                        {plan.from.name}: {signed(plan.conditions.weather.from.tempC, 0)} °C, вітер {fmt(plan.conditions.weather.from.windMs, 0)} м/с {windFrom(plan.conditions.weather.from.windFromDeg)} ({dayTime(plan.conditions.weather.from.time)}).{" "}
                        {plan.to.name}: {signed(plan.conditions.weather.to.tempC, 0)} °C, вітер {fmt(plan.conditions.weather.to.windMs, 0)} м/с {windFrom(plan.conditions.weather.to.windFromDeg)} ({dayTime(plan.conditions.weather.to.time)}).
                        <span className="block text-dim">У розрахунку: {signed(plan.conditions.tempC, 1)} °C, {plan.conditions.headWindMs >= 0 ? "зустрічний" : "попутний"} вітер {fmt(Math.abs(plan.conditions.headWindMs), 1)} м/с уздовж напрямку руху.</span>
                      </div>
                    ) : (
                      <div>{plan.conditions.weatherRequested ? "Прогноз погоди недоступний, використано вказану температуру" : "Температура задана вручну"}: {signed(plan.conditions.tempC, 1)} °C, без урахування вітру.</div>
                    )}
                  </li>
                  <li className="flex gap-3">
                    <Mountain size={17} className="mt-0.5 shrink-0 text-dim" />
                    <div>
                      {plan.conditions.relief && plan.conditions.fromElevM !== null && plan.conditions.toElevM !== null
                        ? `Рельєф: ${plan.from.name} ${fmt(plan.conditions.fromElevM, 0)} м, ${plan.to.name} ${fmt(plan.conditions.toElevM, 0)} м над рівнем моря.`
                        : "Рельєф не враховано, ділянки розраховано як рівні."}
                    </div>
                  </li>
                  <li className="flex gap-3">
                    <RouteIcon size={17} className="mt-0.5 shrink-0 text-dim" />
                    <div data-testid="text-roads">
                      {plan.roads.used
                        ? `Дороги: ${fmt(plan.roads.roadKm ?? 0, 0)} км по дорозі між містами (по прямій ${fmt(plan.roads.straightKm, 0)} км).`
                        : `Маршрутизатор доріг недоступний: відстані оцінено як пряма × ${fmt(num("circuity"), 2)}, лінії на карті – прямі між зупинками.`}
                    </div>
                  </li>
                  {plan.queue && (
                    <li className="flex gap-3">
                      <PlugZap size={17} className="mt-0.5 shrink-0 text-dim" />
                      <div data-testid="text-route-queue">
                        Черги: {plan.queue.load > 0 ? `місце зайняте в середньому ${fmt(plan.queue.load * 100, 1)} % часу` : "без черг"}{plan.queue.outagePct > 0 ? `; ${plan.queue.outagePct} % станцій не працює` : ""}. Симуляція, не дані реального часу.
                      </div>
                    </li>
                  )}
                </ul>
                <div className="mt-4 border-t border-[hsl(var(--border))] pt-3 text-[12.5px] text-dim">Дані: погода – Open-Meteo.com; висоти – Copernicus DEM GLO-90 (ESA); дороги – OSRM, OpenStreetMap (ODbL){plan.queue ? "; черги – сесії швидких станцій Великої Британії 2017 (DfT, OGL v3.0)" : ""}.</div>
              </Surface>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
