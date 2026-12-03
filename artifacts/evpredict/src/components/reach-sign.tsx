// Direction sign: which regional centres the car reaches on one full charge.
// Road distance is estimated as the straight line times the circuity factor.
import { PlugZap } from "lucide-react";
import { useState } from "react";
import { Link } from "wouter";
import { UA_CITIES, haversineKm, num } from "@workspace/energy";
import { fmt } from "@/lib/format";

const KEY = "evpredict.homeCity";

function storedCity(): string {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && UA_CITIES.some((c) => c.id === v) ? v : "kyiv";
  } catch {
    return "kyiv";
  }
}

export function ReachSign({ winterKm, summerKm }: { winterKm: number; summerKm: number }) {
  const [fromId, setFromId] = useState(storedCity);
  const from = UA_CITIES.find((c) => c.id === fromId) ?? UA_CITIES[0];
  const k = num("circuity");
  const rows = UA_CITIES.filter((c) => c.id !== from.id)
    .map((c) => ({ city: c, km: haversineKm(from.lat, from.lon, c.lat, c.lon) * k }))
    .sort((a, b) => a.km - b.km)
    .slice(0, 8);

  const choose = (id: string) => {
    setFromId(id);
    try { window.localStorage.setItem(KEY, id); } catch { /* storage may be unavailable */ }
  };

  return (
    <div className="sign overflow-hidden px-5 pb-3 pt-4" data-testid="sign-reach">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-white/80 pb-3">
        <h2 className="display text-[18px] font-bold">{rows.some((r) => r.km <= summerKm) ? "Куди доїдете без зарядки" : "Найближчі міста: потрібна зарядка"}</h2>
        <label className="flex items-center gap-2 text-[13px] text-white/90">
          з міста
          <select value={from.id} onChange={(e) => choose(e.target.value)} data-testid="select-reach-from"
            className="rounded-md border border-white/40 bg-white/10 px-2 py-1 text-[13.5px] font-semibold text-white outline-none focus:border-white focus-visible:ring-2 focus-visible:ring-white [&>option]:text-[#14202b]">
            {[...UA_CITIES].sort((a, b) => a.name.localeCompare(b.name, "uk")).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      </div>
      <ul>
        {rows.map(({ city, km }) => {
          const state = km <= winterKm ? "yes" : km <= summerKm ? "summer" : "no";
          return (
            <li key={city.id} className="border-b border-white/25 last:border-0">
              <Link href={`/routes?from=${from.id}&to=${city.id}`} className="group flex items-center gap-3 py-2.5">
                <span className="display flex-1 text-[17px] font-semibold group-hover:underline group-hover:underline-offset-4">{city.name}</span>
                {state === "yes" && <span className="rounded bg-[#13804a] px-1.5 py-0.5 text-[12px] font-semibold">доїдете</span>}
                {state === "summer" && <span className="rounded bg-[#f5b800] px-1.5 py-0.5 text-[12px] font-semibold text-[#14202b]">лише в теплу погоду</span>}
                {state === "no" && <span className="flex items-center gap-1 text-[12.5px] text-white/90"><PlugZap size={14} />із зарядкою</span>}
                <span className="num w-[62px] text-right text-[17px] font-bold">{fmt(Math.round(km / 5) * 5, 0)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-[12px] leading-[1.45] text-white/90">
        Відстані дорогами приблизні. «Доїдете» означає повний заряд, трасу і резерв при прибутті. Натисніть на місто, щоб спланувати маршрут.
      </p>
    </div>
  );
}
