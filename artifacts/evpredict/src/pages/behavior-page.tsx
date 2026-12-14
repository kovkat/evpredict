// Driver profile: personal factors, actual/model spread, safety factor and interval,
// mileage structure from the vehicle's history.
import { CarFront, History } from "lucide-react";
import { useMemo } from "react";
import { Link } from "wouter";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { num, list, predictionInterval, safetyFromHistory } from "@workspace/energy";
import { EmptyState, HeaderNote, PageHeader, SectionTitle, StatStrip, Surface, ChartFrame } from "@/components/kit";
import { useTrips, useVehicle } from "@/lib/storage";
import { usePersonalization } from "@/lib/use-energy";
import { ROADS, ROAD_LABEL, roadKmOf, tripKmOf } from "@/lib/model";
import { fmt, plural, signed } from "@/lib/format";

const axis = { fontSize: 12, fill: "hsl(var(--muted-foreground))" };
const tooltip = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 11 };
const vsModel = (k: number) => (k >= 1 ? `на ${fmt((k - 1) * 100, 0)} % більше за модель` : `на ${fmt((1 - k) * 100, 0)} % менше за модель`);

/** embedded: shown as a tab of the consumption page, without its own header */
export function BehaviorPage({ embedded = false }: { embedded?: boolean } = {}) {
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary, error } = usePersonalization(vehicle, trips);

  const mix = useMemo(() => {
    const km = Object.fromEntries(ROADS.map((r) => [r, trips.reduce((s, t) => s + roadKmOf(t, r), 0)])) as Record<string, number>;
    const speed = Object.fromEntries(ROADS.map((r) => {
      const parts = trips.flatMap((t) => t.trip.parts.filter((p) => p.type === r && p.km > 0));
      const dist = parts.reduce((s, p) => s + p.km, 0), hours = parts.reduce((s, p) => s + p.km / p.speedKmh, 0);
      return [r, hours > 0 ? dist / hours : NaN];
    })) as Record<string, number>;
    const total = trips.reduce((s, t) => s + tripKmOf(t), 0);
    const temp = trips.length ? trips.reduce((s, t) => s + t.trip.tempC, 0) / trips.length : NaN;
    return { km, speed, total, temp };
  }, [trips]);

  // actual/model histogram, step 0.05
  const histogram = useMemo(() => {
    if (!summary) return [];
    const bins = new Map<number, number>();
    for (const r of summary.ratios) { const b = Math.round(r * 20) / 20; bins.set(b, (bins.get(b) ?? 0) + 1); }
    const keys = [...bins.keys()];
    if (!keys.length) return [];
    const out = [];
    for (let b = Math.min(...keys); b <= Math.max(...keys) + 1e-9; b = Math.round((b + 0.05) * 100) / 100) out.push({ b: fmt(b, 2), n: bins.get(b) ?? 0 });
    return out;
  }, [summary]);

  const header = embedded ? null : (
    <PageHeader title="Профіль водія" description="Як ви їздите порівняно з моделлю."
      action={<HeaderNote>{summary ? `За ${summary.trips} ${plural(summary.trips, ["поїздкою", "поїздками", "поїздками"])}` : "Профіль порожній"}</HeaderNote>} />
  );

  if (!vehicle) {
    return <div className="animate-enter">{header}<Surface><EmptyState icon={CarFront} title="Автомобіль не обрано" detail="Профіль водія будується окремо для кожного автомобіля." action={<Link href="/vehicle" className="action-secondary">Обрати автомобіль</Link>} /></Surface></div>;
  }
  if (!summary) {
    return (
      <div className="animate-enter">{header}
        <Surface><EmptyState icon={History} title={error ? "Не вдалося обчислити профіль" : "Поїздок ще немає"} detail={error || "Профіль з'явиться після перших поїздок: додайте їх вручну або імпортуйте CSV."}
          action={<Link href="/trips" className="action-secondary" data-testid="link-behavior-trips">Історія поїздок</Link>} /></Surface>
      </div>
    );
  }

  const enough = summary.reliableTrips >= num("safetyMinTrips");
  const sigma = safetyFromHistory(summary.personalFactor, summary.ratios);
  const [lo, hi] = predictionInterval(summary.personalFactor, summary.ratios);
  const [qLo, qHi] = list("intervalQuantiles");
  const kChart = summary.rows.map((r, i) => ({ n: i + 1, k: +r.kAfter.toFixed(3) }));

  return (
    <div className="animate-enter">
      {header}
      <StatStrip items={[
        { id: "k", label: "Персональний коефіцієнт", value: fmt(summary.personalFactor, 3), note: `ви витрачаєте ${vsModel(summary.personalFactor)}`, accent: true },
        { id: "reliable", label: "Надійні поїздки", value: `${summary.reliableTrips} з ${summary.trips}`, note: `зниження заряду щонайменше ${num("minSocDropPct")} %` },
        { id: "sigma", label: "Запас для маршрутів", value: `${signed((sigma - 1) * 100, 0)} %`, note: enough ? "стільки заряду план маршруту додає до прогнозу" : `типовий, доки надійних поїздок менше ${num("safetyMinTrips")}` },
        { id: "interval", label: "Розкид прогнозу", value: `${signed((lo - 1) * 100, 0)}…${signed((hi - 1) * 100, 0)} %`, note: summary.ratios.length >= num("intervalMinTrips") ? `у ${Math.round((qHi - qLo) * 10)} з 10 поїздок витрата в цих межах` : "типовий, історії замало" },
      ]} />

      <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-[.9fr_1.1fr]">
        <Surface className="p-5">
          <SectionTitle note={enough ? undefined : `З'являться, коли надійних поїздок буде ${num("safetyMinTrips")}; до того використовується спільний k.`}>Коефіцієнти за типами доріг</SectionTitle>
          <div className="space-y-4" data-testid="list-road-factors">
            {ROADS.map((r) => {
              const v = enough ? summary.roadFactors[r] : summary.personalFactor;
              return (
                <div key={r}>
                  <div className="mb-1 flex justify-between text-[13.5px]"><span className="font-semibold">{ROAD_LABEL[r]}</span><span className="num">{fmt(v, 3)}</span></div>
                  <div className="relative h-2 rounded bg-[hsl(var(--secondary)/.7)]">
                    <div className="absolute top-0 h-2 rounded bg-[hsl(var(--primary)/.8)]" style={{ left: "0%", width: `${Math.min(100, (v / 2) * 100)}%` }} />
                    <div className="absolute -top-1 h-4 w-px bg-[hsl(var(--foreground))]" style={{ left: "50%" }} title="k = 1, як у моделі" />
                  </div>
                  <div className="mt-1 text-[12px] text-dim">{vsModel(v)}</div>
                </div>
              );
            })}
          </div>
        </Surface>
        <Surface className="p-5">
          <SectionTitle note="Фактична витрата відносно прогнозу моделі. Лінія – ваш коефіцієнт.">Розкид споживання відносно моделі</SectionTitle>
          <ChartFrame className="h-[220px]" testId="chart-ratios" label="Гістограма відношень фактичної витрати до прогнозу за вашими поїздками">
            <ResponsiveContainer>
              <BarChart data={histogram} margin={{ left: -14, right: 12 }}>
                <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                <XAxis dataKey="b" tick={axis} />
                <YAxis allowDecimals={false} tick={axis} />
                <Tooltip contentStyle={tooltip} formatter={(v) => [`${v}`, "поїздок"]} />
                <ReferenceLine x={fmt(Math.round(summary.personalFactor * 20) / 20, 2)} stroke="hsl(var(--foreground))" />
                <Bar isAnimationActive={false} dataKey="n" fill="hsl(var(--primary) / .75)" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Surface>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_.9fr]">
        <Surface className="p-5">
          <SectionTitle>Як уточнювався ваш коефіцієнт</SectionTitle>
          <ChartFrame className="h-[220px]" testId="chart-k" label="Як змінювався персональний коефіцієнт від поїздки до поїздки">
            <ResponsiveContainer>
              <LineChart data={kChart} margin={{ left: -6, right: 12 }}>
                <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                <XAxis dataKey="n" tick={axis} />
                <YAxis domain={["auto", "auto"]} tick={axis} tickFormatter={(v: number) => fmt(v, 2)} />
                <Tooltip contentStyle={tooltip} labelFormatter={(n) => `Поїздка ${n}`} />
                <ReferenceLine y={1} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" />
                <Line isAnimationActive={false} type="monotone" dataKey="k" name="k" stroke="hsl(var(--primary))" dot={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Surface>
        <Surface className="overflow-hidden">
          <div className="border-b border-[hsl(var(--border))] px-5 py-4 text-[17px] font-semibold">Структура пробігу</div>
          <table className="w-full text-[13px]" data-testid="table-mix">
            <thead className="text-dim">
              <tr className="border-b border-[hsl(var(--border))]">
                <th className="px-5 py-2.5 text-left font-medium">Тип дороги</th>
                <th className="px-3 py-2.5 text-right font-medium">Пробіг</th>
                <th className="px-3 py-2.5 text-right font-medium">Частка</th>
                <th className="px-5 py-2.5 text-right font-medium">Сер. швидкість</th>
              </tr>
            </thead>
            <tbody>
              {ROADS.map((r) => (
                <tr key={r} className="border-b border-[hsl(var(--border)/.6)]">
                  <td className="px-5 py-2.5">{ROAD_LABEL[r]}</td>
                  <td className="px-3 py-2.5 text-right num whitespace-nowrap">{fmt(mix.km[r], 0)} км</td>
                  <td className="px-3 py-2.5 text-right num whitespace-nowrap">{mix.total > 0 ? `${fmt((mix.km[r] / mix.total) * 100, 0)} %` : "—"}</td>
                  <td className="px-5 py-2.5 text-right num whitespace-nowrap">{Number.isFinite(mix.speed[r]) ? `${fmt(mix.speed[r], 0)} км/год` : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-5 py-3 text-[12.5px] leading-[1.5] text-dim">
            Усього {fmt(mix.total, 0)} км, середня поїздка {fmt(mix.total / trips.length, 1)} км, середня температура повітря {fmt(mix.temp, 0)} °C.
          </div>
        </Surface>
      </div>
    </div>
  );
}
