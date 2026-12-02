// Battery: capacity, range with personal factors,
// actual consumption and energy from trip history.
import { BatteryCharging, CarFront } from "lucide-react";
import { useMemo } from "react";
import { Link } from "wouter";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { num } from "@workspace/energy";
import { EmptyState, HeaderNote, PageHeader, SectionTitle, StatStrip, Surface, ChartFrame } from "@/components/kit";
import { useTrips, useVehicle } from "@/lib/storage";
import { usePersonalization } from "@/lib/use-energy";
import { ROADS, ROAD_LABEL, personalFactors, rangeKm, tripKmOf, vehicleParams } from "@/lib/model";
import { fmt, plural } from "@/lib/format";

const axis = { fontSize: 12, fill: "hsl(var(--muted-foreground))" };
const tooltip = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 11 };
const COLORS: Record<string, string> = { city: "hsl(var(--ok))", suburban: "hsl(var(--accent))", highway: "hsl(var(--primary))" };
const TEMPS = [-20, -15, -10, -5, 0, 5, 10, 15, 20, 25, 30, 35];
const TABLE_TEMPS = [-10, 0, 10, 20, 30];

/** embedded: shown as a tab of the consumption page, without its own header */
export function BatteryPage({ embedded = false }: { embedded?: boolean } = {}) {
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary } = usePersonalization(vehicle, trips);
  const p = vehicleParams(vehicle);
  const k = personalFactors(summary);
  const reserve = num("arriveReserveDefaultPct");

  const rangeCurve = useMemo(() => (p ? TEMPS.map((t) => ({ t, ...Object.fromEntries(ROADS.map((r) => [r, Math.round(rangeKm(p, r, t, k[r], reserve))])) })) : []), [p, k, reserve]);

  // actual consumption vs air temperature
  const consumption = useMemo(() => trips.filter((r) => r.actualKWh > 0 && tripKmOf(r) > 0)
    .map((r) => ({ t: r.trip.tempC, wh: (r.actualKWh * 1000) / tripKmOf(r), km: tripKmOf(r), sim: r.source === "simulator" })), [trips]);
  const byTemp = useMemo(() => {
    const bins = new Map<number, { sum: number; km: number; n: number }>();
    for (const c of consumption) {
      const b = Math.floor(c.t / 10) * 10;
      const x = bins.get(b) ?? { sum: 0, km: 0, n: 0 };
      x.sum += c.wh * c.km; x.km += c.km; x.n += 1;
      bins.set(b, x);
    }
    return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([b, x]) => ({ bin: `${fmt(b, 0)}…${fmt(b + 10, 0)} °C`, wh: Math.round(x.sum / x.km), n: x.n }));
  }, [consumption]);

  if (!vehicle || !p) {
    return (
      <div className="animate-enter">
        {!embedded && <PageHeader title="Батарея" description="Стан батареї і запас ходу в різну погоду." />}
        <Surface><EmptyState icon={CarFront} title="Автомобіль не обрано" detail="Оберіть модель і вкажіть стан батареї." action={<Link href="/vehicle" className="action-secondary">Обрати автомобіль</Link>} /></Surface>
      </div>
    );
  }

  const availableKWh = p.usableKWh;
  const totalKWh = trips.reduce((s, r) => s + r.actualKWh, 0);
  const totalKm = trips.reduce((s, r) => s + tripKmOf(r), 0);
  const cycles = totalKWh / availableKWh;
  const simulated = trips.filter((r) => r.source === "simulator").length;
  const avgWh = totalKm > 0 ? (totalKWh * 1000) / totalKm : NaN;

  return (
    <div className="animate-enter">
{!embedded && (<PageHeader
        title="Батарея"
        description="Стан батареї і запас ходу в різну погоду."
        action={<HeaderNote>{summary ? `Персоналізовано за ${summary.reliableTrips} ${plural(summary.reliableTrips, ["надійною поїздкою", "надійними поїздками", "надійними поїздками"])}` : "Фізична модель, історії ще немає"}</HeaderNote>}
      />)}

      <StatStrip items={[
        { id: "soh", label: "Стан батареї (SoH)", value: `${fmt(vehicle.sohPct, 0)} %`, note: "задано вручну за діагностикою", href: "/vehicle", accent: true },
        { id: "capacity", label: "Доступна ємність", value: `${fmt(availableKWh)} кВт·год`, note: `з ${fmt(vehicle.usableKWh)} кВт·год нової батареї` },
        { id: "cycles", label: "Еквівалентні цикли", value: fmt(cycles, 1), note: `${fmt(totalKWh, 0)} кВт·год за ${trips.length} ${plural(trips.length, ["поїздку", "поїздки", "поїздок"])}` },
        { id: "avg-consumption", label: "Середнє споживання", value: Number.isFinite(avgWh) ? `${fmt(avgWh, 0)} Вт·год/км` : "—", note: totalKm > 0 ? `фактично за ${fmt(totalKm, 0)} км` : "з'явиться після першої поїздки" },
      ]} />

      <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-[1.25fr_.75fr]">
        <Surface className="p-5">
          <SectionTitle note={`Рівна дорога, від повного заряду до резерву ${reserve} %.`}>Запас ходу залежно від температури, км</SectionTitle>
          <ChartFrame className="h-[260px]" testId="chart-range" label="Запас ходу залежно від температури для міста, приміської дороги і траси; ті самі значення в таблиці поруч">
            <ResponsiveContainer>
              <LineChart data={rangeCurve} margin={{ left: -6, right: 12 }}>
                <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                <XAxis dataKey="t" tick={axis} tickFormatter={(t: number) => `${fmt(t, 0)}°`} />
                <YAxis tick={axis} />
                <Tooltip contentStyle={tooltip} labelFormatter={(t) => `${fmt(Number(t), 0)} °C`} formatter={(v) => `${v} км`} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                {ROADS.map((r) => <Line key={r} isAnimationActive={false} type="monotone" dataKey={r} name={ROAD_LABEL[r]} stroke={COLORS[r]} dot={false} strokeWidth={2} />)}
              </LineChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Surface>
        <Surface className="overflow-hidden">
          <div className="border-b border-[hsl(var(--border))] px-5 py-4 text-[17px] font-semibold">Запас ходу, км</div>
          <table className="w-full text-[13px]" data-testid="table-range">
            <thead className="text-dim">
              <tr className="border-b border-[hsl(var(--border))]">
                <th className="px-5 py-2.5 text-left font-medium">Повітря</th>
                {ROADS.map((r) => <th key={r} className="px-3 py-2.5 text-right font-medium">{ROAD_LABEL[r]}</th>)}
              </tr>
            </thead>
            <tbody>
              {TABLE_TEMPS.map((t) => (
                <tr key={t} className="border-b border-[hsl(var(--border)/.6)] last:border-0">
                  <td className="px-5 py-2.5 num">{t > 0 ? "+" : ""}{fmt(t, 0)} °C</td>
                  {ROADS.map((r) => <td key={r} className="px-3 py-2.5 text-right num whitespace-nowrap">{fmt(rangeKm(p, r, t, k[r], reserve), 0)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="px-5 py-3 text-[12.5px] leading-[1.5] text-dim">
            {summary ? `Коефіцієнти: місто ${fmt(k.city, 2)}, приміська ${fmt(k.suburban, 2)}, траса ${fmt(k.highway, 2)}.` : "Без історії поїздок використовується модель без персоналізації (k = 1)."}
          </div>
        </Surface>
      </div>

      {consumption.length === 0 ? (
        <Surface><EmptyState icon={BatteryCharging} title="Фактичних даних ще немає" detail="Після перших поїздок тут з'явиться ваше фактичне споживання залежно від температури."
          action={<Link href="/trips" className="action-secondary">Додати поїздки</Link>} /></Surface>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <Surface className="p-5">
            <SectionTitle note={simulated ? `З них змодельовано: ${simulated}.` : "Кожна точка – поїздка з вашої історії."}>Фактичне споживання поїздок, Вт·год/км</SectionTitle>
            <ChartFrame className="h-[240px]" testId="chart-consumption" label="Фактичне споживання кожної поїздки залежно від температури повітря">
              <ResponsiveContainer>
                <ScatterChart margin={{ left: -6, right: 12 }}>
                  <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                  <XAxis type="number" dataKey="t" name="Температура" unit=" °C" tick={axis} />
                  <YAxis type="number" dataKey="wh" name="Споживання" tick={axis} />
                  <ZAxis range={[24, 24]} />
                  <Tooltip contentStyle={tooltip} formatter={(v) => fmt(Number(v), 0)} />
                  <Scatter isAnimationActive={false} data={consumption} fill="hsl(var(--primary))" fillOpacity={0.6} />
                </ScatterChart>
              </ResponsiveContainer>
            </ChartFrame>
          </Surface>
          <Surface className="p-5">
            <SectionTitle note="Середнє, зважене за пробігом, у діапазонах температури по 10 °C.">Споживання за температурою</SectionTitle>
            <ChartFrame className="h-[240px]" testId="chart-consumption-temp" label="Середнє споживання за діапазонами температури по 10 °C">
              <ResponsiveContainer>
                <BarChart data={byTemp} margin={{ left: -6, right: 12 }}>
                  <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                  <XAxis dataKey="bin" tick={axis} />
                  <YAxis tick={axis} />
                  <Tooltip contentStyle={tooltip} formatter={(v, _n, item) => [`${v} Вт·год/км (${(item.payload as { n: number }).n} поїздок)`, "Споживання"]} />
                  <Bar isAnimationActive={false} dataKey="wh" fill="hsl(var(--primary) / .75)" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartFrame>
          </Surface>
        </div>
      )}

    </div>
  );
}
