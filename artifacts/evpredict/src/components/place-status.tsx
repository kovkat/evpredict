// Status of station places (OCPI EVSE statuses): one square per place and a short summary
import type { EvseStatus } from "@workspace/energy";

const COLOR: Record<EvseStatus, string> = {
  AVAILABLE: "bg-[hsl(var(--ok))]",
  CHARGING: "bg-[hsl(var(--primary))]",
  OUTOFORDER: "bg-[hsl(var(--destructive))]",
  UNKNOWN: "bg-[hsl(var(--muted-foreground)/.45)]",
};

export function statusSummary(evses: readonly EvseStatus[]): { text: string; tone: "ok" | "busy" | "down" | "unknown" } {
  const free = evses.filter((e) => e === "AVAILABLE").length;
  const busy = evses.filter((e) => e === "CHARGING").length;
  if (!evses.length || evses.every((e) => e === "UNKNOWN")) return { text: "немає зв'язку", tone: "unknown" };
  if (free) return { text: evses.length > 1 ? `вільно ${free} з ${evses.length}` : "вільно", tone: "ok" };
  if (busy) return { text: "зайнято", tone: "busy" };
  return { text: "не працює", tone: "down" };
}

const TONE = { ok: "text-[hsl(var(--ok))]", busy: "text-[hsl(var(--primary))]", down: "text-[hsl(var(--destructive))]", unknown: "text-dim" };

export function PlaceStatus({ evses, testId }: { evses: readonly EvseStatus[]; testId?: string }) {
  const s = statusSummary(evses);
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span className="flex gap-0.5" aria-hidden="true">
        {evses.map((e, i) => <span key={i} className={`h-2.5 w-2.5 rounded-[3px] ${COLOR[e]}`} />)}
      </span>
      <span className={`whitespace-nowrap text-[12.5px] font-medium ${TONE[s.tone]}`}>{s.text}</span>
    </span>
  );
}
