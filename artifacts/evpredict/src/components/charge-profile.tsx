// Battery level along the route: charging stops as numbered plates,
// the simple planner as a dashed line, the reserve as a red line.
import type { RouteOption } from "@workspace/energy";
import { fmt } from "@/lib/format";

type Pt = [number, number];

function profile(o: RouteOption): Pt[] {
  const pts: Pt[] = [];
  for (const s of o.stops) {
    pts.push([s.kmFromStart, Math.max(s.socArrivePct, 0)]);
    if (s.chargeToPct !== undefined) pts.push([s.kmFromStart, s.chargeToPct]);
  }
  return pts;
}

export function ChargeProfile({ ev, baseline, reservePct }: { ev: RouteOption; baseline?: RouteOption; reservePct: number }) {
  const km = Math.max(ev.km, baseline?.found ? baseline.km : 0, 1);
  const W = 1000, H = 100;
  const sx = (k: number) => (k / km) * W, sy = (s: number) => H - s;
  const path = (pts: Pt[]) => pts.map(([k, s], i) => `${i ? "L" : "M"}${sx(k).toFixed(1)} ${sy(s).toFixed(1)}`).join(" ");
  const evPts = profile(ev);
  const area = `${path(evPts)} L${sx(evPts[evPts.length - 1][0])} ${H} L0 ${H} Z`;
  const stations = ev.stops.filter((s) => s.kind === "station");
  const pct = (k: number) => `${(k / km) * 100}%`;

  return (
    <div data-testid="chart-charge-profile">
      <div className="relative ml-9 h-[150px]">
        {[0, 50, 100].map((s) => (
          <span key={s} className="num absolute -left-9 w-7 -translate-y-1/2 text-right text-[12px] text-dim" style={{ top: `${100 - s}%` }}>{s}%</span>
        ))}
        <svg key={path(evPts)} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="reveal-x absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          {[0, 50, 100].map((s) => <line key={s} x1="0" x2={W} y1={sy(s)} y2={sy(s)} stroke="hsl(var(--border))" vectorEffect="non-scaling-stroke" />)}
          {stations.map((s) => <line key={s.nodeId} x1={sx(s.kmFromStart)} x2={sx(s.kmFromStart)} y1="0" y2={H} stroke="hsl(var(--primary) / .25)" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />)}
          <defs><linearGradient id="soc-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="hsl(var(--primary))" stopOpacity=".28" /><stop offset="1" stopColor="hsl(var(--primary))" stopOpacity=".03" /></linearGradient></defs>
          <path d={area} fill="url(#soc-fill)" />
          <line x1="0" x2={W} y1={sy(reservePct)} y2={sy(reservePct)} stroke="hsl(var(--destructive))" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
          {baseline?.found && <path d={path(profile(baseline))} fill="none" stroke="hsl(var(--muted-foreground))" strokeWidth="2" strokeDasharray="6 5" vectorEffect="non-scaling-stroke" />}
          <path d={path(evPts)} fill="none" stroke="hsl(var(--primary))" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="absolute right-0 -translate-y-full pb-0.5 text-[12px] font-medium text-[hsl(var(--destructive))]" style={{ top: `${100 - reservePct}%` }}>резерв {fmt(reservePct, 0)} %</span>
        {stations.map((s, i) => (
          <span key={s.nodeId} className="absolute -top-3 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-[5px] border-2 border-white bg-[hsl(var(--primary))] text-[12px] font-bold text-white shadow-[0_0_0_1px_hsl(var(--primary))] dark:border-[#e8eef5] dark:bg-[#1f5fae]"
            style={{ left: pct(s.kmFromStart) }} title={s.title || "Зарядна станція"}>{i + 1}</span>
        ))}
      </div>
      <div className="relative ml-9 mt-1.5 h-5 text-[12px] text-dim">
        <span className="num absolute left-0">0 км</span>
        {/* stop labels that would overlap a neighbour or the ends are left out; the numbered markers stay */}
        {stations.filter((s, i, all) => s.kmFromStart / km > 0.1 && s.kmFromStart / km < 0.88 && (i === 0 || (s.kmFromStart - all[i - 1].kmFromStart) / km > 0.1))
          .map((s) => <span key={s.nodeId} className="num absolute -translate-x-1/2" style={{ left: pct(s.kmFromStart) }}>{fmt(s.kmFromStart, 0)}</span>)}
        <span className="num absolute right-0">{fmt(ev.km, 0)} км</span>
      </div>
    </div>
  );
}
