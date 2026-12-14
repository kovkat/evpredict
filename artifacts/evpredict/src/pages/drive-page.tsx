// En route on a phone: GPS position on the plan, charge against the planned one,
// status of the next stop and a new plan from the current place when needed.
import { AlertTriangle, CheckCircle2, Gauge, LocateFixed, Minus, Navigation, Pause, Play, Plus, RotateCcw, Zap, ZapOff } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { checkDrive, DEFAULT_PARTS, driveAdvice, type DriveAdviceOption, DRIVER_PROFILES, findVehicle, locateOnPlan, num, plannedSocAt, pointAt, simulateLeg, stationIdOf, withStateOfHealth, type EvseStatus, type PlaceState, type RouteOption, type TripRecord } from "@workspace/energy";
import { EmptyState, Notice, PageHeader, Surface } from "@/components/kit";
import { PlaceStatus, SourceTag } from "@/components/place-status";
import { RouteMap, type MapPlan } from "@/components/route-map";
import { apiFetch } from "@/lib/api";
import { setActiveTrip, useActiveTrip } from "@/lib/drive-store";
import { fmt, hm } from "@/lib/format";
import { useOnline } from "@/lib/pwa";
import { saveTrips, useTrips, useVehicle } from "@/lib/storage";

type Fix = { lat: number; lon: number; accuracy: number; at: number };
interface NearbyStation { id: number; evses: EvseStatus[]; places: PlaceState[]; simulated: boolean; source: "simulation" | "operator" | "none"; statusUpdated: string | null; stale?: boolean }

/** Follows the GPS while the page is open */
function usePosition(enabled: boolean) {
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!enabled) return;
    if (!navigator.geolocation) { setError("Телефон або браузер не передає місцезнаходження."); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => { setFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp }); setError(""); },
      (e) => setError(e.code === e.PERMISSION_DENIED ? "Доступ до місцезнаходження заборонено. Дозвольте його в налаштуваннях браузера." : "Не вдалося визначити місцезнаходження."),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enabled]);
  return { fix, error };
}

/** Keeps the screen on while driving, where the browser allows it */
function useWakeLock() {
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
    const take = () => { nav.wakeLock?.request("screen").then((l) => { lock = l; }).catch(() => undefined); };
    take();
    const again = () => { if (document.visibilityState === "visible") take(); };
    document.addEventListener("visibilitychange", again);
    return () => { document.removeEventListener("visibilitychange", again); void lock?.release(); };
  }, []);
}

const ACTION = {
  "replan-soc": { tone: "warn" as const, text: (d: number) => `Заряд на ${fmt(d, 0)} п. п. нижчий за план. Перебудуйте план від поточного місця.` },
  "replan-station": { tone: "warn" as const, text: () => "Наступна зарядна станція зараз не працює. Перебудуйте план від поточного місця." },
  "off-route": { tone: "warn" as const, text: () => "Ви з'їхали з маршруту плану. Перебудуйте план від поточного місця." },
};

/** Replayed trip: the car moves along the plan, the charge falls at the planned rate times
 *  the chosen consumption, stations can be switched off, and the plan is rebuilt automatically */
interface Demo { km: number; soc: number; factor: number; step: number; running: boolean; failed: { id: number; lat: number; lon: number }[];
  leg: { soc: number; km: number }; recorded: TripRecord[];
  hold?: boolean;   // no plan from here: keep the old one without asking again until the next stop   // where the current leg started; legs already driven
  ghosts: RouteOption[]; events: { km: number; text: string; tone?: "warn" | "ok" }[]; totalKm: number; over: boolean }
/** One advice option in words: what to change and what it gives */
const adviceText = (o: DriveAdviceOption, tempC: number, nowPct: number) => {
  const what = [o.speedKmh ? `тримайте не більше ${o.speedKmh} км/год` : "",
    o.cabinShiftC ? `салон на ${o.cabinShiftC} °C ${tempC < num("comfortTemp") ? "прохолодніше" : "тепліше"}` : ""].filter(Boolean).join(" і ");
  return `${what[0].toUpperCase()}${what.slice(1)}: прибуття з ${fmt(Math.max(o.arrivePct, 0), 0)} % замість ${fmt(Math.max(nowPct, 0), 0)} %${o.extraMin >= 0.5 ? `, до зупинки на ${fmt(o.extraMin, 0)} хв довше` : ", без втрати часу"}.`;
};
const stopsText = (n: number) => n === 0 ? "без зупинок" : `${n} ${n % 10 === 1 && n % 100 !== 11 ? "зупинка" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "зупинки" : "зупинок"}`;
const DEMO_STEPS = [[1, "повільно"], [3, "звичайно"], [8, "швидко"]] as const;

export function DrivePage() {
  const trip = useActiveTrip();
  const isDemo = !!trip?.demo;
  // replay: the car is driven with a driver profile (the one of the history, if there is one);
  // each leg is generated by the simulator and then written to the trip history
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const profile = useMemo(() => {
    const seen = new Map<string, number>();
    for (const t of trips) if (t.profile) seen.set(t.profile, (seen.get(t.profile) ?? 0) + 1);
    const top = [...seen].sort((a, b) => b[1] - a[1])[0]?.[0];
    return DRIVER_PROFILES.find((d) => d.id === (top ?? "normal")) ?? DRIVER_PROFILES[1];   // no history: a typical driver
  }, [trip?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const params = useMemo(() => {
    const m = trip ? findVehicle(String(trip.body.vehicleId)) : undefined;
    return m ? withStateOfHealth(m.params, Number(trip!.body.sohPct ?? 100)) : null;
  }, [trip]);
  const ctx = useRef({ profile, params, trips, vehicle }); ctx.current = { profile, params, trips, vehicle };
  /** a driven leg as a trip record: highway, the trip temperature, charge read with 1 % steps */
  const legRecord = (from: { soc: number; km: number }, socEnd: number, kmEnd: number): TripRecord | null => {
    const { profile: d, params: p } = ctx.current;
    const km = kmEnd - from.km;
    if (!p || km < 1) return null;
    const s0 = Math.round(from.soc), s1 = Math.round(socEnd);
    return { id: `drive-${Date.now()}-${Math.round(kmEnd)}`, date: new Date().toISOString(),
      trip: { parts: [{ ...DEFAULT_PARTS.highway, speedKmh: 90, km: Math.round(km * 10) / 10 }], tempC: Number(trip!.body.tempC ?? 10), elevGainM: 0, elevLossM: 0 },
      socStartPct: s0, socEndPct: s1, actualKWh: Math.round(((s0 - s1) / 100) * p.usableKWh * 100) / 100, source: "simulator", profile: d.id };
  };
  const saveDriven = (recs: TripRecord[]) => {
    const { vehicle: v, trips: ts } = ctx.current;
    if (v && v.vehicleId === trip?.body.vehicleId) saveTrips(v.vehicleId, [...ts, ...recs]);
  };
  /** consumption of the next leg relative to the plan */
  const legFactor = (km: number) => {
    const { profile: d, params: p } = ctx.current;
    if (!p || !trip) return 1;
    const g = Math.sqrt(-2 * Math.log(Math.random() || 1e-9)) * Math.cos(2 * Math.PI * Math.random());
    const leg = simulateLeg(p, d, Math.max(km, 1), Number(trip.body.tempC ?? 10), g);
    return leg.trueKWh / (leg.modelKWh * Number(trip.body.personalFactor ?? 1));
  };
  const { fix: gpsFix, error: gpsError } = usePosition(!isDemo);
  const [demo, setDemo] = useState<Demo | null>(null);
  const demoRef = useRef<Demo | null>(null); demoRef.current = demo;
  const online = useOnline();
  useWakeLock();
  const [soc, setSoc] = useState<number | null>(null);
  const [next, setNext] = useState<NearbyStation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const plan: RouteOption | undefined = trip?.plan.evpredict;
  // the replay starts from the planned charge at the start
  useEffect(() => {
    if (isDemo && plan?.found && !demo) setDemo({ km: 0, soc: plan.stops[0].chargeToPct ?? plan.stops[0].socArrivePct, factor: legFactor(plan.stops[1]?.kmFromStart ?? 100), step: 3, running: false,
      leg: { soc: plan.stops[0].chargeToPct ?? plan.stops[0].socArrivePct, km: 0 }, recorded: [],
      failed: [], ghosts: [], events: [{ km: 0, text: `Старт з ${fmt(plan.stops[0].socArrivePct, 0)} %, у плані ${stopsText(plan.stops.length - 2)}.` }], totalKm: 0, over: false });
    if (!isDemo && demo) setDemo(null);
  }, [isDemo, plan?.found]); // eslint-disable-line react-hooks/exhaustive-deps
  const fix: Fix | null = isDemo ? (plan?.found && demo ? { ...pointAt(plan, demo.km), accuracy: 0, at: 0 } : null) : gpsFix;
  const lastLog = trip?.log.at(-1);
  // until the driver enters a reading, the charge is assumed to follow the plan
  const planned = plan?.found && fix ? plannedSocAt(plan, locateOnPlan(plan, fix.lat, fix.lon).km) : undefined;
  const socNow = isDemo && demo ? demo.soc : soc ?? lastLog?.socPct ?? (planned !== undefined ? Math.round(planned) : plan?.stops[0]?.socArrivePct ?? 0);
  // in the replay a station switched off by the user reports all places out of order
  const demoNextStatus = (st?: { nodeId: string }): EvseStatus[] | undefined =>
    st && demo?.failed.some((f) => f.id === stationIdOf(st.nodeId)) ? ["OUTOFORDER"] : undefined;
  const check = useMemo(() => {
    if (!(plan?.found && plan.stops.length > 1 && fix)) return null;
    if (!isDemo) return checkDrive(plan, fix, socNow, next?.evses);
    const c0 = checkDrive(plan, fix, socNow);
    return checkDrive(plan, fix, socNow, demoNextStatus(c0.next));
  }, [plan, fix, socNow, next, isDemo, demo?.failed]); // eslint-disable-line react-hooks/exhaustive-deps

  // replay: move the car, spend charge, charge at stops
  useEffect(() => {
    if (!isDemo || !demo?.running || busy || !plan?.found) return;
    const t = setInterval(() => {
      const d = demoRef.current;
      if (!d || !d.running) return;
      const st = plan.stops, i = st.findIndex((x) => x.kind !== "origin" && x.kmFromStart > d.km + 1e-6);
      if (i < 0) return;
      const nx = st[i], pv = st[i - 1], dep = pv.chargeToPct ?? pv.socArrivePct;
      const leg = Math.max(nx.kmFromStart - pv.kmFromStart, 1e-6), perKm = (dep - nx.socArrivePct) / leg;
      const km = Math.min(d.km + d.step, nx.kmFromStart), dk = km - d.km;
      let soc = d.soc - perKm * dk * d.factor, running = true, over = false;
      const events = [...d.events], total = d.totalKm + dk;
      let leg2 = d.leg, recorded = d.recorded;
      const arrived = soc <= 0 || km >= nx.kmFromStart - 1e-6;
      if (arrived) {
        // the leg just driven goes to the trip history like any other trip
        const rec = legRecord(d.leg, Math.max(soc, 0), total);
        if (rec) recorded = [...recorded, rec];
      }
      if (soc <= 0) { soc = 0; running = false; over = true; events.push({ km: total, tone: "warn", text: "Заряд закінчився: автомобіль зупинився." }); }
      else if (km >= nx.kmFromStart - 1e-6) {
        if (nx.kind === "destination") { running = false; over = true; events.push({ km: total, tone: "ok", text: `Прибуття до ${trip!.plan.to.name} з ${fmt(soc, 0)} %.` }); }
        else if (nx.kind === "via") events.push({ km: total, text: `Проміжна точка: ${nx.title || "без назви"}, заряд ${fmt(soc, 0)} %.` });
        else {
          const to = Math.max(soc, nx.chargeToPct ?? soc);
          events.push({ km: total, text: `Зарядка: ${nx.own ? "моя точка" : nx.title || "станція"}${nx.town ? `, ${nx.town}` : ""}, ${fmt(soc, 0)} → ${fmt(to, 0)} %, ${fmt(nx.chargeMinutes ?? 0, 0)} хв.` });
          soc = to;
        }
      }
      // a new leg after a stop: the same driver, new road and traffic
      const next = st[i + 1];
      const factor = !over && arrived && next ? legFactor(next.kmFromStart - nx.kmFromStart) : d.factor;
      if (arrived) leg2 = { soc, km: total };
      const hold = arrived ? false : d.hold;
      if (over && recorded.length) {
        saveDriven(recorded);
        events.push({ km: total, text: `У історію поїздок записано ${recorded.length} ${recorded.length === 1 ? "ділянку" : recorded.length < 5 ? "ділянки" : "ділянок"} цієї поїздки.` });
      }
      setDemo({ ...d, km, soc, running, over, events, totalKm: total, factor, leg: leg2, recorded: over ? [] : recorded, hold });
    }, 250);
    return () => clearInterval(t);
  }, [isDemo, demo?.running, busy, plan]); // eslint-disable-line react-hooks/exhaustive-deps

  // advice for the rest of the leg when the charge on arrival falls below the reserve (plus the arrival reserve at a station)
  const advice = useMemo(() => {
    if (!check?.next || check.projectedNextPct === undefined || check.kmToNext === undefined || !params || !trip) return null;
    const targetPct = Number(trip.body.reservePct ?? 10);
    const options = driveAdvice({ vehicle: params, tempC: Number(trip.body.tempC ?? 10), km: check.kmToNext,
      speedKmh: Number(trip.body.highwayKmh ?? num("edgeSpeedHighway")), socNowPct: socNow, projectedPct: check.projectedNextPct, targetPct });
    if (!options.length) return null;
    const best = options.find((o) => o.enough);
    // a change that costs no time is worth showing even when it is not enough alone
    const free = options.find((o) => o !== best && o.extraMin < 0.5 && o.arrivePct > check.projectedNextPct! + 0.5);
    return { best, free, targetPct };
  }, [check?.projectedNextPct, check?.kmToNext, check?.next?.nodeId, params, socNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // replay: rebuild the plan as soon as the check asks for it
  const replanRef = useRef<((reason?: string) => Promise<void>) | null>(null);
  useEffect(() => {
    if (!isDemo || !demo?.running || demo.hold || busy || !check) return;
    if (check.action !== "replan-soc" && check.action !== "replan-station") return;
    const reason = check.action === "replan-soc" ? `Заряд на ${fmt(check.deviationPct, 0)} п. п. нижчий за план` : "Наступна станція не працює";
    setDemo({ ...demo, running: false, events: [...demo.events, { km: demo.totalKm, tone: "warn", text: `${reason}, перебудовуємо план.` }] });
    void replanRef.current?.(reason).then(() => setDemo((d) => (d && !d.over ? { ...d, running: true } : d)));
  }, [check?.action, isDemo, demo?.running, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  // status of the next charging stop
  const nextStop = check?.next;
  useEffect(() => {
    if (isDemo || !nextStop || nextStop.kind !== "station" || nextStop.own || !online) { setNext(null); return; }
    const id = stationIdOf(nextStop.nodeId);
    if (id === undefined) { setNext(null); return; }
    let stale = false;
    apiFetch<{ stations: NearbyStation[] }>(`/stations/nearby?lat=${nextStop.lat}&lon=${nextStop.lon}&radiusKm=1&mode=${trip?.body.dataMode === "live" ? "live" : "simulation"}`)
      .then((r) => { if (!stale) setNext(r.stations.find((s) => s.id === id) ?? null); })
      .catch(() => { if (!stale) setNext(null); });
    return () => { stale = true; };
  }, [nextStop?.nodeId, online]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!trip || !plan) {
    return (
      <div className="animate-enter">
        <PageHeader title="У дорозі" description="Стежить за поїздкою за планом і перебудовує його від поточного місця." />
        <Surface><EmptyState icon={Navigation} title="Поїздку не розпочато" detail="Побудуйте маршрут і натисніть «Почати поїздку». План збережеться на телефоні й відкриється навіть без мережі."
          action={<Link href="/routes" className="action-secondary" data-testid="link-drive-routes">Побудувати маршрут</Link>} /></Surface>
      </div>
    );
  }

  const changeSoc = (v: number) => {
    const c = Math.min(Math.max(Math.round(v), 0), 100);
    if (demo) setDemo({ ...demo, soc: c }); else setSoc(c);
  };
  const record = () => {
    if (!check) return;
    setActiveTrip({ ...trip, log: [...trip.log, { at: new Date().toISOString(), km: check.kmDone, socPct: socNow }] });
  };

  const replan = async (reason?: string, extraAvoid?: number) => {
    if (!fix) return;
    setBusy(true); setError("");
    try {
      // waypoints already passed or reached (within 1 km) are not visited again
      const via = trip.plan.evpredict.stops.filter((s) => s.kind === "via" && s.kmFromStart > (check?.kmDone ?? 0) + 1).map((s) => ({ lat: s.lat, lon: s.lon, name: s.title }));
      const body = { ...trip.body, via: via.length ? via : undefined, fromPoint: { lat: fix.lat, lon: fix.lon }, socStartPct: Math.max(socNow, Number(trip.body.reservePct ?? 0) + 1),
        departure: new Date().toISOString() };
      const avoid = [...(trip.avoid ?? []), ...(extraAvoid !== undefined ? [extraAvoid] : []), ...(demo ? demo.failed.map((f) => f.id) : [])];
      if (avoid.length) Object.assign(body, { avoidStations: [...new Set(avoid)] });
      const p = await apiFetch<MapPlan>("/route/plan", { json: body });
      // without a plan from here the old one stays on screen
      if (!p.evpredict.found) {
        setError("Від поточного місця плану не знайдено навіть без запасу. Заряджайтеся на найближчій станції.");
        if (demo) { const d = demoRef.current ?? demo; setDemo({ ...d, hold: true, events: [...d.events, { km: d.totalKm, text: "Плану від поточного місця немає навіть без запасу, їдемо за старим планом.", tone: "warn" }] }); }
        return;
      }
      if (demo) {
        const d = demoRef.current ?? demo;
        setDemo({ ...d, km: 0, ghosts: [...d.ghosts, plan!], events: [...d.events, { km: d.totalKm, tone: "ok",
          text: `${reason ?? "Перебудовано"}: новий план з ${fmt(d.soc, 0)} %, ${stopsText(p.evpredict.stops.length - 2)}, ${hm(p.evpredict.totalMinutes)} до мети, прибуття з ${fmt(p.evpredict.arriveSocPct, 0)} %${p.evpredict.risky ? " (без запасу)" : ""}.` }] });
      }
      setActiveTrip({ ...trip, plan: p, replans: trip.replans + 1, ...(extraAvoid !== undefined ? { avoid: [...(trip.avoid ?? []), extraAvoid] } : {}), log: [...trip.log, { at: new Date().toISOString(), km: check?.kmDone ?? 0, socPct: socNow }] });
      setSoc(null);
      setDone(`План перебудовано${p.evpredict.risky ? " без запасу" : ""}: ${stopsText(p.evpredict.stops.length - 2)}, ${hm(p.evpredict.totalMinutes)} до мети.`);
    } catch (e) {
      setError((e as Error).message);
      // the replay stops asking again: it goes on with the old plan
      if (demo) { const d = demoRef.current ?? demo; setDemo({ ...d, hold: true, events: [...d.events, { km: d.totalKm, text: "План не перебудовано, їдемо за старим планом.", tone: "warn" }] }); }
    } finally { setBusy(false); }
  };

  replanRef.current = replan;
  // the driver is at the next station and it does not work, whatever its status said: replan without it from here
  const stationDown = () => {
    if (!check?.next || check.next.kind !== "station" || check.next.own) return;
    void replan("Станція не працює", stationIdOf(check.next.nodeId));
  };
  const failNext = () => {
    if (!demo || !check?.next || check.next.kind !== "station" || check.next.own) return;
    const n = check.next, id = stationIdOf(n.nodeId);
    if (id === undefined) return;
    setDemo({ ...demo, failed: [...demo.failed, { id, lat: n.lat, lon: n.lon }],
      events: [...demo.events, { km: demo.totalKm, tone: "warn", text: `Станція ${n.title || ""}${n.town ? `, ${n.town}` : ""} перестала працювати.` }] });
  };
  const finish = () => { setActiveTrip(null); setSoc(null); setDemo(null); };
  const to = trip.plan.to.name, from = trip.origin ?? trip.plan.from.name;
  // replay: what the car reports right now, speed, charge, consumption and range
  const live = (() => {
    if (!isDemo || !demo || !plan.found || !params) return null;
    const st = plan.stops, i = st.findIndex((x) => x.kind !== "origin" && x.kmFromStart > demo.km + 1e-6);
    const nx = i > 0 ? st[i] : undefined, pv = i > 0 ? st[i - 1] : undefined;
    const perKm = nx && pv ? ((pv.chargeToPct ?? pv.socArrivePct) - nx.socArrivePct) / Math.max(nx.kmFromStart - pv.kmFromStart, 1e-6) : 0;
    const whKm = (perKm * demo.factor / 100) * params.usableKWh * 1000;
    const cruise = Number(trip.body.highwayKmh ?? num("edgeSpeedHighway")) * profile.speedFactor;
    const toStop = nx ? nx.kmFromStart - demo.km : 0;
    // a little up and down on the road, slower before a stop
    const speed = !demo.running || demo.over ? 0 : Math.round(Math.min(cruise + 5 * Math.sin(demo.km / 2.3) + 3 * Math.sin(demo.km / 0.7), toStop < 3 ? 40 + 15 * toStop : 200));
    return { speed, whKm, rangeKm: whKm > 0 ? (demo.soc / 100) * params.usableKWh * 1000 / whKm : 0 };
  })();
  const far = !isDemo && !!check && check.offRouteKm > 50;   // the phone is nowhere near the trip
  const act = check && !far && check.action in ACTION ? ACTION[check.action as keyof typeof ACTION] : null;

  const map = (
    <Surface className="overflow-hidden"><RouteMap plan={trip.plan} reservePct={Number(trip.body.reservePct ?? 10)} here={fix ?? undefined}
      ghosts={demo?.ghosts} failed={demo?.failed} hereLabel={isDemo ? "Автомобіль" : "Ви тут"} /></Surface>
  );
  return (
    <div className="animate-enter space-y-4">
      <PageHeader title={`${from} → ${to}`} description={`Поїздку розпочато о ${new Date(trip.startedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}${trip.replans ? `, план перебудовано ${trip.replans} раз${trip.replans === 1 ? "" : "и"}` : ""}.`} />

      {isDemo && demo && (
        <Surface className="p-5" data-testid="card-drive-demo">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[15px] font-semibold">Поїздка за планом</div>
              <p className="mt-0.5 text-[12.5px] leading-[1.45] text-dim">Автомобіль передає швидкість, заряд і положення. Якщо заряд відстає від плану або станція попереду перестає працювати, план перебудовується від поточного місця.</p>
            </div>
            {!demo.over && <button type="button" className="action-primary h-11 shrink-0 px-4" disabled={busy} data-testid="button-demo-play"
              onClick={() => setDemo({ ...demo, running: !demo.running })}>
              {demo.running ? <><Pause size={16} />Пауза</> : <><Play size={16} />{demo.totalKm > 0 ? "Далі" : "Їхати"}</>}
            </button>}
          </div>
          {live && (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="grid-drive-live">
              {[
                { id: "speed", label: "Швидкість", value: fmt(live.speed, 0), unit: "км/год" },
                { id: "soc", label: "Заряд", value: fmt(demo.soc, 0), unit: "%", warn: demo.soc < Number(trip.body.reservePct ?? 10) },
                { id: "use", label: "Витрата", value: fmt(live.whKm, 0), unit: "Вт·год/км" },
                { id: "range", label: "Запас ходу", value: fmt(live.rangeKm, 0), unit: "км" },
              ].map((x) => (
                <div key={x.id} className="rounded-md bg-[hsl(var(--muted))] px-3 py-2.5">
                  <div className="text-[12px] text-dim">{x.label}</div>
                  <div className={`num mt-0.5 text-[22px] font-bold leading-tight ${x.warn ? "text-[hsl(var(--destructive))]" : ""}`} data-testid={`text-live-${x.id}`}>{x.value}<span className="ml-1 text-[12.5px] font-semibold">{x.unit}</span></div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <div className="text-[13px]">
              <span className="font-medium">Пройдено</span>
              <p className="mt-2 num text-dim" data-testid="text-live-km">{fmt(demo.totalKm, 0)} км, у русі {hm(demo.totalKm / Math.max(Number(trip.body.highwayKmh ?? num("edgeSpeedHighway")) * profile.speedFactor, 1) * 60)}</p>
            </div>
            <div className="text-[13px]">
              <span className="font-medium">Темп поїздки</span>
              <div className="mt-2 grid grid-cols-3 gap-1 rounded-md bg-[hsl(var(--muted))] p-1" role="radiogroup">
                {DEMO_STEPS.map(([v, label]) => (
                  <button key={v} type="button" role="radio" aria-checked={demo.step === v} onClick={() => setDemo({ ...demo, step: v })}
                    className={`rounded-[5px] px-2 py-1.5 text-[12.5px] font-medium ${demo.step === v ? "bg-[hsl(var(--card))] shadow-sm" : "text-dim"}`}>{label}</button>
                ))}
              </div>
            </div>
          </div>
          {!demo.over && <button type="button" className="action-secondary mt-4 w-full" data-testid="button-demo-fail" disabled={busy || !check?.next || check.next.kind !== "station" || !!check.next.own}
            onClick={failNext}><ZapOff size={16} />Станція попереду не працює</button>}
          <ol className="mt-4 space-y-1.5 border-t border-[hsl(var(--border))] pt-3 text-[13px]" data-testid="list-demo-events" aria-live="polite">
            {demo.events.slice().reverse().map((e, i) => (
              <li key={demo.events.length - i} className="flex gap-3">
                <span className="num w-14 shrink-0 text-right text-dim">{fmt(e.km, 0)} км</span>
                <span className={e.tone === "warn" ? "text-[hsl(var(--destructive))]" : e.tone === "ok" ? "font-medium" : ""}>
                  {e.tone === "ok" && <Zap size={13} className="mr-1 inline" />}{e.text}
                </span>
              </li>
            ))}
          </ol>
        </Surface>
      )}

      {isDemo && map}

      {gpsError && <Notice tone="warn" testId="text-drive-gps">{gpsError}</Notice>}
      {!fix && !gpsError && !isDemo && <Notice testId="text-drive-locating"><LocateFixed size={15} className="mr-1 inline" />Визначаємо місцезнаходження</Notice>}
      {error && <Notice tone="warn" testId="text-drive-error">{error}</Notice>}
      {done && <Notice testId="text-drive-replanned"><CheckCircle2 size={15} className="mr-1 inline" />{done}</Notice>}

      {check && (
        <>
          {far ? (
            <Surface className="p-5" data-testid="card-drive-far">
              <div className="text-[17px] font-semibold">Ви за {fmt(check.offRouteKm, 0)} км від маршруту</div>
              <p className="mt-1 text-[13.5px] text-dim">Цей режим стежить за поїздкою за GPS. Щоб переглянути поїздку за цим планом, натисніть «Програти поїздку».</p>
              <button type="button" className="action-primary mt-4" data-testid="button-drive-to-demo"
                onClick={() => setActiveTrip({ ...trip, demo: true, log: [], replans: 0 })}>Програти поїздку</button>
            </Surface>
          ) : check.action === "arrived" ? (
            <Surface className="p-5" data-testid="text-drive-arrived">
              <div className="text-[17px] font-semibold">{isDemo ? "Поїздку завершено" : "Ви на місці"}</div>
              <p className="mt-1 text-[13.5px] text-dim">{isDemo && demo
                ? `Прибуття з ${fmt(demo.soc, 0)} %, за планом ${fmt(plan.arriveSocPct, 0)} %. Ділянки поїздки є в історії поїздок і вже враховані у вашому споживанні.`
                : `Заряд за планом на прибуття ${fmt(plan.arriveSocPct, 0)} %.`}</p>
            </Surface>
          ) : check.next && (
            <Surface className="p-5" data-testid="card-drive-next">
              <div className="text-[12.5px] text-dim">{check.next.kind === "station" ? "Наступна зупинка" : check.next.kind === "via" ? "Проміжна точка" : "Пункт призначення"}</div>
              <div className="mt-0.5 text-[17px] font-semibold leading-snug">{check.next.kind === "station" ? (check.next.own ? "Моя точка" : check.next.title || "Станція") : check.next.kind === "via" ? check.next.title || "Проміжна точка" : to}</div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div><div className="display num text-[30px] font-bold leading-none" data-testid="text-drive-km">{fmt(check.kmToNext ?? 0, 0)}<span className="ml-1 text-[15px] font-semibold">км</span></div><div className="mt-1 text-[12.5px] text-dim">до неї</div></div>
                <div><div className={`display num text-[30px] font-bold leading-none ${(check.projectedNextPct ?? 0) < Number(trip.body.reservePct ?? 10) ? "text-[hsl(var(--destructive))]" : ""}`} data-testid="text-drive-projected">{fmt(Math.max(check.projectedNextPct ?? 0, 0), 0)}<span className="ml-1 text-[15px] font-semibold">%</span></div><div className="mt-1 text-[12.5px] text-dim">заряд на прибуття</div></div>
              </div>
              {check.next.kind === "station" && !check.next.own && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[hsl(var(--border))] pt-3 text-[13px]">
                  <span className="text-dim">Стан станції зараз</span>
                  {next ? (
                    <span className="flex items-center gap-2">
                      <PlaceStatus evses={next.evses} places={next.places} noData={next.source === "none"} testId="text-drive-next-status" />
                      <SourceTag source={next.source} updated={next.statusUpdated} stale={next.stale} />
                    </span>
                  ) : isDemo ? (
                    <span data-testid="text-drive-next-status" className={demoNextStatus(check.next) ? "font-medium text-[hsl(var(--destructive))]" : "font-medium"}>
                      {demoNextStatus(check.next) ? "не працює" : "працює"}</span>
                  ) : <span className="text-dim">{online ? "оновлюємо" : "немає мережі"}</span>}
                </div>
              )}
              {!isDemo && check.next.kind === "station" && !check.next.own && (
                <button type="button" className="action-secondary mt-3 w-full" data-testid="button-drive-station-down" disabled={busy || !online}
                  onClick={stationDown}><ZapOff size={16} />Я на станції, вона не працює</button>
              )}
            </Surface>
          )}

          {advice && !far && (
            <Surface className="p-5" data-testid="card-drive-advice">
              <div className="flex items-center gap-2 text-[15px] font-semibold"><Gauge size={16} />Заряд на прибуття нижчий за {fmt(advice.targetPct, 0)} %</div>
              {advice.best ? (
                <p className="mt-2 text-[13.5px]" data-testid="text-drive-advice">{adviceText(advice.best, Number(trip.body.tempC ?? 10), check.projectedNextPct ?? 0)}</p>
              ) : (
                <p className="mt-2 text-[13.5px]" data-testid="text-drive-advice">Зниженням швидкості і клімат-системою резерв до наступної зупинки не відновити. Перебудуйте план від поточного місця.</p>
              )}
              {advice.free && <p className="mt-1 text-[13px] text-dim" data-testid="text-drive-advice-free">{adviceText(advice.free, Number(trip.body.tempC ?? 10), check.projectedNextPct ?? 0)}</p>}
              <p className="mt-2 text-[12px] text-dim">Оцінка за моделлю енергоспоживання з урахуванням того, наскільки витрата на пройденій частині ділянки перевищила план.</p>
            </Surface>
          )}

          {/* in the replay the charge and replanning are automatic */}
          {!isDemo && <>
          <Surface className="p-5">
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="drive-soc" className="text-[13.5px] font-medium">Заряд зараз</label>
              <span className="text-[12.5px] text-dim">за планом тут {fmt(check.plannedSocPct, 0)} %</span>
            </div>
            <div className="mt-3 flex items-center gap-3">
              <button type="button" className="action-secondary h-12 w-12 p-0" aria-label="Менше на 1 %" onClick={() => changeSoc(socNow - 1)}><Minus size={18} /></button>
              <input id="drive-soc" inputMode="numeric" className="field num h-12 flex-1 text-center !text-[22px] font-semibold" data-testid="input-drive-soc"
                value={String(Math.round(socNow))} onChange={(e) => { const v = Number(e.target.value.replace(/\D/g, "")); if (!Number.isNaN(v)) changeSoc(v); }} />
              <button type="button" className="action-secondary h-12 w-12 p-0" aria-label="Більше на 1 %" onClick={() => changeSoc(socNow + 1)}><Plus size={18} /></button>
            </div>
            <div className="num mt-3 grid grid-cols-3 gap-2 text-center text-[12.5px] text-dim">
              <div><b className="block text-[15px] text-[hsl(var(--foreground))]">{fmt(check.kmDone, 0)} км</b>пройдено</div>
              <div><b className="block text-[15px] text-[hsl(var(--foreground))]">{fmt(check.kmLeft, 0)} км</b>до мети</div>
              <div><b className={`block text-[15px] ${check.deviationPct > num("replanDeviation") * 100 ? "text-[hsl(var(--destructive))]" : "text-[hsl(var(--foreground))]"}`} data-testid="text-drive-deviation">{check.deviationPct > 0 ? "−" : "+"}{fmt(Math.abs(check.deviationPct), 0)} п. п.</b>від плану</div>
            </div>
            <button type="button" className="action-ghost mt-2 w-full text-[13px]" data-testid="button-drive-record" onClick={record}>Записати показ</button>
          </Surface>

          {act && (
            <Notice tone={act.tone} testId="text-drive-action"><AlertTriangle size={15} className="mr-1 inline" />{act.text(check.deviationPct)}</Notice>
          )}
          <button type="button" className={`${act ? "action-primary" : "action-secondary"} h-12 w-full`} disabled={busy || !online || far}
            data-testid="button-drive-replan" onClick={() => void replan()}>
            <RotateCcw size={16} />{busy ? "Будуємо план" : online ? "Перебудувати план звідси" : "Без мережі план не перебудувати"}
          </button>
          </>}
        </>
      )}

      {!isDemo && map}
      <button type="button" className={`${demo?.over ? "action-primary h-12" : "action-ghost"} w-full`} data-testid="button-drive-finish" onClick={finish}>Завершити поїздку</button>
      {fix && !isDemo && <p className="text-center text-[12px] text-dim">Точність місцезнаходження ±{fmt(fix.accuracy, 0)} м. Перебудований план використовує той самий автомобіль, резерв і сценарій, що й початковий.</p>}
    </div>
  );
}
