// Models and accuracy: models in use, error on the user's history,
// comparison with the simple planner and the parameter registry.
import { CarFront } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { PARAMS, type ParamDef } from "@workspace/energy";
import { EmptyState, HeaderNote, PageHeader, SectionTitle, Surface, ChartFrame } from "@/components/kit";
import { useTrips, useVehicle } from "@/lib/storage";
import { usePersonalization } from "@/lib/use-energy";
import { fmt } from "@/lib/format";
// planner vs the simple planner on all city pairs (research/report/compare_algorithms.ts)
import compareRows from "../../../../research/report/compare_algorithms.json";

const axis = { fontSize: 12, fill: "hsl(var(--muted-foreground))" };
const tooltip = { background: "hsl(var(--card))", border: "1px solid hsl(var(--border))", fontSize: 11 };

const GROUPS: Record<string, string> = {
  physics: "Фізичні сталі і клімат-система", vehicle: "Типові параметри автомобіля", trip: "Типові частини поїздки",
  personalization: "Персоналізація", forecast: "Інтервал прогнозу і запас σ", explanation: "Пояснення",
  "what-if": "Сценарії «що буде, якщо»", recommendation: "Рекомендації", status: "Статус станцій", graph: "Граф коридору",
  search: "Пошук плану", charging: "Заряджання", queue: "Черга на станціях", baseline: "Простий планувальник", replanning: "Перепланування",
};
// order = strength of justification
const ORIGIN: Record<ParamDef["origin"], { label: string; hint: string; tone: string }> = {
  physical: { label: "фізична стала", hint: "загальновідоме значення", tone: "ok" },
  regulation: { label: "норматив", hint: "нормативний документ", tone: "ok" },
  literature: { label: "дослідження", hint: "опубліковане дослідження", tone: "ok" },
  derived: { label: "з даних", hint: "власний розрахунок за відкритими даними", tone: "ok" },
  calibrated: { label: "калібровано", hint: "підібрано на синтетиці, перевірено на VED", tone: "primary" },
  convention: { label: "домовленість", hint: "статистична домовленість", tone: "info" },
  definition: { label: "визначення", hint: "налаштування, на точність не впливає", tone: "info" },
  provisional: { label: "припущення", hint: "прямого джерела немає, вплив перевірено зміною ±50 %", tone: "warn" },
};
const TONE: Record<string, string> = {
  ok: "bg-[hsl(var(--ok)/.16)]", primary: "bg-[hsl(var(--primary)/.14)]", info: "bg-[hsl(var(--info)/.16)]", warn: "bg-[hsl(var(--accent)/.3)]",
};
const LEVELS = { model: "Параметри моделей", setting: "Налаштування і технічні", all: "Усі параметри" } as const;
const CARS: Record<string, string> = { "nissan-leaf-40": "Nissan Leaf 40 кВт·год", "kia-niro-ev-64": "Kia Niro EV 64 кВт·год", "tesla-model-3-sr": "Tesla Model 3 SR" };
interface CompareRow { tempC: number; id: string; both: number; oursFasterN: number; meanGainMin: number; stopsOurs: number; stopsFewer: number; stopsBase: number }

const valueOf = (p: ParamDef) => (typeof p.value === "number" ? fmt(p.value, p.value % 1 ? Math.min(4, String(p.value).split(".")[1]?.length ?? 0) : 0) : p.value.map((x) => fmt(x, x % 1 ? 2 : 0)).join("; ")) + (p.unit ? ` ${p.unit}` : "");

export function ModelsPage() {
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary } = usePersonalization(vehicle, trips);
  const [group, setGroup] = useState("all");
  const [level, setLevel] = useState<keyof typeof LEVELS>("model");

  const params = Object.entries(PARAMS) as [string, ParamDef][];
  const inLevel = params.filter(([, p]) => level === "all" || (p.level ?? "model") === level);
  const counts = inLevel.reduce<Record<string, number>>((m, [, p]) => { m[p.origin] = (m[p.origin] ?? 0) + 1; return m; }, {});
  const shown = inLevel.filter(([, p]) => group === "all" || p.group === group);
  const groups = Object.entries(GROUPS).filter(([g]) => inLevel.some(([, p]) => p.group === g));

  // rolling error (10 trips) with and without personalization
  const curve = useMemo(() => {
    if (!summary) return [];
    const rows = summary.rows.filter((r) => r.reliable);
    return rows.map((_, i) => {
      const w = rows.slice(Math.max(0, i - 9), i + 1);
      const m = (f: (r: typeof w[number]) => number) => w.reduce((s, r) => s + Math.abs(f(r)), 0) / w.length;
      return { n: i + 1, model: +m((r) => r.errorModelPct).toFixed(1), personal: +m((r) => r.errorPersonalPct).toFixed(1) };
    });
  }, [summary]);

  const compare = (compareRows as CompareRow[]).filter((r) => r.tempC === 0);

  return (
    <div className="animate-enter">
      <PageHeader title="Моделі та точність" description="Точність прогнозу, порівняння з простим планувальником і джерела параметрів."
        action={<HeaderNote>Параметрів у реєстрі: <span className="num font-semibold text-[hsl(var(--foreground))]">{params.length}</span></HeaderNote>} />


      <div className="mb-6 grid grid-cols-1 gap-6 xl:grid-cols-[1.1fr_.9fr]">
        <Surface className="p-5">
          <SectionTitle note="MAPE за останніми 10 надійними поїздками.">Точність прогнозу на вашій історії</SectionTitle>
          {!vehicle ? (
            <EmptyState icon={CarFront} title="Автомобіль не обрано" detail="Точність рахується за історією поточного автомобіля." action={<Link href="/vehicle" className="action-secondary">Обрати автомобіль</Link>} />
          ) : !summary || curve.length < 2 ? (
            <EmptyState title="Даних ще замало" detail="Потрібно щонайменше дві надійні поїздки." action={<Link href="/trips" className="action-secondary">Історія поїздок</Link>} />
          ) : (
            <>
              <div className="mb-3 flex flex-wrap gap-6 text-[13.5px]" data-testid="text-models-mape">
                <span>Без історії: <b className="num">{fmt(summary.mapeModelPct)} %</b></span>
                <span>З історією: <b className="num text-[hsl(var(--primary))]">{fmt(summary.mapePersonalLast10Pct ?? summary.mapePersonalPct)} %</b></span>
              </div>
              <ChartFrame className="h-[230px]" testId="chart-learning" label="Похибка прогнозу без історії і з історією залежно від кількості поїздок">
                <ResponsiveContainer>
                  <LineChart data={curve} margin={{ left: -10, right: 12 }}>
                    <CartesianGrid stroke="hsl(var(--border))" strokeDasharray="3 3" />
                    <XAxis dataKey="n" tick={axis} />
                    <YAxis tick={axis} />
                    <Tooltip contentStyle={tooltip} labelFormatter={(n) => `Поїздка ${n}`} formatter={(v) => `${fmt(Number(v))} %`} />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Line isAnimationActive={false} type="monotone" dataKey="model" name="Без історії" stroke="hsl(var(--muted-foreground))" dot={false} strokeWidth={1.5} />
                    <Line isAnimationActive={false} type="monotone" dataKey="personal" name="З історією" stroke="hsl(var(--primary))" dot={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </ChartFrame>
            </>
          )}
        </Surface>

        <Surface className="overflow-hidden">
          <div className="border-b border-[hsl(var(--border))] px-5 py-4">
            <div className="text-[17px] font-semibold">Порівняння з простим планувальником</div>
            <div className="mt-0.5 text-[12.5px] leading-[1.5] text-dim">Усі пари міст довідника, 0 °C, старт з 90 %, резерв 10 %. Простий планувальник заряджає до 80 % на кожній станції, а за потреби до 100 %.</div>
          </div>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Порівняння з простим планувальником">
            <table className="w-full text-[13px]" data-testid="table-benchmark">
              <thead className="text-dim">
                <tr className="border-b border-[hsl(var(--border))]">
                  <th className="px-5 py-2.5 text-left font-medium">Автомобіль</th>
                  <th className="px-3 py-2.5 text-right font-medium">Швидше, % пар</th>
                  <th className="px-3 py-2.5 text-right font-medium">Виграш, хв</th>
                  <th className="px-5 py-2.5 text-right font-medium">Зупинок: EVPredict / менше зупинок / простий</th>
                </tr>
              </thead>
              <tbody>
                {compare.map((r) => (
                  <tr key={r.id} className="border-b border-[hsl(var(--border)/.6)] last:border-0">
                    <td className="px-5 py-2.5">{CARS[r.id] ?? r.id}</td>
                    <td className="px-3 py-2.5 text-right num whitespace-nowrap">{fmt((100 * r.oursFasterN) / r.both)} %</td>
                    <td className="px-3 py-2.5 text-right num whitespace-nowrap">{fmt(r.meanGainMin)}</td>
                    <td className="px-5 py-2.5 text-right num whitespace-nowrap">{fmt(r.stopsOurs, 2)} / {fmt(r.stopsFewer, 2)} / {fmt(r.stopsBase, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-3 text-[12.5px] leading-[1.5] text-dim">«Виграш» – середня різниця загального часу поїздки разом із заряджанням. Нічого не моделюється: порівнюються лише побудовані плани з однаковою витратою енергії на ділянках.</div>
        </Surface>
      </div>

      <Surface className="overflow-hidden">
        <div className="border-b border-[hsl(var(--border))] px-5 py-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="text-[17px] font-semibold">Реєстр параметрів</div>
            <div className="flex flex-wrap gap-2">
              <div role="radiogroup" aria-label="Рівень" className="flex rounded-[10px] bg-[hsl(var(--secondary))] p-1">
                {(Object.keys(LEVELS) as (keyof typeof LEVELS)[]).map((l) => (
                  <button key={l} type="button" role="radio" aria-checked={level === l} data-testid={`button-param-level-${l}`}
                    onClick={() => { setLevel(l); setGroup("all"); }}
                    className={`rounded-[8px] px-3 py-1.5 text-[13px] font-medium transition-colors ${level === l ? "bg-[hsl(var(--card))] text-[hsl(var(--foreground))] shadow-[0_1px_2px_hsl(218_45%_20%/.12)]" : "text-dim hover:text-[hsl(var(--foreground))]"}`}>
                    {LEVELS[l]} <span className="num text-dim">{params.filter(([, p]) => l === "all" || (p.level ?? "model") === l).length}</span>
                  </button>
                ))}
              </div>
              <select aria-label="Група параметрів" className="select-field md:w-60" value={group} onChange={(e) => setGroup(e.target.value)} data-testid="select-param-group">
                <option value="all">Усі групи</option>
                {groups.map(([g, l]) => <option key={g} value={g}>{l}</option>)}
              </select>
            </div>
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px]" aria-label="Походження значень">
            {(Object.keys(ORIGIN) as ParamDef["origin"][]).filter((o) => counts[o]).map((o) => (
              <li key={o} className="flex items-center gap-1.5" title={ORIGIN[o].hint}>
                <span className={`rounded px-1.5 py-0.5 font-medium text-[hsl(var(--foreground))] ${TONE[ORIGIN[o].tone]}`}>{ORIGIN[o].label}</span>
                <span className="text-dim">{ORIGIN[o].hint}, <span className="num">{counts[o]}</span></span>
              </li>
            ))}
          </ul>
        </div>
        <div className="max-h-[520px] overflow-auto" tabIndex={0} role="region" aria-label="Реєстр параметрів">
          <table className="w-full min-w-[760px] table-fixed text-[13px]" data-testid="table-params">
            <colgroup><col className="w-[110px]" /><col className="w-[30%]" /><col className="w-[150px]" /><col /></colgroup>
            <thead className="sticky top-0 bg-[hsl(var(--card))] text-dim">
              <tr className="border-b border-[hsl(var(--border))]">
                <th className="px-5 py-2.5 text-left font-medium">Позначення</th>
                <th className="px-3 py-2.5 text-left font-medium">Параметр</th>
                <th className="px-3 py-2.5 text-right font-medium">Значення</th>
                <th className="px-5 py-2.5 text-left font-medium">Походження</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(([id, p]) => (
                <tr key={id} className="border-b border-[hsl(var(--border)/.6)]">
                  <td className="px-5 py-2 num [overflow-wrap:anywhere]">{p.symbol || "–"}</td>
                  <td className="px-3 py-2">{p.name}</td>
                  <td className="px-3 py-2 text-right num">{valueOf(p)}</td>
                  <td className="px-5 py-2 [overflow-wrap:anywhere]"><span className={`mr-1.5 rounded px-1.5 py-0.5 text-[12px] font-medium text-[hsl(var(--foreground))] ${TONE[ORIGIN[p.origin].tone]}`}>{ORIGIN[p.origin].label}</span>
                    <span className="text-dim">{p.origin === "provisional" ? "перевірено зміною ±50 %" : [p.ref, p.note && p.note[0].toUpperCase() + p.note.slice(1)].filter(Boolean).join(". ")}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Surface>
    </div>
  );
}
