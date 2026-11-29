// Shared page UI: header, surface, empty state, stat, inputs
import { Battery, Database } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "wouter";

export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-8 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 className="text-[28px] font-bold leading-[1.15] tracking-[-.015em] text-[hsl(var(--foreground))] md:text-[34px]">
          {title}
        </h1>

        {description && (
          <p className="mt-2 max-w-[62ch] text-[14.5px] leading-6 text-dim">
            {description}
          </p>
        )}
      </div>

      {action}
    </div>
  );
}

export function Surface({
  children,
  className = "",
  ...props
}: {
  children: ReactNode;
  className?: string;
  [key: string]: unknown;
}) {
  return (
    <section className={`surface rounded-[14px] ${className}`} {...props}>
      {children}
    </section>
  );
}

export function EmptyState({
  icon: Icon = Database,
  title,
  detail,
  action,
}: {
  icon?: typeof Database;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-[190px] flex-col items-center justify-center px-6 py-10 text-center">
      <Icon size={26} strokeWidth={1.4} className="mb-3 text-[hsl(var(--muted-foreground)/.7)]" />

      <div
        data-testid="text-empty"
        className="text-[15px] font-semibold text-[hsl(var(--foreground))]"
      >
        {title}
      </div>

      <div className="mt-1 max-w-sm text-[13px] leading-5 text-dim">
        {detail}
      </div>

      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function MetricCard({
  icon: Icon,
  label,
  value,
  note,
  accent = false,
  href,
  testId,
}: {
  icon: typeof Battery;
  label: string;
  value: string;
  note: string;
  accent?: boolean;
  href?: string;
  testId?: string;
}) {
  const body = (
    <div
      className={`surface h-full rounded-[14px] p-5 transition-colors duration-150 ${
        href ? "cursor-pointer hover:border-[hsl(var(--primary)/.5)]" : ""
      }`}
    >
      <div className="flex items-center gap-2 text-[13px] font-medium text-dim">
        <Icon size={16} strokeWidth={1.8} className={accent ? "text-[hsl(var(--primary))]" : ""} />
        {label}
      </div>

      <div
        data-testid={testId ? `text-metric-${testId}` : undefined}
        className={`display num mt-3 text-[30px] font-bold leading-none tracking-[-.01em] ${
          accent ? "text-[hsl(var(--primary))]" : "text-[hsl(var(--foreground))]"
        }`}
      >
        {value}
      </div>

      <div className="mt-2 text-[12.5px] text-dim">{note}</div>
    </div>
  );

  return href ? (
    <Link href={href} data-testid={testId ? `link-metric-${testId}` : undefined}>
      {body}
    </Link>
  ) : (
    body
  );
}

export function StatusPill({
  children,
  muted = false,
}: {
  children: ReactNode;
  muted?: boolean;
}) {
  return (
    <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[12px] font-medium ${muted ? "bg-[hsl(var(--secondary))] text-dim" : "bg-[hsl(var(--ok)/.12)] text-[hsl(var(--ok))]"}`}>
      {children}
    </span>
  );
}

export function Field({
  label,
  id,
  placeholder,
  type = "text",
  value,
  onChange,
}: {
  label: string;
  id: string;
  placeholder?: string;
  type?: string;
  value?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>

      <input
        id={id}
        data-testid={`input-${id}`}
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        className="field"
      />
    </label>
  );
}

export function SelectField({
  label,
  id,
  children,
  value,
  onChange,
}: {
  label: string;
  id: string;
  children: ReactNode;
  value?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="label">{label}</span>

      <select
        id={id}
        data-testid={`select-${id}`}
        value={value}
        onChange={(event) => onChange?.(event.target.value)}
        className="select-field"
      >
        {children}
      </select>
    </label>
  );
}

export function NumberInput({ id, label, unit, value, onChange, hint }: { id: string; label: string; unit?: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}{unit ? <span className="font-normal">, {unit}</span> : null}</span>
      <input id={id} data-testid={`input-${id}`} type="number" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className="field" />
      {hint && <span className="mt-1 block text-[12px] text-dim">{hint}</span>}
    </label>
  );
}

export function Notice({ tone = "info", children, testId }: { tone?: "info" | "ok" | "warn" | "error"; children: ReactNode; testId?: string }) {
  const cls = {
    info: "border-[hsl(var(--border))] text-dim",
    ok: "border-[hsl(var(--ok))] bg-[hsl(var(--ok)/.07)] text-[hsl(var(--foreground))]",
    warn: "border-[hsl(var(--accent))] bg-[hsl(var(--accent)/.12)] text-[hsl(var(--foreground))]",
    error: "border-[hsl(var(--destructive))] bg-[hsl(var(--destructive)/.07)] text-[hsl(var(--destructive))]",
  }[tone];
  return <div data-testid={testId} className={`rounded-r-md border-l-[3px] px-3.5 py-2.5 text-[13px] leading-5 ${cls}`}>{children}</div>;
}

/** Small key-value table */
export function KeyValues({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
      {rows.map(([k, v]) => (
        <div key={k} className="border-t border-[hsl(var(--border))] pt-2">
          <dt className="text-[12.5px] text-dim">{k}</dt>
          <dd className="num mt-0.5 text-[15px] font-semibold">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SectionTitle({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <div className="mb-4">
      <h2 className="text-[17px] font-semibold tracking-[-.005em]">{children}</h2>
      {note && <div className="mt-1 text-[13px] leading-5 text-dim">{note}</div>}
    </div>
  );
}

/** Row of figures in one panel, separated by rules */
export function StatStrip({ items, testPrefix = "text-metric" }: { items: { id: string; label: string; value: string; note?: string; href?: string; accent?: boolean }[]; testPrefix?: string }) {
  return (
    <div className="surface mb-6 grid grid-cols-2 overflow-hidden rounded-[14px] lg:grid-cols-4">
      {items.map((m, i) => {
        const body = (
          <>
            <div className="text-[13px] text-dim">{m.label}</div>
            <div data-testid={`${testPrefix}-${m.id}`} className={`display num mt-1 text-[24px] font-bold leading-tight ${m.accent ? "text-[hsl(var(--primary))]" : ""}`}>{m.value}</div>
            {m.note && <div className="mt-1 text-[12.5px] leading-[1.4] text-dim">{m.note}</div>}
          </>
        );
        const cls = `block p-5 ${i % 2 ? "border-l" : ""} ${i >= 2 ? "border-t lg:border-t-0" : ""} ${i === 2 ? "lg:border-l" : ""} border-[hsl(var(--border))]`;
        return m.href
          ? <Link key={m.id} href={m.href} className={`${cls} transition-colors hover:bg-[hsl(var(--secondary)/.5)]`}>{body}</Link>
          : <div key={m.id} className={cls}>{body}</div>;
      })}
    </div>
  );
}

/** Quiet note in the page header */
export function HeaderNote({ children }: { children: ReactNode }) {
  return <div className="text-[13px] text-dim lg:max-w-[280px] lg:text-right">{children}</div>;
}

/** Chart with a text alternative; the drawing itself is hidden from screen readers */
export function ChartFrame({ label, className = "", testId, children }: { label: string; className?: string; testId?: string; children: ReactNode }) {
  return (
    <div role="img" aria-label={label} className={className} data-testid={testId}>
      <div aria-hidden="true" className="h-full w-full">{children}</div>
    </div>
  );
}
