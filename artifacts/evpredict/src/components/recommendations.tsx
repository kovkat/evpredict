// Recommendations: each change comes with what it saves and what it costs.
import type { RouteRecommendation, RouteRecommendations, TripRecommendations } from "@workspace/energy";
import { Link } from "wouter";
import { Notice, Surface } from "@/components/kit";
import { fmt, hm, signed } from "@/lib/format";

const minutes = (m: number) => (Math.abs(m) < 0.5 ? "без втрати часу" : `${signed(m, 0)} хв`);

export function TripRecommendationsCard({ data, reservePct }: { data: TripRecommendations; reservePct: number }) {
  const { fix, items, speedTable, notEstimated } = data;
  return (
    <Surface className="overflow-hidden" data-testid="card-trip-recommendations">
      <h2 className="border-b border-[hsl(var(--border))] px-5 py-4 text-[17px] font-semibold">Як витратити менше</h2>
      <div className="space-y-4 px-5 py-4">
        {data.goal === "reach" && fix && (
          <Notice tone="warn" testId="text-reco-fix">
            Щоб доїхати з резервом {fmt(reservePct, 0)} %: <b>{fix.label.toLowerCase()}</b>. Це {minutes(fix.deltaMinutes)},
            за песимістичною оцінкою ви прибудете з {fmt(fix.socArriveWorstPct, 0)} %.
          </Notice>
        )}
        {data.needsCharging && (
          <Notice tone="warn" testId="text-reco-charging">
            Навіть з усіма змінами нижче за песимістичною оцінкою заряд на прибуття буде меншим за резерв {fmt(reservePct, 0)} %. Надійніше <Link href="/route" className="font-medium text-[hsl(var(--primary))] hover:underline">спланувати зарядну зупинку</Link>.
          </Notice>
        )}
        {items.length === 0 && !data.needsCharging && (
          <p className="text-[13.5px] text-dim">Для цієї поїздки помітної економії (від 1 % батареї) немає.</p>
        )}
        {items.length > 0 && (
          <ul className="divide-y divide-[hsl(var(--border)/.6)]" data-testid="list-recommendations">
            {items.map((r) => (
              <li key={r.ids.join()} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 first:pt-0">
                <span className="text-[13.5px]">
                  {r.label}
                  <span className="ml-2 text-[12px] text-dim">{r.basis === "history" ? "за вашими поїздками" : "за моделлю"}</span>
                </span>
                <span className="num text-[13px] whitespace-nowrap">
                  <b className="text-[hsl(var(--ok))]">−{fmt(r.savedSocPct, 0)} %</b> батареї ({signed(r.deltaKWh)} кВт·год), {minutes(r.deltaMinutes)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {speedTable.length > 0 && (
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Таблиця швидкостей">
            <table className="w-full text-[13px]" data-testid="table-reco-speed">
              <thead className="text-dim">
                <tr className="border-b border-[hsl(var(--border))]">
                  <th className="py-2 text-left font-medium">Швидкість трасою</th>
                  <th className="px-3 py-2 text-right font-medium">Енергія</th>
                  <th className="px-3 py-2 text-right font-medium">Час у русі</th>
                  <th className="py-2 text-right font-medium">На прибуття</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-[hsl(var(--border)/.6)] text-dim">
                  <td className="py-2">як зараз</td>
                  <td className="px-3 py-2 text-right num">{fmt(data.base.energyKWh)} кВт·год</td>
                  <td className="px-3 py-2 text-right num">{hm(data.base.minutes)}</td>
                  <td className="py-2 text-right num">{fmt(data.base.socArrivePct, 0)} %</td>
                </tr>
                {speedTable.map((s) => (
                  <tr key={s.speedKmh} className="border-b border-[hsl(var(--border)/.6)] last:border-0">
                    <td className="py-2 num">{s.speedKmh} км/год</td>
                    <td className="px-3 py-2 text-right num">{fmt(s.energyKWh)} кВт·год</td>
                    <td className="px-3 py-2 text-right num">{hm(s.minutes)}</td>
                    <td className="py-2 text-right num">{fmt(s.socArrivePct, 0)} %</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {notEstimated.length > 0 && (
          <p className="text-[12.5px] leading-5 text-dim" data-testid="text-reco-not-estimated">
            Не оцінено: {notEstimated.map((n) => `${n.id === "driving-style" ? "стиль водіння" : n.id === "cabin-temp" ? "клімат-система" : "швидкість"} (${n.reason})`).join("; ")}.
          </p>
        )}
      </div>
    </Surface>
  );
}

const KIND = { "route-speed": "повільніше трасою", "start-soc": "більший заряд перед виїздом", departure: "інший час виїзду" } as const;

const routeEffect = (r: RouteRecommendation, base: RouteRecommendations["base"]) => {
  const parts = [r.makesSafe ? "план із запасом" : null, `${hm(r.totalMinutes)} у дорозі (${signed(r.deltaMinutes, 0)} хв)`,
    r.stops !== base.stops ? `зупинок: ${r.stops} замість ${base.stops}` : null, `мінімум заряду ${fmt(r.minSocPct, 0)} %`];
  return parts.filter(Boolean).join(", ");
};

export function RouteRecommendationsCard({ data, loading, onApply }: { data: RouteRecommendations | null; loading: boolean; onApply: (r: RouteRecommendation) => void }) {
  if (!data) return loading ? <Surface className="p-5 text-[13.5px] text-dim">Перевіряємо інші варіанти поїздки</Surface> : null;
  return (
    <Surface className="overflow-hidden" data-testid="card-route-recommendations">
      <h2 className="border-b border-[hsl(var(--border))] px-5 py-4 text-[17px] font-semibold">{data.goal === "reach" ? "Як доїхати із запасом" : "Як доїхати швидше"}</h2>
      <div className="px-5 py-4">
        {data.items.length === 0 ? (
          <p className="text-[13.5px] text-dim" data-testid="text-route-reco-empty">
            {data.goal === "reach"
              ? data.checkedKinds.length ? `Перевірено: ${data.checkedKinds.map((k) => KIND[k]).join(", ")}. Жодна зміна не дає плану із запасом.` : "Змін, які можна перевірити, немає: заряд на старті вже повний."
              : `Перевірено ${data.checked} ${data.checked === 1 ? "варіант" : "варіантів"}: жоден не скорочує поїздку хоча б на 5 хв.`}
          </p>
        ) : (
          <ul className="divide-y divide-[hsl(var(--border)/.6)]" data-testid="list-route-recommendations">
            {data.items.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div>
                  <div className="text-[13.5px] font-medium">{r.label}</div>
                  <div className="num mt-0.5 text-[12.5px] text-dim">{routeEffect(r, data.base)}</div>
                </div>
                <button type="button" className="action-secondary" data-testid={`button-apply-${r.id}`} onClick={() => onApply(r)}>Застосувати</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Surface>
  );
}
