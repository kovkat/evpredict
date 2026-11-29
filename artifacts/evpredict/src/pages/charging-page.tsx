// Nearby stations from the Open Charge Map snapshot with reliability index,
// and user-defined charging points
import { Activity, ExternalLink, MapPinned, PlugZap } from "lucide-react";
import { useEffect, useState } from "react";
import { num, type City } from "@workspace/energy";
import { EmptyState, HeaderNote, Notice, PageHeader, SelectField, Surface } from "@/components/kit";
import { apiFetch } from "@/lib/api";
import { OwnStations } from "@/components/own-stations";
import { useVehicle } from "@/lib/storage";
import { useCatalogEntry } from "@/lib/use-energy";
import { day, fmt, plural } from "@/lib/format";

interface NearbyStation {
  id: number; title: string; town: string; lat: number; lon: number; maxKw: number; dc: boolean; connectors: string[];
  points: number; statusTypeId: number | null; lastVerified: string | null; checkinsOk: number; checkinsFailed: number;
  distanceKm: number; reliabilityPct: number;
}
interface NearbyResponse { snapshot: string; total: number; stations: NearbyStation[] }

// Open Charge Map status codes
const STATUS: Record<number, string> = { 10: "працює", 20: "працює", 50: "працює", 75: "працює частково", 30: "тимчасово недоступна", 100: "не працює", 150: "запланована", 200: "виведена з експлуатації", 210: "виведена з експлуатації" };
const statusLabel = (id: number | null) => (id === null || id === 0 ? "статус невідомий" : STATUS[id] ?? (id >= 150 ? "не введена в експлуатацію" : "статус невідомий"));

export function ChargingPage() {
  const vehicle = useVehicle();
  const model = useCatalogEntry(vehicle?.vehicleId);
  const [cities, setCities] = useState<City[]>([]);
  const [cityId, setCityId] = useState("kyiv");
  const [coords, setCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [radius, setRadius] = useState("15");
  const [minKw, setMinKw] = useState("0");
  const [connector, setConnector] = useState("");
  const [dcOnly, setDcOnly] = useState(false);
  const [data, setData] = useState<NearbyResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => { apiFetch<{ cities: City[] }>("/route/cities").then((r) => setCities(r.cities)).catch((e: Error) => setError(e.message)); }, []);
  // compatible connectors by default
  useEffect(() => { if (model && !connector) setConnector(model.connectors.includes("CCS") ? "CCS" : model.connectors[0] ?? ""); }, [model]); // eslint-disable-line react-hooks/exhaustive-deps

  const point = coords ?? cities.find((c) => c.id === cityId) ?? null;

  useEffect(() => {
    if (!point) return;
    const q = new URLSearchParams({ lat: String(point.lat), lon: String(point.lon), radiusKm: radius || "15", minKw: minKw || "0", ...(connector ? { connector } : {}), ...(dcOnly ? { dcOnly: "1" } : {}) });
    setLoading(true);
    const t = setTimeout(() => {
      apiFetch<NearbyResponse>(`/stations/nearby?${q}`).then((r) => { setData(r); setError(""); }).catch((e: Error) => setError(e.message)).finally(() => setLoading(false));
    }, 200);
    return () => clearTimeout(t);
  }, [point?.lat, point?.lon, radius, minKw, connector, dcOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  const useMyLocation = () => {
    setError("");
    if (!navigator.geolocation) return setError("Браузер не підтримує визначення місцезнаходження.");
    navigator.geolocation.getCurrentPosition(
      (p) => setCoords({ lat: p.coords.latitude, lon: p.coords.longitude }),
      () => setError("Доступ до місцезнаходження не надано. Оберіть місто зі списку."),
    );
  };

  const rhoMin = num("minReliability") * 100;
  const stations = data?.stations ?? [];

  return (
    <div className="animate-enter">
      <PageHeader title="Зарядні станції" description="Станції поблизу і ваші власні точки заряду."
        action={<HeaderNote>{data ? `Open Charge Map: ${data.total} станцій, знімок від ${day(data.snapshot)}` : "Open Charge Map"}</HeaderNote>} />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[.7fr_1.3fr]">
        <div className="grid h-fit gap-6">
        <Surface className="h-fit p-5 md:p-6">
          <h2 className="mb-6 text-[17px] font-semibold">Пошук</h2>
          <div className="grid gap-4">
            <SelectField label="Місто" id="charging-city" value={coords ? "" : cityId} onChange={(v) => { setCoords(null); setCityId(v); }}>
              {coords && <option value="">Моє місцезнаходження</option>}
              {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
            <div className="grid grid-cols-2 gap-3">
              <SelectField label="Радіус" id="charging-radius" value={radius} onChange={setRadius}>
                {["5", "10", "15", "25", "50"].map((r) => <option key={r} value={r}>{r} км</option>)}
              </SelectField>
              <SelectField label="Потужність від" id="charging-min-kw" value={minKw} onChange={setMinKw}>
                {["0", "22", "50", "100", "150"].map((r) => <option key={r} value={r}>{r === "0" ? "будь-яка" : `${r} кВт`}</option>)}
              </SelectField>
            </div>
            <SelectField label="Роз'єм" id="charging-connector" value={connector} onChange={setConnector}>
              <option value="">Будь-який</option>
              {["CCS", "CHAdeMO", "Type 2", "NACS", "GB/T"].map((c) => <option key={c} value={c}>{c}{model?.connectors.includes(c as never) ? ", ваш автомобіль" : ""}</option>)}
            </SelectField>
            <label className="flex cursor-pointer items-center gap-3 text-[13.5px]">
              <input type="checkbox" checked={dcOnly} onChange={(e) => setDcOnly(e.target.checked)} data-testid="checkbox-dc-only" className="accent-[hsl(var(--primary))]" />
              Лише швидкі станції постійного струму
            </label>
          </div>
          <button type="button" className="action-secondary mt-5" data-testid="button-use-location" onClick={useMyLocation}><MapPinned size={14} />Моє місцезнаходження</button>
          {error && <div className="mt-4"><Notice tone="error" testId="text-charging-error">{error}</Notice></div>}
          <div className="mt-5">
            <Notice>
              Станції з надійністю нижче {fmt(rhoMin, 0)} % планувальник не використовує.
            </Notice>
          </div>
        </Surface>
        <OwnStations maxAcKw={model?.maxAcKw} maxDcKw={model?.maxDcKw} />
        </div>

        <Surface className="overflow-hidden">
          <div className="flex items-center justify-between border-b border-[hsl(var(--border))] px-5 py-4">
            <h2 className="text-[17px] font-semibold">Станції поблизу</h2>
            <span className="num text-[12px] text-dim" data-testid="text-stations-count">{loading ? "шукаємо" : `${stations.length} ${plural(stations.length, ["станція", "станції", "станцій"])}`}</span>
          </div>
          {!loading && !stations.length && (
            <div className="min-h-[360px]"><EmptyState icon={loading ? Activity : PlugZap} title="Станцій не знайдено" detail="Збільште радіус або послабте фільтри." /></div>
          )}
          {stations.length > 0 && (
            <div className="max-h-[680px] divide-y divide-[hsl(var(--border))] overflow-y-auto" data-testid="list-stations">
              {stations.map((s) => (
                <div key={s.id} className="grid grid-cols-[56px_minmax(0,1fr)_auto] items-start gap-4 px-5 py-4">
                  <div className={`flex h-14 w-14 flex-col items-center justify-center rounded-[8px] text-center leading-none ${s.dc ? "sign" : "border-2 border-[hsl(var(--border))] text-[hsl(var(--foreground))]"}`}>
                    <span className="num text-[17px] font-bold">{s.maxKw > 0 ? fmt(s.maxKw, 0) : "?"}</span>
                    <span className="mt-1 text-[10.5px] font-semibold opacity-85">кВт {s.dc ? "DC" : "AC"}</span>
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-start gap-2">
                      <span className="text-[14.5px] font-semibold leading-snug">{s.title || "Зарядна станція"}</span>
                      <a href={`https://openchargemap.org/site/poi/details/${s.id}`} target="_blank" rel="noreferrer" className="mt-0.5 shrink-0 text-dim hover:text-[hsl(var(--primary))]" aria-label="Відкрити в Open Charge Map"><ExternalLink size={14} /></a>
                    </div>
                    <div className="mt-0.5 text-[13px] text-dim">{s.town}, {statusLabel(s.statusTypeId).toLowerCase()}, {s.lastVerified ? `перевірено ${day(s.lastVerified)}` : "дата перевірки невідома"}</div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(s.connectors.length ? s.connectors : ["роз'єми невідомі"]).map((c) => <span key={c} className="rounded bg-[hsl(var(--secondary))] px-1.5 py-0.5 text-[12px] font-medium text-[hsl(var(--secondary-foreground))]">{c}</span>)}
                    </div>
                  </div>
                  <div className="w-[118px] text-right">
                    <div className="num text-[17px] font-bold">{fmt(s.distanceKm, 1)} км</div>
                    <div className={`num mt-1 whitespace-nowrap text-[12.5px] ${s.reliabilityPct < rhoMin ? "font-semibold text-[hsl(var(--destructive))]" : "text-dim"}`}>надійність {fmt(s.reliabilityPct, 0)} %</div>
                    <div className="mt-1 h-1.5 rounded-full bg-[hsl(var(--secondary))]">
                      <div className={`h-1.5 rounded-full ${s.reliabilityPct < rhoMin ? "bg-[hsl(var(--destructive))]" : "bg-[hsl(var(--ok))]"}`} style={{ width: `${s.reliabilityPct}%` }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}
