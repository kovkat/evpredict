// Route map: OSM tiles (CARTO), EVPredict road line coloured by SoC, baseline dashed,
// stops with tooltips, corridor stations and own points.
// Straight lines when the router was unavailable.
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type { RouteOption, RouteStop } from "@workspace/energy";
import { fmt } from "@/lib/format";
import { useTheme } from "@/lib/theme";

export interface MapPlan {
  from: { id: string; name: string; lat: number; lon: number };
  to: { id: string; name: string; lat: number; lon: number };
  evpredict: RouteOption;
  baseline: RouteOption;
  corridorStations: { lat: number; lon: number; state: "free" | "busy" | "down" | "unknown"; maxKw: number; own?: boolean }[];
}

type LL = [number, number];

/** SoC colour: green from 50 %, amber near 25 %, red at reserve */
function socColor(soc: number, reserve: number) {
  const t = Math.min(Math.max((soc - reserve) / Math.max(50 - reserve, 1), 0), 1);
  return `hsl(${Math.round(4 + t * 138)} 78% 52%)`;
}

const d2 = (a: LL, b: LL) => (a[0] - b[0]) ** 2 + ((a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180)) ** 2;

/** Split the route line at stops (nearest line point, monotone) */
function splitByStops(line: LL[], stops: RouteStop[]): LL[][] {
  const idx = [0];
  for (let s = 1; s < stops.length - 1; s++) {
    const p: LL = [stops[s].lat, stops[s].lon];
    let best = idx[idx.length - 1], bd = Infinity;
    for (let i = idx[idx.length - 1]; i < line.length; i++) { const d = d2(line[i], p); if (d < bd) { bd = d; best = i; } }
    idx.push(best);
  }
  idx.push(line.length - 1);
  return idx.slice(1).map((end, k) => {
    const seg = line.slice(idx[k], end + 1);
    // connect the road line to the stop
    if (k > 0) seg.unshift([stops[k].lat, stops[k].lon]);
    if (k < stops.length - 2) seg.push([stops[k + 1].lat, stops[k + 1].lon]);
    return seg;
  });
}

const STATE_WORD = { free: "вільна", busy: "зайнята", down: "не працює", unknown: "без даних" } as const;

function stopHtml(st: RouteStop, n: number) {
  const rows = [
    `<b>${n}. ${st.own ? "Моя точка" : st.title || "Станція"}</b>${st.town ? `, ${st.town}` : ""}`,
    `${fmt(st.kmFromStart, 0)} км від старту`,
    `прибуття ${fmt(Math.max(st.socArrivePct, 0), 0)} % → заряд до ${fmt(st.chargeToPct ?? 0, 0)} %`,
    `${fmt(st.chargeMinutes ?? 0, 0)} хв, ${fmt(st.maxKw ?? 0, 0)} кВт${st.ac ? " AC" : ""}`,
    ...(st.state && !st.own ? [`станція ${STATE_WORD[st.state]}`] : []),
    ...(st.waitMinutes !== undefined ? [`черга ≈ ${fmt(st.waitMinutes, 0)} хв (зайнято ${fmt(st.loadPct ?? 0, 0)} % часу)`] : []),
  ];
  return rows.join("<br>");
}

const NONE: never[] = [];

export function RouteMap({ plan, reservePct, here, ghosts = NONE, failed = NONE, hereLabel = "Ви тут" }: {
  plan: MapPlan; reservePct: number; here?: { lat: number; lon: number };
  ghosts?: RouteOption[];                       // earlier plans of this trip, before replanning
  failed?: { lat: number; lon: number }[];      // stations found out of order on the way
  hereLabel?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const hereRef = useRef<L.Marker | null>(null);
  const theme = useTheme();
  useEffect(() => {
    if (!el.current) return;
    const dark = theme === "dark";
    const ink = dark ? "#e6eaee" : "#14202b", paper = dark ? "#15181c" : "#ffffff", grey = dark ? "#959faa" : "#5a6773";
    const map = L.map(el.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    // OpenStreetMap tiles need no key; the dark theme inverts them
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18, className: dark ? "map-tiles-dark" : "",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, маршрути OSRM',
    }).addTo(map);

    const STATE = { free: "вільна", busy: "зайнята", down: "не працює", unknown: "немає даних" };
    for (const c of plan.corridorStations) {
      if (c.own) {
        L.marker([c.lat, c.lon], { icon: L.divIcon({ className: "", html: `<div style="width:11px;height:11px;background:#f5b800;transform:rotate(45deg);border:1.5px solid ${ink}"></div>`, iconSize: [11, 11] }) })
          .bindTooltip(`Моя точка заряду · ${fmt(c.maxKw, 0)} кВт`).addTo(map);
      } else {
        L.circleMarker([c.lat, c.lon], { radius: 2.5, weight: 0, fillOpacity: 0.8, fillColor: c.state === "down" ? "#e5484d" : c.state === "free" ? "#2f9e64" : c.state === "busy" ? "#e8890c" : grey })
          .bindTooltip(`${fmt(c.maxKw, 0)} кВт, ${STATE[c.state]}`).addTo(map);
      }
    }

    const lineOf = (o: RouteOption): LL[] => o.geometry?.length ? o.geometry : o.stops.map((s) => [s.lat, s.lon] as LL);
    const bounds = L.latLngBounds([[plan.from.lat, plan.from.lon], [plan.to.lat, plan.to.lon]]);
    if (plan.baseline.found) {
      const line = lineOf(plan.baseline);
      // both plans usually follow the same road: the dashed line goes above the EVPredict line so it stays visible
      map.createPane("baseline").style.zIndex = "450";
      L.polyline(line, { pane: "baseline", color: grey, weight: 2.5, dashArray: "6 6", opacity: 1 }).bindTooltip("Простий планувальник").addTo(map);
      line.forEach((p) => bounds.extend(p));
      plan.baseline.stops.filter((s) => s.kind === "station").forEach((s) =>
        L.circleMarker([s.lat, s.lon], { radius: 5, color: grey, weight: 2, fill: false }).bindTooltip(`Простий планувальник: ${s.title || "станція"}`).addTo(map));
    }
    for (const g of ghosts) {
      L.polyline(lineOf(g), { color: "#e5484d", weight: 2.5, dashArray: "2 6", opacity: 0.8 }).bindTooltip("План до перебудови").addTo(map);
    }
    for (const f of failed) {
      L.marker([f.lat, f.lon], { icon: L.divIcon({ className: "", iconSize: [22, 22],
        html: `<div style="width:22px;height:22px;border-radius:50%;background:#e5484d;color:#fff;display:grid;place-items:center;font:700 14px/1 system-ui;border:2px solid #fff">×</div>` }) })
        .bindTooltip("Станція не працює").addTo(map);
    }
    if (plan.evpredict.found) {
      const ev = plan.evpredict, line = lineOf(ev);
      const legs = splitByStops(line, ev.stops);
      legs.forEach((seg, k) => {
        // SoC changes linearly along a leg
        const start = ev.stops[k].chargeToPct ?? ev.stops[k].socArrivePct, end = ev.stops[k + 1].socArrivePct;
        const n = Math.max(seg.length - 1, 1), step = Math.max(Math.ceil(n / 24), 1);
        for (let i = 0; i < n; i += step) {
          const part = seg.slice(i, Math.min(i + step, n) + 1);
          const soc = start + ((end - start) * (i + step / 2)) / n;
          L.polyline(part, { color: socColor(soc, reservePct), weight: 5, opacity: 0.95, lineCap: "round" }).addTo(map);
        }
      });
      line.forEach((p) => bounds.extend(p));
      ev.stops.filter((s) => s.kind === "station").forEach((s, i) =>
        L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "", iconSize: [24, 24],
          html: `<div style="width:24px;height:24px;border-radius:5px;background:#0f5bb5;color:#fff;display:grid;place-items:center;font:700 12px/1 'Fixel Text',system-ui;border:2px solid #fff;box-shadow:0 0 0 1px #0f5bb5,0 1px 4px rgb(0 0 0/.35)">${i + 1}</div>` }) })
          .bindTooltip(stopHtml(s, i + 1), { direction: "top" }).addTo(map));
    }
    const viaStops = (plan.evpredict.found ? plan.evpredict : plan.baseline).stops.filter((s) => s.kind === "via");
    for (const c of viaStops) {
      bounds.extend([c.lat, c.lon]);
      L.circleMarker([c.lat, c.lon], { radius: 6, color: ink, weight: 2.5, fillColor: "#f5b800", fillOpacity: 1 })
        .bindTooltip(c.title || "Проміжна точка", { permanent: true, direction: "right", className: "route-city" }).addTo(map);
    }
    for (const c of [plan.from, plan.to]) {
      L.circleMarker([c.lat, c.lon], { radius: 7, color: ink, weight: 2.5, fillColor: paper, fillOpacity: 1 })
        .bindTooltip(c.name, { permanent: true, direction: "right", className: "route-city" }).addTo(map);
    }
    map.fitBounds(bounds.pad(0.08));
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; hereRef.current = null; };
  }, [plan, reservePct, theme, ghosts, failed]);

  // current position, en route
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !here) return;
    if (!hereRef.current) hereRef.current = L.marker([here.lat, here.lon], { zIndexOffset: 1000, keyboard: false, interactive: false, icon: L.divIcon({ className: "", iconSize: [22, 22],
      html: '<div style="width:22px;height:22px;border-radius:50%;background:#0f5bb5;border:3px solid #fff;box-shadow:0 0 0 2px #0f5bb5,0 2px 6px rgb(0 0 0/.4)"></div>' }) })
      .bindTooltip(hereLabel, { permanent: true, direction: "bottom", offset: [0, 10] }).addTo(map);
    else hereRef.current.setLatLng([here.lat, here.lon]);
  }, [here?.lat, here?.lon, plan, theme, ghosts, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={el} className="h-[300px] w-full overflow-hidden rounded-md md:h-[380px]" data-testid="map-route" role="region" aria-label="Карта маршруту; зупинки перелічено нижче в плані" />;
}

/** SoC colour legend */
export function SocLegend({ reservePct }: { reservePct: number }) {
  const stops = [reservePct, (reservePct + 50) / 2, 50];
  return (
    <span className="flex items-center gap-1.5">
      <span className="inline-block h-[5px] w-12 rounded" style={{ background: `linear-gradient(90deg, ${stops.map((s) => socColor(s, reservePct)).join(",")})` }} />
      заряд у дорозі: резерв {fmt(reservePct, 0)} % → 50 %+
    </span>
  );
}
