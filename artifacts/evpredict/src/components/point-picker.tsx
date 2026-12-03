import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import L from "leaflet";
import { useTheme } from "@/lib/theme";

export type MapPoint = { lat: number; lon: number; name?: string };
type Place = { name: string; lat: number; lon: number };

/** "вулиця Хрещатик, 22, Київ, ..." -> "вулиця Хрещатик, 22, Київ" */
const short = (name: string) => name.split(", ").slice(0, 3).join(", ");

/** An address search and a small map: a found address or a click puts the point */
export function PointPicker({ id, label, value, onChange, cities }: {
  id: string; label: string; value: MapPoint | null; onChange: (p: MapPoint) => void;
  cities: { lat: number; lon: number; name: string }[];
}) {
  const el = useRef<HTMLDivElement>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const map = useRef<L.Map | null>(null);
  const theme = useTheme();
  const change = useRef(onChange); change.current = onChange;
  const [q, setQ] = useState("");
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const search = async () => {
    if (q.trim().length < 3) return;
    setBusy(true); setErr("");
    try {
      const r = await apiFetch<{ places: Place[] }>(`/geocode?q=${encodeURIComponent(q.trim())}`);
      setPlaces(r.places);
      if (r.places.length === 1) pick(r.places[0]);
    } catch (e) { setPlaces(null); setErr(e instanceof Error ? e.message : "Пошук адрес недоступний"); }
    finally { setBusy(false); }
  };
  const pick = (p: Place) => {
    change.current({ lat: p.lat, lon: p.lon, name: short(p.name) });
    map.current?.setView([p.lat, p.lon], 14);
    setPlaces(null);
  };

  useEffect(() => {
    if (!el.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false, attributionControl: true }).setView([49, 31.5], 5);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18, className: theme === "dark" ? "map-tiles-dark" : "", attribution: "&copy; OpenStreetMap",
    }).addTo(m);
    for (const c of cities) L.circleMarker([c.lat, c.lon], { radius: 2.5, weight: 0, fillOpacity: 0.7, fillColor: "#5a6773", interactive: false }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => {
      const p = { lat: +e.latlng.lat.toFixed(5), lon: +e.latlng.lng.toFixed(5) };
      if (p.lat < 44 || p.lat > 53 || p.lon < 22 || p.lon > 41) return;   // the same bounds as the server
      change.current(p);   // a click on the map has no address
    });
    map.current = m;
    return () => { m.remove(); map.current = null; marker.current = null; };
  }, [theme, cities]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    marker.current?.remove();
    marker.current = value ? L.circleMarker([value.lat, value.lon], { radius: 7, color: "#fff", weight: 2, fillColor: "#2563eb", fillOpacity: 1, interactive: false }).addTo(m) : null;
  }, [value, theme, cities]);

  return (
    <div className="mt-2">
      <form className="mb-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <input className="field h-11 flex-1" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Адреса, наприклад Хрещатик 22, Київ"
          aria-label={`${label}: адреса`} data-testid={`${id}-address`} />
        <button type="submit" className="action-secondary h-11 px-4" disabled={busy || q.trim().length < 3} data-testid={`${id}-search`}>{busy ? "Шукаємо" : "Знайти"}</button>
      </form>
      {err && <div className="mb-2 text-[12.5px] text-[hsl(var(--destructive))]">{err}</div>}
      {places && (places.length === 0
        ? <div className="mb-2 text-[12.5px] text-dim">Адресу не знайдено. Уточніть її або позначте точку на карті.</div>
        : places.length > 1 && <ul className="mb-2 overflow-hidden rounded-md border border-[hsl(var(--border))] text-[13px]" data-testid={`${id}-results`}>
            {places.map((p) => <li key={`${p.lat},${p.lon}`}><button type="button" className="w-full px-3 py-2 text-left hover:bg-[hsl(var(--muted))]" onClick={() => pick(p)}>{p.name}</button></li>)}
          </ul>)}
      <div className="mb-1 text-[12.5px] text-[hsl(var(--muted-foreground))]">
        {label}: {value ? (value.name ?? `${value.lat.toFixed(4)}, ${value.lon.toFixed(4)}`) : "знайдіть адресу або натисніть на карту"}
      </div>
      <div ref={el} id={id} data-testid={id} className="h-56 w-full rounded-md border border-[hsl(var(--border))]" />
    </div>
  );
}
