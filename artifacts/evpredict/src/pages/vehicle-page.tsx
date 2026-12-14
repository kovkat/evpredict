import { CarFront, Pencil, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { EmptyState, KeyValues, Notice, PageHeader, SelectField, Surface } from "@/components/kit";
import { saveVehicle, useVehicle } from "@/lib/storage";
import { useCatalog } from "@/lib/use-energy";
import { fmt } from "@/lib/format";

export function VehiclePage() {
  const vehicle = useVehicle();
  const { data: catalog, error } = useCatalog();
  const [editing, setEditing] = useState(false);
  const [vehicleId, setVehicleId] = useState("");
  const [soh, setSoh] = useState("100");
  const [saveError, setSaveError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (vehicle) { setVehicleId(vehicle.vehicleId); setSoh(String(vehicle.sohPct)); }
  }, [vehicle]);

  const selected = catalog.find((c) => c.id === vehicleId);
  const sohNum = Number(soh);
  const sohValid = soh.trim() !== "" && Number.isFinite(sohNum) && sohNum >= 40 && sohNum <= 100;
  const showForm = editing || !vehicle;

  const save = async () => {
    if (!selected || !sohValid) return;
    setBusy(true); setSaveError("");
    try {
      await saveVehicle({ vehicleId: selected.id, label: `${selected.make} ${selected.model}`, sohPct: sohNum, usableKWh: selected.usableKWh });
      setEditing(false);
    } catch (e) { setSaveError((e as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="animate-enter">
      <PageHeader title="Автомобіль" description="Модель і стан батареї." />

      {vehicle && !editing && (() => {
        const avail = (vehicle.usableKWh * vehicle.sohPct) / 100;
        const model = catalog.find((c) => c.id === vehicle.vehicleId);
        return (
          <Surface className="mb-6 p-5 md:p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex items-center gap-3.5">
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[hsl(var(--sidebar-active))] text-[hsl(var(--primary))]"><CarFront size={24} strokeWidth={1.8} /></span>
                  <div>
                    <div className="display text-[22px] font-bold leading-tight" data-testid="text-vehicle-label">{vehicle.label}</div>
                    {model && <div className="mt-0.5 text-[13px] text-dim">Роки випуску {model.years}</div>}
                  </div>
                </div>
              </div>
              <button type="button" className="action-secondary" data-testid="button-edit-vehicle" onClick={() => setEditing(true)}>
                <Pencil size={14} /> Змінити
              </button>
            </div>

            <div className="mt-7">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-[17px] font-semibold">Ємність батареї</h2>
                <span className="text-[13.5px] text-dim">стан батареї <b className="num font-semibold text-[hsl(var(--foreground))]">{fmt(vehicle.sohPct, 0)} %</b></span>
              </div>
              <div className="mt-3 flex items-center" aria-hidden="true">
                <div className="h-10 flex-1 overflow-hidden rounded-[7px] border-2 border-[hsl(var(--foreground)/.8)] p-[3px]">
                  <div className="flex h-full overflow-hidden rounded-[3px]">
                    <div className="h-full bg-[hsl(var(--ok))] transition-all duration-500" style={{ width: `${vehicle.sohPct}%` }} />
                    <div className="h-full flex-1 bg-[repeating-linear-gradient(135deg,hsl(var(--muted-foreground)/.45)_0_5px,transparent_5px_10px)]" />
                  </div>
                </div>
                <div className="ml-0.5 h-4 w-1.5 rounded-r-sm bg-[hsl(var(--foreground)/.8)]" />
              </div>
              <div className="mt-2 flex flex-wrap justify-between gap-2 text-[13px]">
                <span><b className="num font-semibold">{fmt(avail)} кВт·год</b> <span className="text-dim">доступно зараз</span></span>
                <span className="text-dim">{vehicle.sohPct < 100 ? <>втрачено через старіння <span className="num">{fmt(vehicle.usableKWh - avail)}</span> з {fmt(vehicle.usableKWh)} кВт·год</> : `як у нової, ${fmt(vehicle.usableKWh)} кВт·год`}</span>
              </div>
            </div>

            {model && (
              <div className="mt-7">
                <KeyValues rows={[
                  ["Маса з водієм", `${model.massKg} кг`],
                  ["Коефіцієнт опору Cd", fmt(model.cd, 3)],
                  ["Роз'єми", model.connectors.join(", ")],
                  ["Швидке заряджання", model.maxDcKw ? `до ${model.maxDcKw} кВт DC` : "лише змінний струм"],
                ]} />
              </div>
            )}
          </Surface>
        );
      })()}

      {showForm && (
        <Surface className="p-5 md:p-6">
          {error && <div className="mb-6"><Notice tone="error">{error}</Notice></div>}
          {!catalog.length && !error ? (
            <EmptyState icon={CarFront} title="Завантаження довідника" detail="Отримуємо список підтримуваних моделей." />
          ) : (
            <>
              <div className="grid gap-6 md:grid-cols-2">
                <SelectField label="Модель" id="vehicle-model" value={vehicleId} onChange={setVehicleId}>
                  <option value="">Оберіть модель</option>
                  {catalog.map((c) => (
                    <option key={c.id} value={c.id}>{c.make} {c.model} ({c.years})</option>
                  ))}
                </SelectField>
                <label className="block">
                  <span className="label">Стан батареї (SoH), %</span>
                  <input id="vehicle-soh" data-testid="input-vehicle-soh" type="number" min={40} max={100} value={soh}
                    onChange={(e) => setSoh(e.target.value)} className="field" />
                  <span className="mt-1 block text-[12px] text-dim">Зі звіту діагностики батареї або сервісного застосунку для вашої моделі.</span>
                </label>
              </div>

              {selected && (
                <div className="mt-6">
                  <KeyValues rows={[
                    ["Корисна ємність", `${fmt(selected.usableKWh)} кВт·год`],
                    ["Маса з водієм", `${selected.massKg} кг`],
                    ["Коефіцієнт опору", fmt(selected.cd, 3)],
                    ["Заряджання", `${selected.connectors.join(", ")}; ${selected.maxDcKw ? `до ${selected.maxDcKw} кВт DC` : "лише змінний струм"}`],
                  ]} />
                </div>
              )}

              <div className="mt-7 flex flex-wrap gap-3 border-t border-[hsl(var(--border))] pt-5">
                <button type="button" className="action-primary" data-testid="button-save-vehicle" disabled={!selected || !sohValid || busy} onClick={() => void save()}>
                  <Save size={14} /> Зберегти
                </button>
                {vehicle && (
                  <button type="button" className="action-secondary" onClick={() => setEditing(false)}>Скасувати</button>
                )}
                {!sohValid && <span className="self-center text-[13px] text-[hsl(var(--destructive))]">Стан батареї має бути від 40 до 100 %.</span>}
              </div>
              {saveError && <div className="mt-3"><Notice tone="error">{saveError}</Notice></div>}
            </>
          )}
        </Surface>
      )}
    </div>
  );
}
