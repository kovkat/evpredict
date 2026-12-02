import {
  Activity,
  AlertTriangle,
  BatteryMedium,
  BrainCircuit,
  CarFront,
  ChevronLeft,
  ChevronRight,
  History,
  LayoutDashboard,
  Menu,
  Navigation,
  Download,
  WifiOff,
  Moon,
  PlugZap,
  Route as RouteIcon,
  Sun,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Link, useLocation } from "wouter";
import { useSession, useSyncError, useVehicle } from "@/lib/storage";
import { setTheme, useTheme } from "@/lib/theme";
import { MODE_LABEL, useDataMode } from "@/lib/data-mode";
import { pendingRequests } from "@/lib/api";
import { isIos, isStandalone, promptInstall, useInstallPrompt, useOnline } from "@/lib/pwa";

const primaryNavigation = [
  { href: "/dashboard", label: "Огляд", icon: LayoutDashboard, id: "dashboard" },
  { href: "/vehicle", label: "Автомобіль", icon: CarFront, id: "vehicle" },
  { href: "/prediction", label: "Прогноз поїздки", icon: BrainCircuit, id: "prediction" },
  { href: "/routes", label: "Маршрути", icon: RouteIcon, id: "routes" },
  { href: "/drive", label: "У дорозі", icon: Navigation, id: "drive" },
  { href: "/trips", label: "Історія поїздок", icon: History, id: "trips" },
  { href: "/consumption", label: "Моє споживання", icon: Activity, id: "consumption" },
  { href: "/charging", label: "Зарядні станції", icon: PlugZap, id: "charging" },
];

function NavItem({
  href,
  label,
  id,
  icon: Icon,
  collapsed,
  onNavigate,
}: {
  href: string;
  label: string;
  id: string;
  icon: typeof LayoutDashboard;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  const [location] = useLocation();
  const active = location === href;

  return (
    <Link
      href={href}
      onClick={onNavigate}
      data-testid={`link-nav-${id}`}
      title={collapsed ? label : undefined}
      aria-current={active ? "page" : undefined}
      className={`relative flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-[13.5px] font-medium transition-colors duration-150 ${
        active
          ? "bg-[hsl(var(--sidebar-active))] font-semibold text-[hsl(var(--sidebar-active-foreground))]"
          : "text-[hsl(var(--sidebar-muted))] hover:bg-[hsl(var(--sidebar-hover))] hover:text-[hsl(var(--sidebar-foreground))]"
      } ${collapsed ? "justify-center px-2" : ""}`}
    >
      {active && <span className="absolute -left-3 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-[hsl(var(--primary))]" />}
      <Icon size={18} strokeWidth={active ? 2.2 : 1.8} className="shrink-0" />
      {!collapsed && <span>{label}</span>}
    </Link>
  );
}

/** Which data the screens show; learning mode is marked so it is never taken for live data */
function ModeChip() {
  const mode = useDataMode();
  return (
    <Link href="/profile#data-sources" data-testid="chip-data-mode" title="Джерела даних"
      className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[12px] sm:px-3 font-medium ${mode === "live" ? "border-[hsl(var(--ok)/.5)] text-[hsl(var(--ok))]" : "border-[hsl(var(--accent))] bg-[hsl(var(--accent)/.18)] text-[hsl(var(--foreground))]"}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${mode === "live" ? "bg-[hsl(var(--ok))]" : "bg-[hsl(var(--warn))]"}`} aria-hidden="true" />
      <span className="sm:hidden">{mode === "live" ? "Реальні" : "Навчальний"}</span><span className="hidden sm:inline">{MODE_LABEL[mode]}</span>
    </Link>
  );
}

function ThemeToggle() {
  const theme = useTheme();
  const dark = theme === "dark";
  return (
    <button
      type="button"
      onClick={() => setTheme(dark ? "light" : "dark")}
      data-testid="button-theme"
      aria-pressed={dark}
      aria-label={dark ? "Світла тема" : "Темна тема"}
      title={dark ? "Світла тема" : "Темна тема"}
      className="action-ghost h-9 w-9 p-0"
    >
      {dark ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  );
}

/** Moving lane marking under the top bar while requests are in flight */
function LoadingLane() {
  const busy = useSyncExternalStore(pendingRequests.subscribe, () => pendingRequests.get() > 0);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!busy) { setShown(false); return; }
    const t = setTimeout(() => setShown(true), 250);
    return () => clearTimeout(t);
  }, [busy]);
  return (
    <div className={`lane-progress pointer-events-none absolute inset-x-0 -bottom-px h-[3px] transition-opacity duration-300 ${shown ? "opacity-100" : "opacity-0"}`}
      role="status" aria-live="polite" aria-label={shown ? "Завантаження" : undefined} />
  );
}

// phone: the main screens stay under the thumb, the rest is in the side menu
const bottomNavigation = [
  { href: "/dashboard", label: "Огляд", icon: LayoutDashboard, id: "dashboard" },
  { href: "/prediction", label: "Прогноз", icon: BrainCircuit, id: "prediction" },
  { href: "/routes", label: "Маршрут", icon: RouteIcon, id: "routes" },
  { href: "/drive", label: "У дорозі", icon: Navigation, id: "drive" },
];

function BottomNav({ onMore }: { onMore: () => void }) {
  const [location] = useLocation();
  const cell = "flex min-h-[56px] flex-1 flex-col items-center justify-center gap-1 text-[11px] font-medium";
  return (
    <nav aria-label="Швидкий перехід" data-testid="nav-bottom"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-[hsl(var(--border))] bg-[hsl(var(--background)/.94)] pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden">
      {bottomNavigation.map(({ href, label, icon: Icon, id }) => {
        const active = location === href;
        return (
          <Link key={href} href={href} data-testid={`link-bottom-${id}`} aria-current={active ? "page" : undefined}
            className={`${cell} ${active ? "text-[hsl(var(--primary))]" : "text-[hsl(var(--muted-foreground))]"}`}>
            <Icon size={21} strokeWidth={active ? 2.2 : 1.8} />{label}
          </Link>
        );
      })}
      <button type="button" onClick={onMore} data-testid="button-open-navigation" aria-label="Ще: усе меню" aria-haspopup="dialog" className={`${cell} text-[hsl(var(--muted-foreground))]`}>
        <Menu size={21} strokeWidth={1.8} />Ще
      </button>
    </nav>
  );
}

function InstallHint() {
  const prompt = useInstallPrompt();
  if (isStandalone()) return null;
  if (prompt) {
    return (
      <button type="button" onClick={() => void promptInstall()} data-testid="button-install"
        className="mb-1 flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-[13.5px] font-medium text-[hsl(var(--sidebar-foreground))] hover:bg-[hsl(var(--sidebar-hover))]">
        <Download size={18} strokeWidth={1.8} />Встановити на телефон
      </button>
    );
  }
  if (isIos()) return <p className="mb-2 px-3 text-[12px] leading-5 text-[hsl(var(--sidebar-muted))]" data-testid="text-install-ios">Щоб встановити застосунок, у Safari натисніть «Поділитися» і «На початковий екран».</p>;
  return null;
}

export function AppShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const vehicle = useVehicle();
  const user = useSession();
  const syncError = useSyncError();
  const online = useOnline();

  const closeMobile = () => setMobileOpen(false);

  return (
    <div className="min-h-[100dvh]">
      <a href="#content" className="fixed left-3 top-3 z-50 -translate-y-20 rounded-lg bg-[hsl(var(--primary))] px-4 py-2.5 text-[13.5px] font-semibold text-white transition-transform focus:translate-y-0">Перейти до вмісту</a>
      <div
        className={`fixed inset-0 z-30 bg-black/50 transition-opacity md:hidden ${
          mobileOpen ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={closeMobile}
      />

      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-[hsl(var(--sidebar-border))] bg-[hsl(var(--sidebar))] px-3 py-5 text-[hsl(var(--sidebar-foreground))] transition-transform duration-300 md:translate-x-0 ${
          collapsed ? "md:w-[76px]" : ""
        } ${mobileOpen ? "translate-x-0" : "-translate-x-full"}`}
      >
        <div className={`mb-7 flex items-center ${collapsed ? "justify-center" : "justify-between px-1"}`}>
          <Link
            href="/dashboard"
            onClick={closeMobile}
            data-testid="link-brand"
            className="flex items-center gap-2.5"
          >
            <span className="sign flex h-9 w-9 items-center justify-center !rounded-[10px]">
              <svg width="15" height="18" viewBox="0 0 15 18" aria-hidden="true">
                <path d="M9 0 0 10h6l-2 8 11-11H9z" fill="#F5B800" />
              </svg>
            </span>
            {!collapsed && (
              <span className="display text-[17px] font-bold tracking-[-.01em]">EVPredict</span>
            )}
          </Link>

          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Закрити меню"
            data-testid="button-close-navigation"
            className="rounded-md p-1.5 text-[hsl(var(--sidebar-muted))] hover:text-[hsl(var(--sidebar-foreground))] md:hidden"
          >
            <X size={18} />
          </button>
        </div>

        <nav aria-label="Основне меню" className="space-y-0.5">
          {primaryNavigation.map((item) => (
            <NavItem key={item.href} {...item} collapsed={collapsed} onNavigate={closeMobile} />
          ))}
        </nav>


        <div className="mt-auto space-y-1 border-t border-[hsl(var(--sidebar-border))] pt-3">
          <InstallHint />
          <NavItem
            href="/profile"
            label="Обліковий запис"
            id="profile"
            icon={UserRound}
            collapsed={collapsed}
            onNavigate={closeMobile}
          />

          <button
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            data-testid="button-collapse-navigation"
            className="mt-1 hidden w-full items-center gap-3 rounded-md px-3 py-2 text-[13px] text-[hsl(var(--sidebar-muted))] hover:bg-[hsl(var(--sidebar-hover))] hover:text-[hsl(var(--sidebar-foreground))] md:flex"
          >
            {collapsed ? (
              <ChevronRight size={16} className="mx-auto" />
            ) : (
              <>
                <ChevronLeft size={16} />
                <span>Згорнути меню</span>
              </>
            )}
          </button>
        </div>
      </aside>

      <div
        className={`min-h-[100dvh] transition-[padding] duration-300 md:pl-[248px] ${
          collapsed ? "md:pl-[76px]" : ""
        }`}
      >
        <header className="sticky top-0 z-20 flex h-[64px] items-center justify-between border-b border-[hsl(var(--border)/.7)] bg-[hsl(var(--background)/.72)] px-5 backdrop-blur-xl md:px-9">
          <Link href="/dashboard" className="flex items-center gap-2 md:hidden" aria-label="EVPredict">
            <span className="sign flex h-8 w-8 items-center justify-center !rounded-[9px]">
              <svg width="13" height="16" viewBox="0 0 15 18" aria-hidden="true"><path d="M9 0 0 10h6l-2 8 11-11H9z" fill="#F5B800" /></svg>
            </span>
            <span className="display text-[16px] font-bold">EVPredict</span>
          </Link>

          <Link
            href="/vehicle"
            className="ml-auto mr-2 hidden items-center gap-2.5 rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--card))] py-1 pl-1 pr-3.5 text-[13px] shadow-[0_1px_2px_hsl(218_45%_20%/.05)] transition-colors hover:border-[hsl(var(--primary)/.5)] sm:inline-flex"
            title="Автомобіль"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[hsl(var(--sidebar-active))] text-[hsl(var(--primary))]"><CarFront size={15} /></span>
            {vehicle ? (
              <>
                <span className="font-medium" data-testid="text-header-vehicle">{vehicle.label}</span>
                <span className="num flex items-center gap-1 text-dim"><BatteryMedium size={15} />{Math.round(vehicle.sohPct)} %</span>
              </>
            ) : (
              <span className="text-dim" data-testid="text-header-vehicle">Автомобіль не обрано</span>
            )}
          </Link>

          <div className="flex items-center gap-1">
            <ModeChip />
            <ThemeToggle />
            <Link
              href="/profile"
              data-testid="link-header-profile"
              aria-label="Обліковий запис"
              className="ml-1 flex h-9 w-9 items-center justify-center rounded-full bg-[hsl(var(--secondary))] text-[13px] font-semibold text-[hsl(var(--secondary-foreground))] transition-colors hover:bg-[hsl(var(--primary))] hover:text-[hsl(var(--primary-foreground))]"
            >
              {(user?.name || user?.email || "?").slice(0, 1).toUpperCase()}
            </Link>
          </div>
          <LoadingLane />
        </header>

        <main id="content" tabIndex={-1} className="mx-auto max-w-[1360px] px-4 pb-[calc(84px+env(safe-area-inset-bottom))] pt-5 outline-none sm:px-5 md:px-9 md:py-9">
          {!online && (
            <div data-testid="text-offline" className="mb-5 flex items-start gap-2 rounded-lg border border-[hsl(var(--warn)/.45)] bg-[hsl(var(--warn)/.08)] p-3 text-[13px]">
              <WifiOff size={15} className="mt-0.5 shrink-0" />Немає мережі. Показано збережені дані: прогноз рахується на пристрої, збережені плани відкриваються, а новий план і статус станцій з'являться, коли мережа повернеться.
            </div>
          )}
          {syncError && (
            <div data-testid="text-sync-error" className="mb-5 flex items-start gap-2 rounded-lg border border-[hsl(var(--destructive)/.4)] bg-[hsl(var(--destructive)/.08)] p-3 text-[13px] text-[hsl(var(--destructive))]">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />{syncError}
            </div>
          )}
          {children}
        </main>
      </div>
      <BottomNav onMore={() => setMobileOpen(true)} />
    </div>
  );
}
