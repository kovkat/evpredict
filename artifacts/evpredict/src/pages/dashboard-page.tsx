// Overview: vehicle, personal model, range estimate, recent trips and saved routes
import { BrainCircuit, CarFront, Route as RouteIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { num } from "@workspace/energy";
import { EmptyState, Notice, Surface } from "@/components/kit";
import { ReachSign } from "@/components/reach-sign";
import { apiFetch } from "@/lib/api";
import { useSession, useTrips, useVehicle } from "@/lib/storage";
import { usePersonalization } from "@/lib/use-energy";
import { personalFactors, rangeKm, tripKmOf, vehicleParams, SOURCE_LABEL } from "@/lib/model";
import { day, fmt, hm, plural } from "@/lib/format";

interface SavedPlan { id: number; fromCity: string; toCity: string; km: number; totalMinutes: number; arriveSocPct: number; createdAt: string }

export function DashboardPage() {
  const user = useSession();
  const vehicle = useVehicle();
  const trips = useTrips(vehicle?.vehicleId);
  const { summary } = usePersonalization(vehicle, trips);
  const [routes, setRoutes] = useState<SavedPlan[]>([]);
  const [cities, setCities] = useState<Record<string, string>>({});

  useEffect(() => {
    apiFetch<SavedPlan[]>("/me/routes").then(setRoutes).catch(() => undefined);
    apiFetch<{ cities: { id: string; name: string }[] }>("/route/cities").then((r) => setCities(Object.fromEntries(r.cities.map((c) => [c.id, c.name])))).catch(() => undefined);
  }, []);

  const p = vehicleParams(vehicle);
  const k = personalFactors(summary);
  const minTrips = num("safetyMinTrips");
  const reliable = summary?.reliableTrips ?? 0;
  const recent = [...trips].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const rows = new Map(summary?.rows.map((r) => [r.id, r]) ?? []);
  const reserve = num("arriveReserveDefaultPct");
  const winter = p ? rangeKm(p, "highway", 0, k.highway) : 0;
  const summer = p ? rangeKm(p, "highway", 20, k.highway) : 0;
  const city = p ? rangeKm(p, "city", 20, k.city) : 0;
  const mape = summary ? summary.mapePersonalLast10Pct ?? summary.mapePersonalPct : null;
  const simulated = trips.filter((t) => t.source === "simulator").length;

  return (
    <div className="animate-enter">
      <div className="mb-7 flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="text-[28px] font-bold leading-[1.15] tracking-[-.015em] md:text-[34px]">{user?.name ? `Вітаємо, ${user.name}` : "Огляд"}</h1>
          <p className="mt-2 max-w-[62ch] text-[14.5px] leading-6 text-dim">
            {vehicle ? <>Ваш автомобіль: <b className="font-semibold text-[hsl(var(--foreground))]">{vehicle.label}</b>, стан батареї <span className="num font-semibold text-[hsl(var(--foreground))]" data-testid="text-metric-vehicle">{fmt(vehicle.sohPct, 0)} %</span>.</> : "Оберіть автомобіль, і прогноз витрати заряду та маршрути рахуватимуться для нього."}
            {summary && reliable >= minTrips && <> Прогноз уже підлаштований під вашу манеру їзди.</>}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Link href="/prediction" className="action-secondary"><BrainCircuit size={16} />Прогноз</Link>
          <Link href="/routes" className="action-primary"><RouteIcon size={16} />Маршрут</Link>
        </div>
      </div>

      {vehicle && reliable < minTrips && (
        <div className="mb-6">
          <Notice tone="warn">
            Прогноз поки загальний для моделі авто. Додайте ще {minTrips - reliable} {plural(minTrips - reliable, ["поїздку", "поїздки", "поїздок"])}, і він підлаштується під вашу манеру їзди. <Link href="/trips" className="font-semibold underline underline-offset-2">Додати поїздки</Link>
          </Notice>
        </div>
      )}

      {!vehicle ? (
        <Surface className="mb-6">
          <EmptyState icon={CarFront} title="Автомобіль ще не обрано" detail="Модель з довідника і стан батареї потрібні для будь-якого прогнозу." action={<Link href="/vehicle" className="action-primary">Обрати автомобіль</Link>} />
        </Surface>
      ) : p && (
        <div className="mb-8 grid grid-cols-1 gap-6 xl:grid-cols-[1.45fr_1fr]">
          <div className="space-y-6">
        <Link href="/consumption" className="block" data-testid="link-metric-range">
          <Surface className="p-5 transition-colors hover:border-[hsl(var(--primary)/.5)] md:p-6">
            <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
              <div>
                <div className="text-[13.5px] text-dim">Запас ходу трасою на повному заряді, до резерву {fmt(reserve, 0)} %</div>
                <div className="mt-1 flex items-baseline gap-3">
                  <span className="display num text-[44px] font-bold leading-none tracking-[-.02em]" data-testid="text-metric-range">{fmt(winter, 0)} км</span>
                  <span className="text-[14px] text-dim">взимку, 0 °C</span>
                </div>
              </div>
              <dl className="flex gap-8 text-[13.5px]">
                <div><dt className="text-dim">Влітку, +20 °C</dt><dd className="num mt-0.5 text-[20px] font-semibold">{fmt(summer, 0)} км</dd></div>
                <div><dt className="text-dim">Містом, +20 °C</dt><dd className="num mt-0.5 text-[20px] font-semibold">{fmt(city, 0)} км</dd></div>
              </dl>
            </div>
            <RangeRoad winter={winter} summer={summer} />
          </Surface>
        </Link>
          <section>
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="text-[17px] font-semibold">Точність прогнозу</h2>
              <Link href="/models" className="text-[13.5px] font-medium text-[hsl(var(--primary))] hover:underline">Деталі</Link>
            </div>
            <Surface className="p-5">
              {summary && mape !== null ? (
                <>
                  <div className="text-[13.5px] text-dim">Середня похибка витрати заряду на ваших поїздках</div>
                  <ErrorBar label="З вашою історією" value={mape} max={Math.max(summary.mapeModelPct, mape, 1)} tone="primary" testId="mape" />
                  <ErrorBar label="Без історії, лише модель авто" value={summary.mapeModelPct} max={Math.max(summary.mapeModelPct, mape, 1)} tone="muted" />
                  <div className="mt-3 text-[12.5px] text-dim">Навчено на {summary.reliableTrips} {plural(summary.reliableTrips, ["поїздці", "поїздках", "поїздках"])}, коефіцієнт манери їзди k = <span className="num">{fmt(summary.personalFactor, 3)}</span>.</div>
                </>
              ) : (
                <div className="text-[13.5px] text-dim">З'явиться після перших поїздок: порівняємо прогноз із фактичною витратою. <span className="hidden" data-testid="text-metric-mape">—</span></div>
              )}
            </Surface>
          </section>
          </div>
          <ReachSign winterKm={winter} summerKm={summer} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.25fr_1fr]">
        <section>
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-[17px] font-semibold">Останні поїздки</h2>
            <Link href="/trips" className="text-[13.5px] font-medium text-[hsl(var(--primary))] hover:underline">Уся історія, <span className="num" data-testid="text-metric-trips">{trips.length}</span></Link>
          </div>
          <Surface className="overflow-hidden">
            {recent.length === 0 ? (
              <div className="px-5 py-6 text-[13.5px] text-dim">Поїздок ще немає. Додайте їх вручну, з CSV або змоделюйте.</div>
            ) : (
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Таблиця останніх поїздок"><table className="w-full whitespace-nowrap text-[13.5px]" data-testid="table-recent-trips">
                <thead>
                  <tr className="border-b border-[hsl(var(--border))] text-left text-[12.5px] text-dim">
                    <th className="px-5 py-2.5.5 font-medium">Дата</th>
                    <th className="px-3 py-2.5.5 text-right font-medium">Відстань</th>
                    <th className="px-3 py-2.5.5 text-right font-medium">Витрачено</th>
                    <th className="hidden px-3 py-2.5.5 font-medium sm:table-cell">Джерело</th>
                    <th className="px-5 py-2.5.5 text-right font-medium">Похибка</th>
                  </tr>
                </thead>
                <tbody>
                  {recent.map((t) => {
                    const r = rows.get(t.id);
                    return (
                      <tr key={t.id} className="border-b border-[hsl(var(--border)/.6)] last:border-0">
                        <td className="num px-5 py-2.5">{day(t.date)}</td>
                        <td className="num px-3 py-2.5 text-right">{fmt(tripKmOf(t))} км</td>
                        <td className="num px-3 py-2.5 text-right">{fmt(t.actualKWh, 2)} кВт·год</td>
                        <td className="hidden px-3 py-2.5 text-dim sm:table-cell">{SOURCE_LABEL[t.source]}</td>
                        <td className="num px-5 py-2.5 text-right">{r ? `${fmt(r.errorPersonalPct)} %` : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table></div>
            )}
          </Surface>
          {simulated > 0 && <div className="mt-2 text-[12.5px] text-dim">Змодельованих поїздок в історії: {simulated} з {trips.length}.</div>}
        </section>
          <section>
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="text-[17px] font-semibold">Збережені маршрути</h2>
              <Link href="/routes" className="text-[13.5px] font-medium text-[hsl(var(--primary))] hover:underline">Новий маршрут</Link>
            </div>
            {routes.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[hsl(var(--border))] px-5 py-5 text-[13.5px] text-dim">Тут з'являться маршрути, які ви збережете після планування.</div>
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2">
                {routes.slice(0, 4).map((r) => (
                  <li key={r.id} className="sign px-4 py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="display text-[17px] font-bold">{cities[r.toCity] ?? r.toCity}</span>
                      <span className="num text-[17px] font-bold">{fmt(r.km, 0)}</span>
                    </div>
                    <div className="mt-0.5 flex justify-between gap-3 text-[12.5px] text-white/90">
                      <span>з міста {cities[r.fromCity] ?? r.fromCity}</span>
                      <span className="num">{hm(r.totalMinutes)}, {fmt(r.arriveSocPct, 0)} %</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
      </div>
    </div>
  );
}

function ErrorBar({ label, value, max, tone, testId }: { label: string; value: number; max: number; tone: "primary" | "muted"; testId?: string }) {
  return (
    <div className="mt-3">
      <div className="flex justify-between text-[13.5px]">
        <span>{label}</span>
        <span className="num font-semibold" data-testid={testId ? `text-metric-${testId}` : undefined}>{fmt(value)} %</span>
      </div>
      <div className="mt-1.5 h-2 rounded-full bg-[hsl(var(--secondary))]">
        <div className={`h-2 rounded-full ${tone === "primary" ? "bg-[hsl(var(--primary))]" : "bg-[hsl(var(--muted-foreground)/.5)]"}`} style={{ width: `${Math.max((value / max) * 100, 2)}%` }} />
      </div>
    </div>
  );
}

/** Range drawn as a road with kilometre posts */
function RangeRoad({ winter, summer }: { winter: number; summer: number }) {
  const step = summer > 220 ? 50 : 25;
  const max = Math.ceil((summer * 1.08) / step) * step;
  const posts = Array.from({ length: Math.floor(max / step) + 1 }, (_, i) => i * step);
  const x = (km: number) => `${(km / max) * 100}%`;
  return (
    <div className="mt-5" aria-hidden="true">
      <div className="relative h-5 text-[12px] font-semibold">
        <span className="absolute -translate-x-full pr-1.5 text-[hsl(var(--ok))]" style={{ left: x(winter) }}>0 °C</span>
        <span className="absolute pl-1.5 text-[hsl(var(--ok))]" style={{ left: x(summer) }}>+20 °C</span>
      </div>
      <div className="relative h-10 overflow-hidden rounded-[10px] bg-[#434b57]">
        <div className="absolute inset-y-0 left-0 bg-[linear-gradient(90deg,hsl(var(--ok)/.85),hsl(160_62%_40%/.9))] dark:bg-[hsl(var(--ok)/.55)]" style={{ width: x(winter) }} />
        <div className="absolute inset-y-0 bg-[repeating-linear-gradient(135deg,hsl(var(--ok)/.6)_0_6px,transparent_6px_12px)]" style={{ left: x(winter), width: `calc(${x(summer)} - ${x(winter)})` }} />
        <div className="lane absolute left-0 right-0 top-1/2 -translate-y-1/2" />
        <div className="absolute inset-x-0 top-[4px] h-[2px] bg-white/70" />
        <div className="absolute inset-x-0 bottom-[4px] h-[2px] bg-white/70" />
      </div>
      <div className="relative mt-1.5 h-5 text-[12px] text-dim">
        {posts.map((km) => (
          <span key={km} className="num absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full" style={{ left: x(km) }}>{km}</span>
        ))}
      </div>
    </div>
  );
}
