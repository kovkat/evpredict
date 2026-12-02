// En route on a phone: GPS position on the plan, charge against the planned one,
// status of the next stop and a new plan from the current place when needed.
import { AlertTriangle, CheckCircle2, LocateFixed, Minus, Navigation, Plus, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { checkDrive, locateOnPlan, num, plannedSocAt, type EvseStatus, type PlaceState, type RouteOption } from "@workspace/energy";
import { EmptyState, Notice, PageHeader, Surface } from "@/components/kit";
import { PlaceStatus, SourceTag } from "@/components/place-status";
import { RouteMap, type MapPlan } from "@/components/route-map";
import { apiFetch } from "@/lib/api";
import { setActiveTrip, useActiveTrip } from "@/lib/drive-store";
import { fmt, hm } from "@/lib/format";
import { useOnline } from "@/lib/pwa";

type Fix = { lat: number; lon: number; accuracy: number; at: number };
interface NearbyStation { id: number; evses: EvseStatus[]; places: PlaceState[]; simulated: boolean; source: "simulation" | "operator" | "none"; statusUpdated: string | null }

/** Follows the GPS while the page is open */
function usePosition() {
  const [fix, setFix] = useState<Fix | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!navigator.geolocation) { setError("Телефон або браузер не передає місцезнаходження."); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => { setFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, at: p.timestamp }); setError(""); },
      (e) => setError(e.code === e.PERMISSION_DENIED ? "Доступ до місцезнаходження заборонено. Дозвольте його в налаштуваннях браузера." : "Не вдалося визначити місцезнаходження."),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);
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

export function DrivePage() {
  const trip = useActiveTrip();
  const { fix, error: gpsError } = usePosition();
  const online = useOnline();
  useWakeLock();
  const [soc, setSoc] = useState<number | null>(null);
  const [next, setNext] = useState<NearbyStation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  const plan: RouteOption | undefined = trip?.plan.evpredict;
  const lastLog = trip?.log.at(-1);
  // until the driver enters a reading, the charge is assumed to follow the plan
  const planned = plan?.found && fix ? plannedSocAt(plan, locateOnPlan(plan, fix.lat, fix.lon).km) : undefined;
  const socNow = soc ?? lastLog?.socPct ?? (planned !== undefined ? Math.round(planned) : plan?.stops[0]?.socArrivePct ?? 0);
  const check = useMemo(() => (plan?.found && plan.stops.length > 1 && fix ? checkDrive(plan, fix, socNow, next?.evses) : null), [plan, fix, socNow, next]);

  // status of the next charging stop
  const nextStop = check?.next;
  useEffect(() => {
    if (!nextStop || nextStop.kind !== "station" || nextStop.own || !online) { setNext(null); return; }
    const id = Number(nextStop.nodeId.replace(/^s/, ""));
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

  const changeSoc = (v: number) => setSoc(Math.min(Math.max(Math.round(v), 0), 100));
  const record = () => {
    if (!check) return;
    setActiveTrip({ ...trip, log: [...trip.log, { at: new Date().toISOString(), km: check.kmDone, socPct: socNow }] });
  };

  const replan = async () => {
    if (!fix) return;
    setBusy(true); setError("");
    try {
      const body = { ...trip.body, fromPoint: { lat: fix.lat, lon: fix.lon }, socStartPct: Math.max(socNow, Number(trip.body.reservePct ?? 0) + 1),
        departure: new Date().toISOString() };
      const p = await apiFetch<MapPlan>("/route/plan", { json: body });
      // without a plan from here the old one stays on screen
      if (!p.evpredict.found) { setError("Від поточного місця плану не знайдено навіть без запасу. Заряджайтеся на найближчій станції."); return; }
      setActiveTrip({ ...trip, plan: p, replans: trip.replans + 1, log: [...trip.log, { at: new Date().toISOString(), km: check?.kmDone ?? 0, socPct: socNow }] });
      setSoc(null);
      setDone(`План перебудовано${p.evpredict.risky ? " без запасу" : ""}: ${p.evpredict.stops.length - 2} зупин${p.evpredict.stops.length - 2 === 1 ? "ка" : "ки"}, ${hm(p.evpredict.totalMinutes)} до мети.`);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const finish = () => { setActiveTrip(null); setSoc(null); };
  const to = trip.plan.to.name, from = trip.plan.from.name;
  const act = check && check.action in ACTION ? ACTION[check.action as keyof typeof ACTION] : null;

  return (
    <div className="animate-enter space-y-4">
      <PageHeader title={`${from} → ${to}`} description={`Поїздку розпочато о ${new Date(trip.startedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}${trip.replans ? `, план перебудовано ${trip.replans} раз${trip.replans === 1 ? "" : "и"}` : ""}.`} />

      {gpsError && <Notice tone="warn" testId="text-drive-gps">{gpsError}</Notice>}
      {!fix && !gpsError && <Notice testId="text-drive-locating"><LocateFixed size={15} className="mr-1 inline" />Визначаємо місцезнаходження</Notice>}
      {error && <Notice tone="warn" testId="text-drive-error">{error}</Notice>}
      {done && <Notice testId="text-drive-replanned"><CheckCircle2 size={15} className="mr-1 inline" />{done}</Notice>}

      {check && (
        <>
          {check.action === "arrived" ? (
            <Surface className="p-5" data-testid="text-drive-arrived">
              <div className="text-[17px] font-semibold">Ви на місці</div>
              <p className="mt-1 text-[13.5px] text-dim">Заряд за планом на прибуття {fmt(plan.arriveSocPct, 0)} %.</p>
            </Surface>
          ) : check.next && (
            <Surface className="p-5" data-testid="card-drive-next">
              <div className="text-[12.5px] text-dim">{check.next.kind === "station" ? "Наступна зупинка" : "Пункт призначення"}</div>
              <div className="mt-0.5 text-[17px] font-semibold leading-snug">{check.next.kind === "station" ? (check.next.own ? "Моя точка" : check.next.title || "Станція") : to}</div>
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
                      <SourceTag source={next.source} updated={next.statusUpdated} />
                    </span>
                  ) : <span className="text-dim">{online ? "оновлюємо" : "немає мережі"}</span>}
                </div>
              )}
            </Surface>
          )}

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
          <button type="button" className={`${act ? "action-primary" : "action-secondary"} h-12 w-full`} disabled={busy || !online}
            data-testid="button-drive-replan" onClick={() => void replan()}>
            <RotateCcw size={16} />{busy ? "Будуємо план" : online ? "Перебудувати план звідси" : "Без мережі план не перебудувати"}
          </button>
        </>
      )}

      <Surface className="overflow-hidden"><RouteMap plan={trip.plan} reservePct={Number(trip.body.reservePct ?? 10)} here={fix ?? undefined} /></Surface>
      <button type="button" className="action-ghost w-full" data-testid="button-drive-finish" onClick={finish}>Завершити поїздку</button>
      {fix && <p className="text-center text-[12px] text-dim">Точність місцезнаходження ±{fmt(fix.accuracy, 0)} м. Перебудований план використовує той самий автомобіль, резерв і сценарій, що й початковий.</p>}
    </div>
  );
}
