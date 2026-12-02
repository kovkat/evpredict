import { useEffect, useRef } from "react";
import L from "leaflet";
import { useTheme } from "@/lib/theme";

export type MapPoint = { lat: number; lon: number };

/** A small map: a click puts the point, a second click moves it */
export function PointPicker({ id, label, value, onChange, cities }: {
  id: string; label: string; value: MapPoint | null; onChange: (p: MapPoint) => void;
  cities: { lat: number; lon: number; name: string }[];
}) {
  const el = useRef<HTMLDivElement>(null);
  const marker = useRef<L.CircleMarker | null>(null);
  const map = useRef<L.Map | null>(null);
  const theme = useTheme();
  const change = useRef(onChange); change.current = onChange;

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
      change.current(p);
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
      <div className="mb-1 text-[12.5px] text-[hsl(var(--muted-foreground))]">
        {label}: {value ? `${value.lat.toFixed(4)}, ${value.lon.toFixed(4)}` : "натисніть на карту"}
      </div>
      <div ref={el} id={id} data-testid={id} className="h-56 w-full rounded-md border border-[hsl(var(--border))]" />
    </div>
  );
}
