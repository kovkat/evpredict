import { AlertTriangle, BrainCircuit, CarFront, CheckCircle2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useKept } from "@/lib/kept";
import { Link } from "wouter";
import { DEFAULT_PARTS, REFERENCE, num, type City, type Forecast, type RoadType, type TripInput, type TripRecommendations } from "@workspace/energy";
import { EmptyState, NumberInput, PageHeader, SelectField, Surface } from "@/components/kit";
import { TripRecommendationsCard } from "@/components/recommendations";
import { apiFetch, ApiError } from "@/lib/api";
import { forecastLocally } from "@/lib/local";
import { type WeatherPoint, weatherAt } from "@/lib/open-meteo";
import { useTrips, useVehicle } from "@/lib/storage";
import { usePersonalization } from "@/lib/use-energy";
import { ROADS, ROAD_LABEL } from "@/lib/model";
import { dayTime, fmt, hm, nextHourLocal, plural, signed, windFrom } from "@/lib/format";


/** Forecast temperature for the city and departure time */
function WeatherHelper({ onTemp }: { onTemp: (t: number) => void }) {
  const [open, setOpen] = useState(false);
  const [cities, setCities] = useState<City[]>([]);
  const [cityId, setCityId] = useState("kyiv");
  const [when, setWhen] = useState(nextHourLocal);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open && !cities.length) apiFetch<{ cities: City[] }>("/route/cities").then((r) => setCities(r.cities)).catch(() => undefined); }, [open, cities.length]);
  if (!open) return <button type="button" className="text-[13.5px] font-medium text-[hsl(var(--primary))] hover:underline" data-testid="button-weather-open" onClick={() => setOpen(true)}>Підставити температуру з прогнозу погоди</button>;
  const city = cities.find((c) => c.id === cityId);
  const load = async () => {
    if (!city) return;
    setBusy(true); setNote("");
    try {
      const w = await weatherAt(city.lat, city.lon, new Date(when))
        ?? await apiFetch<WeatherPoint>(`/weather?lat=${city.lat}&lon=${city.lon}&time=${encodeURIComponent(new Date(when).toISOString())}`);
      onTemp(Math.round(w.tempC));
      setNote(`${city.name}, ${dayTime(w.time)}: ${signed(w.tempC, 1)} °C, вітер ${fmt(w.windMs, 0)} м/с ${windFrom(w.windFromDeg)}${w.source === "archive" ? " (архів погоди)" : ""}.`);
    } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-lg bg-[hsl(var(--secondary)/.6)] p-3">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
        <SelectField label="Місто" id="weather-city" value={cityId} onChange={setCityId}>{cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>
        <label className="block"><span className="label">Час виїзду</span><input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className="field" data-testid="input-weather-time" /></label>
        <button type="button" className="action-secondary" data-testid="button-weather-load" disabled={busy || !city} onClick={() => void load()}>{busy ? "Шукаємо" : "Підставити"}</button>
      </div>
      {note && <div className="mt-2 text-[12.5px] leading-[1.45] text-dim" data-testid="text-weather-note">{note}</div>}
    </div>
  );
}

/** Minimum start SoC to arrive with reserve under the pessimistic estimate */
const neededPct = (f: Forecast) => Math.ceil((f.energyHighKWh / f.energyKWh) * f.socUsedPct + f.socArriveMinPct);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function PredictionPage() {
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary } = usePersonalization(vehicle, trips);

  const [km, setKm] = useKept<Record<RoadType, string>>("forecast.km", { city: "8", suburban: "0", highway: "70" });
  const [speed, setSpeed] = useKept<Record<RoadType, string>>("forecast.speed", {
    city: String(DEFAULT_PARTS.city.speedKmh), suburban: String(DEFAULT_PARTS.suburban.speedKmh), highway: String(DEFAULT_PARTS.highway.speedKmh) });
  const [temp, setTemp] = useKept("forecast.temp", "-5");
  const [gain, setGain] = useKept("forecast.gain", "350");
  const [loss, setLoss] = useKept("forecast.loss", "260");
  const [socStart, setSocStart] = useKept("forecast.socStart", "90");
  const [socMin, setSocMin] = useKept("forecast.socMin", String(num("arriveReserveDefaultPct")));
  const [usePersonal, setUsePersonal] = useKept("forecast.usePersonal", true);
  const [result, setResult] = useKept<Forecast | null>("forecast.result", null);
  const [reco, setReco] = useKept<TripRecommendations | null>("forecast.reco", null);
  const [local, setLocal] = useKept("forecast.local", false);
  // the request the shown forecast is for: coming back to the page does not recompute it
  const [resultKey, setResultKey] = useKept("forecast.key", "");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // the hybrid model is used only when it was more accurate on this driver's own trips
  const hybrid = !!(usePersonal && summary?.hybrid?.active);
  const k = usePersonal && summary ? (hybrid ? summary.hybrid.personalFactor : summary.personalFactor) : 1;

  const request = useMemo(() => {
    if (!vehicle) return null;
    const trip: TripInput = {
      parts: ROADS.map((r) => ({ ...DEFAULT_PARTS[r], km: Number(km[r]) || 0, speedKmh: Number(speed[r]) || 0 }))
        .filter((p) => p.km > 0),
      tempC: Number(temp), elevGainM: Number(gain) || 0, elevLossM: Number(loss) || 0,
    };
    return {
      vehicleId: vehicle.vehicleId, sohPct: vehicle.sohPct, trip, socStartPct: Number(socStart), socArriveMinPct: Number(socMin),
      personalFactor: k, historyRatios: usePersonal && summary ? (hybrid ? summary.hybrid.ratios : summary.ratios) : undefined, hybrid, lang: "uk" as const,
    };
  }, [vehicle, km, speed, temp, gain, loss, socStart, socMin, k, hybrid, usePersonal, summary]);

  useEffect(() => {
    if (!request) return;
    if (!request.trip.parts.length) { setResult(null); setError("Вкажіть довжину хоча б однієї частини поїздки."); return; }
    const key = JSON.stringify(request);
    if (result && key === resultKey) return;
    const timer = setTimeout(() => {
      setLoading(true);
      Promise.all([apiFetch<Forecast>("/forecast", { json: request }), apiFetch<TripRecommendations>("/forecast/recommendations", { json: request }).catch(() => null)])
        .then(([f, r]) => { setResult(f); setReco(r); setResultKey(key); setError(""); setLocal(false); })
        .catch((e: Error) => {
          // no network: the same model runs in the browser
          const l = e instanceof ApiError && e.status === 0 ? forecastLocally(request) : null;
          if (l) { setResult(l.forecast); setReco(l.reco); setResultKey(key); setError(""); setLocal(true); } else setError(e.message);
        })
        .finally(() => setLoading(false));
    }, 250);
    return () => clearTimeout(timer);
  }, [request]);

  if (!vehicle) {
    return (
      <div className="animate-enter">
        <PageHeader title="Прогноз поїздки" description="Скільки заряду піде на поїздку і чому." />
        <Surface>
          <EmptyState icon={CarFront} title="Автомобіль не обрано" detail="Спочатку оберіть модель: прогноз враховує її масу, аеродинаміку і ємність батареї."
            action={<Link href="/vehicle" className="action-secondary" data-testid="link-choose-vehicle">Обрати автомобіль</Link>} />
        </Surface>
      </div>
    );
  }

  const maxAbs = result ? Math.max(result.baseKWh, ...result.contributions.map((c) => Math.abs(c.kWh)), result.energyKWh) : 1;
  const statusView = result && {
    ok: { icon: CheckCircle2, text: `Заряду вистачить: ви прибудете приблизно з ${fmt(result.socArrivePct, 0)} %.`, cls: "text-[hsl(var(--ok))]" },
    tight: { icon: AlertTriangle, text: `Впритул: за песимістичної оцінки ви прибудете з ${fmt(result.socArriveWorstPct, 0)} %, нижче за ваш резерв ${fmt(result.socArriveMinPct, 0)} %.`, cls: "text-[hsl(var(--warn))]" },
    insufficient: { icon: AlertTriangle, text: neededPct(result) <= 100
      ? `Заряду не вистачить: виїжджайте щонайменше з ${fmt(neededPct(result), 0)} % або заплануйте зарядну зупинку (очікуваний заряд на прибуття ${fmt(Math.max(0, result.socArrivePct), 0)} %).`
      : `Заряду не вистачить навіть з повною батареєю: поїздка потребує ${fmt(result.socUsedPct, 0)} % батареї, заплануйте зарядну зупинку.`, cls: "text-[hsl(var(--destructive))]" },
  }[result.status];

  return (
    <div className="animate-enter">
      <PageHeader
        title="Прогноз поїздки"
        description="Скільки заряду піде на поїздку і чому."
        action={<div className="text-[13px] text-dim lg:text-right">{summary ? <>Персоналізовано за <span className="num font-semibold text-[hsl(var(--foreground))]">{summary.trips}</span> {plural(summary.trips, ["поїздкою", "поїздками", "поїздками"])}</> : "Фізична модель, історії ще немає"}</div>}
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[420px_1fr]">
        <Surface className="self-start p-5">
          <div className="mb-6 flex items-center justify-between gap-3 border-b border-[hsl(var(--border))] pb-4">
            <div className="flex items-center gap-2 text-[14px] font-semibold"><CarFront size={16} className="text-[hsl(var(--primary))]" />{vehicle.label}</div>
            <Link href="/vehicle" className="text-[13px] font-medium text-[hsl(var(--primary))] hover:underline">SoH {fmt(vehicle.sohPct, 0)} %, змінити</Link>
          </div>

          <h2 className="mb-3 text-[14.5px] font-semibold">Поїздка</h2>
          <div className="space-y-3">
            {ROADS.map((r) => (
              <div key={r} className="grid grid-cols-[88px_minmax(0,1fr)_minmax(0,1fr)] items-end gap-3">
                <div className="pb-3 text-[13.5px] font-medium">{ROAD_LABEL[r]}</div>
                <NumberInput id={`km-${r}`} label="Відстань" unit="км" value={km[r]} onChange={(v) => setKm((s) => ({ ...s, [r]: v }))} />
                <NumberInput id={`speed-${r}`} label="Сер. швидкість" unit="км/год" value={speed[r]} onChange={(v) => setSpeed((s) => ({ ...s, [r]: v }))} />
              </div>
            ))}
          </div>

          <h2 className="mb-3 mt-6 border-t border-[hsl(var(--border))] pt-5 text-[14.5px] font-semibold">Умови</h2>
          <div className="mb-3"><WeatherHelper onTemp={(t) => setTemp(String(t))} /></div>
          <div className="grid grid-cols-3 gap-3">
            <NumberInput id="temp" label="Повітря" unit="°C" value={temp} onChange={setTemp} />
            <NumberInput id="gain" label="Підйоми" unit="м" value={gain} onChange={setGain} />
            <NumberInput id="loss" label="Спуски" unit="м" value={loss} onChange={setLoss} />
          </div>

          <h2 className="mb-3 mt-6 border-t border-[hsl(var(--border))] pt-5 text-[14.5px] font-semibold">Батарея</h2>
          <div className="grid grid-cols-2 gap-3">
            <NumberInput id="soc-start" label="Заряд на старті" unit="%" value={socStart} onChange={setSocStart} />
            <NumberInput id="soc-min" label="Мінімум на прибуття" unit="%" value={socMin} onChange={setSocMin} />
          </div>

          <label className="mt-4 flex cursor-pointer items-start gap-3">
            <input type="checkbox" checked={usePersonal} onChange={(e) => setUsePersonal(e.target.checked)} data-testid="checkbox-personal" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" />
            <span>
              <span className="block text-[13.5px] font-medium">Враховувати мою історію поїздок</span>
              <span className="mt-0.5 block text-[12.5px] leading-[1.45] text-dim">
                {summary ? `Персональний коефіцієнт k = ${fmt(summary.personalFactor, 3)} за ${summary.trips} ${plural(summary.trips, ["поїздкою", "поїздками", "поїздками"])}.` : "Поїздок ще немає."}
                {summary?.hybrid && summary.hybrid.reliableTrips >= summary.hybrid.minTrips && (
                  <span className="mt-1 block" data-testid="text-model-choice">
                    {summary.hybrid.active
                      ? `Модель: фізика з поправкою, навченою на реальних поїздках. На ваших поїздках її похибка ${fmt(summary.hybrid.mapeHybridPct, 1)} % проти ${fmt(summary.hybrid.mapePhysicsPct, 1)} % у фізичної моделі.`
                      : `Модель: фізична. Поправка, навчена на реальних поїздках, на ваших поїздках не точніша (${fmt(summary.hybrid.mapeHybridPct, 1)} % проти ${fmt(summary.hybrid.mapePhysicsPct, 1)} %).`}
                  </span>
                )}
                {" "}<Link href="/trips" className="font-medium text-[hsl(var(--primary))] hover:underline">Історія поїздок</Link>
              </span>
            </span>
          </label>
        </Surface>

        <div className="min-w-0 space-y-6">
          {error && <div className="rounded-r-md border-l-[3px] border-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/.07)] px-4 py-3 text-[14px] text-[hsl(var(--destructive))]" data-testid="text-forecast-error">{error}</div>}

          {!result && !error && (
            <Surface><EmptyState icon={BrainCircuit} title={loading ? "Розрахунок" : "Прогнозу ще немає"} detail="Прогноз оновлюється автоматично, щойно ви змінюєте поїздку." /></Surface>
          )}

          {result && statusView && (
            <>
              <Surface className={`p-5 md:p-6 ${loading ? "opacity-90" : ""}`}>
                <div data-testid="text-forecast-status" className={`flex items-start gap-2.5 text-[15px] font-semibold leading-[1.45] ${statusView.cls}`}>
                  <statusView.icon size={19} className="mt-0.5 shrink-0" />{statusView.text}
                </div>
                {local && <p className="mt-1.5 text-[12.5px] text-dim" data-testid="text-forecast-local">Немає мережі: прогноз розраховано на цьому пристрої без погоди з сервера.</p>}
                <BatteryBar start={result.socStartPct} arrive={result.socArrivePct} worst={result.socArriveWorstPct} reserve={result.socArriveMinPct} />
                <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-[hsl(var(--border))] pt-5 sm:grid-cols-4">
                  {[
                    result.socArrivePct >= 0
                      ? { id: "arrival", label: "На прибуття", value: `${fmt(result.socArrivePct, 0)} %`, note: `песимістично ${fmt(Math.max(0, result.socArriveWorstPct), 0)} %` }
                      : { id: "arrival", label: "На прибуття", value: "0 %", note: `батарея розрядиться приблизно через ${fmt((result.socStartPct / result.socUsedPct) * result.km, 0)} км` },
                    { id: "energy", label: "Енергія", value: `${fmt(result.energyKWh)} кВт·год`, note: `від ${fmt(result.energyLowKWh)} до ${fmt(result.energyHighKWh)}` },
                    { id: "consumption", label: "Споживання", value: `${fmt(result.whPerKm, 0)} Вт·год/км`, note: `${fmt(result.socUsedPct, 0)} % батареї` },
                    { id: "time", label: "Час у русі", value: hm(result.minutes), note: `${fmt(result.km, 0)} км` },
                  ].map((m) => (
                    <div key={m.id}>
                      <dt className="text-[13px] text-dim">{m.label}</dt>
                      <dd data-testid={`text-forecast-${m.id}`} className="num mt-0.5 text-[20px] font-bold tracking-[-.01em]">{m.value}</dd>
                      <dd className="text-[12.5px] text-dim">{m.note}</dd>
                    </div>
                  ))}
                </dl>
              </Surface>

              <Surface className="p-5">
                <h2 className="text-[17px] font-semibold">Чому стільки</h2>
                <div className="mb-6 mt-1 max-w-[70ch] text-[13px] leading-[1.5] text-dim">Внесок кожного чинника відносно еталонних умов: {REFERENCE.speedKmh} км/год, +{REFERENCE.tempC} °C, рівна дорога.</div>
                <div className="space-y-2" data-testid="chart-contributions">
                  {[{ label: "Еталонні умови", kWh: result.baseKWh, socPct: (result.baseKWh / result.energyKWh) * result.socUsedPct, kind: "base" as const },
                    ...result.contributions.map((c) => ({ ...c, label: cap(c.label), kind: "delta" as const })),
                    { label: "Ваш прогноз", kWh: result.energyKWh, socPct: result.socUsedPct, kind: "total" as const }].map((row) => (
                    <div key={row.label} className="grid grid-cols-[104px_1fr_76px] items-center gap-2 text-[13px] sm:grid-cols-[150px_1fr_110px] sm:gap-3">
                      <span className={row.kind === "delta" ? "" : "font-semibold"}>{row.label}</span>
                      <div className="h-3.5 rounded-sm bg-[hsl(var(--secondary)/.7)]">
                        <div className={`h-3.5 rounded-sm ${row.kind === "total" ? "bg-[hsl(var(--primary))]" : row.kind === "base" ? "bg-[hsl(var(--muted-foreground)/.5)]" : row.kWh >= 0 ? "bg-[hsl(var(--accent))]" : "bg-[hsl(var(--ok))]"}`}
                          style={{ width: `${Math.max(1.5, (Math.abs(row.kWh) / maxAbs) * 100)}%` }} />
                      </div>
                      <span className={`text-right num ${row.kind === "delta" ? "" : "font-semibold"}`}>{row.kind === "delta" ? signed(row.kWh, 2) : fmt(row.kWh, 2)} кВт·год</span>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-4 text-[12.5px] text-dim">
                  <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-[hsl(var(--accent))]" />додає витрату</span>
                  <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-[hsl(var(--ok))]" />економить</span>
                </div>
                {result.explanation.length > 0 && (
                  <ul className="mt-5 list-disc space-y-1.5 border-t border-[hsl(var(--border))] pl-5 pt-4 marker:text-[hsl(var(--muted-foreground))]" data-testid="list-explanation">
                    {result.explanation.map((s) => <li key={s} className="text-[13.5px] leading-5">{s}</li>)}
                  </ul>
                )}
              </Surface>

              {reco && <TripRecommendationsCard data={reco} reservePct={result.socArriveMinPct} />}

              <Surface className="overflow-hidden">
                <h2 className="border-b border-[hsl(var(--border))] px-5 py-4 text-[17px] font-semibold">Що буде, якщо</h2>
                <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Таблиця сценаріїв">
                  <table className="w-full text-[13px]" data-testid="table-what-if">
                    <thead className="text-dim">
                      <tr className="border-b border-[hsl(var(--border))]">
                        <th className="px-5 py-2.5 text-left font-medium">Сценарій</th>
                        <th className="px-3 py-2.5 text-right font-medium">Енергія</th>
                        <th className="px-3 py-2.5 text-right font-medium">Зміна</th>
                        <th className="px-3 py-2.5 text-right font-medium">Час</th>
                        <th className="px-5 py-2.5 text-right font-medium">На прибуття</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.whatIf.map((w) => (
                        <tr key={w.id} className="border-b border-[hsl(var(--border)/.6)] last:border-0">
                          <td className="px-5 py-3">{w.label}</td>
                          <td className="px-3 py-3 text-right num whitespace-nowrap">{fmt(w.energyKWh)} кВт·год</td>
                          <td className={`px-3 py-3 text-right num ${w.deltaKWh < 0 ? "font-semibold text-[hsl(var(--ok))]" : ""}`}>{signed(w.deltaKWh)} кВт·год</td>
                          <td className="px-3 py-3 text-right num whitespace-nowrap">{w.deltaMinutes === 0 ? "—" : `${signed(w.deltaMinutes, 0)} хв`}</td>
                          <td className="px-5 py-3 text-right num whitespace-nowrap">{fmt(w.socArrivePct, 0)} %</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Surface>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Battery as a bar: what is left on arrival, what the trip takes, the pessimistic case and the reserve */
function BatteryBar({ start, arrive, worst, reserve }: { start: number; arrive: number; worst: number; reserve: number }) {
  const a = Math.max(arrive, 0), w = Math.max(worst, 0);
  const low = a < reserve;
  return (
    <div className="mt-5" aria-hidden="true">
      <div className="flex items-center">
        <div className="relative h-12 flex-1 overflow-hidden rounded-[7px] border-2 border-[hsl(var(--foreground)/.8)] bg-[hsl(var(--card))] p-[3px]">
          <div className="relative h-full w-full overflow-hidden rounded-[3px]">
            <div className="absolute inset-y-0 bg-[repeating-linear-gradient(135deg,hsl(var(--primary)/.35)_0_5px,transparent_5px_10px)] transition-all duration-500 ease-out" style={{ left: `${a}%`, width: `${Math.max(start - a, 0)}%` }} />
            <div className={`absolute inset-y-0 left-0 transition-all duration-500 ease-out ${low ? "bg-[hsl(var(--destructive))]" : "bg-[hsl(var(--ok))]"}`} style={{ width: `${a}%` }} />
            {w < a && <div className="absolute inset-y-0 w-0.5 bg-[hsl(var(--foreground))] transition-all duration-500 ease-out" style={{ left: `${w}%` }} />}
            <div className="absolute inset-y-0 border-l-2 border-dashed border-[hsl(var(--destructive))]" style={{ left: `${reserve}%` }} />
          </div>
        </div>
        <div className="ml-0.5 h-5 w-1.5 rounded-r-sm bg-[hsl(var(--foreground)/.8)]" />
      </div>
      <div className="relative mt-1.5 h-5 text-[12px] text-dim">
        <span className="absolute left-0">0 %</span>
        <span className="num absolute -translate-x-1/2 font-semibold text-[hsl(var(--foreground))] transition-all duration-500 ease-out" style={{ left: `${Math.min(Math.max(a, 6), 94)}%` }}>{Math.round(a)} %</span>
        <span className="num absolute -translate-x-full" style={{ left: `${Math.min(start, 100)}%` }}>старт {Math.round(start)} %</span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-dim">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-[hsl(var(--ok))]" />залишиться</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rounded-sm bg-[repeating-linear-gradient(135deg,hsl(var(--primary)/.5)_0_2px,transparent_2px_4px)]" />піде на поїздку</span>
        {w < a && <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-0.5 bg-[hsl(var(--foreground))]" />песимістично</span>}
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 border-l-2 border-dashed border-[hsl(var(--destructive))]" />ваш резерв</span>
      </div>
    </div>
  );
}
