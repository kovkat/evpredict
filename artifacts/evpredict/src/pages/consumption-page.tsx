// Battery state and the driver's own consumption on one page, as two tabs
import { useKept } from "@/lib/kept";
import { PageHeader } from "@/components/kit";
import { BatteryPage } from "@/pages/battery-page";
import { BehaviorPage } from "@/pages/behavior-page";

const TABS = [
  { id: "battery", label: "Батарея і запас ходу" },
  { id: "driver", label: "Як я їжджу" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function ConsumptionPage({ initial }: { initial?: Tab }) {
  const [tab, setTab] = useKept<Tab>("consumption.tab", "battery", initial);
  return (
    <div className="animate-enter">
      <PageHeader title="Моє споживання" description="Стан батареї і те, як система вивчила ваш стиль водіння." />
      <div role="tablist" aria-label="Розділи" className="mb-6 inline-flex rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-1">
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} data-testid={`tab-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`min-h-[40px] rounded-md px-4 text-[13.5px] font-medium ${tab === t.id ? "bg-[hsl(var(--primary))] text-[hsl(var(--primary-foreground))]" : "text-[hsl(var(--muted-foreground))]"}`}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "battery" ? <BatteryPage embedded /> : <BehaviorPage embedded />}
      </div>
    </div>
  );
}
