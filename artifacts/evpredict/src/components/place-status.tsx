// Status of station places: one square per place and a short summary.
// With operator data each place keeps its own OCPI status (free, busy, reserved, blocked, out of order);
// otherwise the four states of the availability model are shown.
import type { EvseStatus, PlaceState } from "@workspace/energy";

type Tone = "ok" | "busy" | "held" | "down" | "unknown";
const SQUARE: Record<Tone, string> = {
  ok: "bg-[hsl(var(--ok))]",
  busy: "bg-[hsl(var(--primary))]",
  held: "bg-[hsl(var(--warn))]",
  down: "bg-[hsl(var(--destructive))]",
  unknown: "bg-[hsl(var(--muted-foreground)/.45)]",
};
const TEXT: Record<Tone, string> = {
  ok: "text-[hsl(var(--ok))]", busy: "text-[hsl(var(--primary))]", held: "text-[hsl(var(--foreground))]",
  down: "text-[hsl(var(--destructive))]", unknown: "text-dim",
};

const fromModel = (e: EvseStatus): Tone => (e === "AVAILABLE" ? "ok" : e === "CHARGING" ? "busy" : e === "OUTOFORDER" ? "down" : "unknown");
const fromPlace = (p: PlaceState): Tone =>
  p.availability === "free" ? "ok" : p.availability === "busy" ? "busy" : p.availability === "reserved" || p.availability === "blocked" ? "held"
    : p.condition === "faulty" || p.condition === "unavailable" ? "down" : "unknown";

export function statusSummary(evses: readonly EvseStatus[], places?: readonly PlaceState[], noData = false): { text: string; tone: Tone } {
  const list = places?.filter((p) => p.condition !== "absent") ?? [];
  if (list.length) {
    const n = list.length, count = (f: (p: PlaceState) => boolean) => list.filter(f).length;
    const free = count((p) => p.availability === "free");
    if (free) return { text: n > 1 ? `вільно ${free} з ${n}` : "вільно", tone: "ok" };
    if (count((p) => p.availability === "busy")) return { text: "зайнято", tone: "busy" };
    if (count((p) => p.availability === "reserved")) return { text: "зарезервовано", tone: "held" };
    if (count((p) => p.availability === "blocked")) return { text: "заблоковано", tone: "held" };
    if (count((p) => p.condition === "unavailable")) return { text: "тимчасово недоступна", tone: "down" };
    if (count((p) => p.condition === "faulty")) return { text: "не працює", tone: "down" };
    return { text: "немає зв'язку", tone: "unknown" };
  }
  if (!evses.length || evses.every((e) => e === "UNKNOWN")) return { text: noData ? "немає актуальних даних" : "немає зв'язку", tone: "unknown" };
  const free = evses.filter((e) => e === "AVAILABLE").length;
  if (free) return { text: evses.length > 1 ? `вільно ${free} з ${evses.length}` : "вільно", tone: "ok" };
  if (evses.some((e) => e === "CHARGING")) return { text: "зайнято", tone: "busy" };
  return { text: "не працює", tone: "down" };
}

export function PlaceStatus({ evses, places, noData, testId }: { evses: readonly EvseStatus[]; places?: readonly PlaceState[]; noData?: boolean; testId?: string }) {
  const s = statusSummary(evses, places, noData);
  const tones = places?.length ? places.filter((p) => p.condition !== "absent").map(fromPlace) : evses.map(fromModel);
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span className="flex gap-0.5" aria-hidden="true">
        {tones.map((t, i) => <span key={i} className={`h-2.5 w-2.5 rounded-[3px] ${SQUARE[t]}`} />)}
      </span>
      <span className={`whitespace-nowrap text-[12.5px] font-medium ${TEXT[s.tone]}`}>{s.text}</span>
    </span>
  );
}

/** Where the status came from, next to every status shown */
export function SourceTag({ source, updated, stale }: { source: "simulation" | "operator" | "none"; updated?: string | null; stale?: boolean }) {
  const time = updated ? new Date(updated).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" }) : null;
  if (source === "simulation") return <span className="rounded bg-[hsl(var(--accent)/.3)] px-1.5 py-0.5 text-[11.5px] font-medium text-[hsl(var(--foreground))]" data-testid="tag-source-simulation">симуляція</span>;
  if (source === "operator" && stale) return <span className="rounded bg-[hsl(var(--destructive)/.12)] px-1.5 py-0.5 text-[11.5px] font-medium text-[hsl(var(--destructive))]" data-testid="tag-source-stale">застарілі дані{time ? `, оновлено о ${time}` : ""}</span>;
  if (source === "operator") return <span className="text-[11.5px] text-dim" data-testid="tag-source-operator">оператор{time ? `, ${time}` : ""}</span>;
  return <span className="text-[11.5px] text-dim" data-testid="tag-source-none">немає даних</span>;
}
