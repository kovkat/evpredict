// Login, registration and account page (export and deletion)
import { Download, LogOut, Trash2, UserRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "wouter";
import { Field, Notice, PageHeader, SectionTitle, Surface } from "@/components/kit";
import { deleteAccount, login, logout, register, saveTrips, useAppState, useSession, useVehicle } from "@/lib/storage";
import { plural } from "@/lib/format";

function AuthPage({ mode }: { mode: "login" | "register" }) {
  const isLogin = mode === "login";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!isLogin && password.length < 8) return setError("Пароль має містити щонайменше 8 символів.");
    if (!isLogin && password !== confirm) return setError("Паролі не збігаються.");
    setBusy(true);
    try {
      if (isLogin) await login(email, password); else await register(email, password, name.trim());
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-[hsl(var(--background))] p-5">
      <div className="grid w-full max-w-[940px] overflow-hidden rounded-[14px] border border-[hsl(var(--border))] bg-[hsl(var(--card))] shadow-[0_24px_60px_rgb(20_32_43/.12)] md:grid-cols-[.9fr_1.1fr]">
        <div className="relative hidden flex-col justify-between overflow-hidden bg-[#0f5bb5] p-9 text-white md:flex dark:bg-[#174a8a]">
          <span className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-[8px] border-[1.5px] border-white/90">
              <svg width="15" height="18" viewBox="0 0 15 18" aria-hidden="true"><path d="M9 0 0 10h6l-2 8 11-11H9z" fill="#F5B800" /></svg>
            </span>
            <span className="display text-[17px] font-bold">EVPredict</span>
          </span>
          <div>
            <h2 className="max-w-xs text-[32px] font-bold leading-[1.12] tracking-[-.015em]">Скільки заряду піде саме у вас.</h2>
            <p className="mt-4 max-w-xs text-[14.5px] leading-6 text-white/90">
              Персональний прогноз енергоспоживання за історією ваших поїздок і маршрути між містами України із зарядними зупинками.
            </p>
          </div>
          <div className="-mx-9 -mb-9 bg-[#3a4048] px-0 py-4">
            <div className="lane" />
          </div>
        </div>

        <form className="p-7 sm:p-10" onSubmit={submit}>
          <div className="display mb-8 text-[17px] font-bold md:hidden">EVPredict</div>
          <h1 className="text-[28px] font-bold leading-tight tracking-[-.015em]">{isLogin ? "Увійдіть в EVPredict" : "Створіть обліковий запис"}</h1>
          <p className="mt-2 text-[13.5px] leading-5 text-dim">
            {isLogin ? "Ваш автомобіль, історія поїздок і плани маршрутів зберігаються в обліковому записі." : "Дані зберігаються на сервері, тому доступні з будь-якого пристрою."}
          </p>

          <div className="mt-7 space-y-4">
            {!isLogin && <Field label="Ім'я (необов'язково)" id="auth-name" value={name} onChange={setName} placeholder="Як до вас звертатися" />}
            <Field label="Електронна пошта" id="auth-email" type="email" value={email} onChange={setEmail} placeholder="name@example.com" />
            <Field label="Пароль" id="auth-password" type="password" value={password} onChange={setPassword} placeholder={isLogin ? "Ваш пароль" : "Щонайменше 8 символів"} />
            {!isLogin && <Field label="Повторіть пароль" id="auth-confirm-password" type="password" value={confirm} onChange={setConfirm} />}
          </div>

          <button type="submit" className="action-primary mt-6 w-full" data-testid="button-auth-submit" disabled={busy || !email || !password}>
            {busy ? "Зачекайте" : isLogin ? "Увійти" : "Зареєструватися"}
          </button>

          {error && <div className="mt-4"><Notice tone="error" testId="text-auth-error">{error}</Notice></div>}

          <div className="mt-7 text-center text-[13px] text-dim">
            {isLogin ? "Ще немає облікового запису?" : "Уже маєте обліковий запис?"}{" "}
            <Link href={isLogin ? "/register" : "/login"} data-testid="link-auth-switch" className="font-semibold text-[hsl(var(--primary))] hover:underline">
              {isLogin ? "Зареєструватися" : "Увійти"}
            </Link>
          </div>
        </form>
      </div>
    </main>
  );
}

export const LoginPage = () => <AuthPage mode="login" />;
export const RegisterPage = () => <AuthPage mode="register" />;

export function ProfilePage() {
  const user = useSession();
  const vehicle = useVehicle();
  const allTrips = useAppState((s) => s.trips);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState("");
  const total = Object.values(allTrips).reduce((s, t) => s + t.length, 0);
  const current = vehicle ? allTrips[vehicle.vehicleId]?.length ?? 0 : 0;

  return (
    <div className="animate-enter">
      <PageHeader title="Обліковий запис" description="Вивантаження і видалення ваших даних." />

      <div className="grid max-w-4xl gap-6">
        <Surface className="p-5 md:p-6">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-full border border-[hsl(var(--border))] bg-[hsl(var(--secondary))] text-dim"><UserRound size={20} /></div>
              <div>
                <div className="text-[17px] font-semibold" data-testid="text-profile-name">{user?.name || user?.email}</div>
                <div className="text-[13px] text-dim" data-testid="text-profile-email">{user?.email}</div>
              </div>
            </div>
            <button type="button" className="action-secondary" data-testid="button-logout" onClick={() => void logout()}><LogOut size={14} />Вийти</button>
          </div>
          <div className="mt-5 text-[13px] text-dim">
            У базі: {total} {plural(total, ["поїздка", "поїздки", "поїздок"])} для {Object.keys(allTrips).length} {plural(Object.keys(allTrips).length, ["автомобіля", "автомобілів", "автомобілів"])}.
          </div>
        </Surface>

        <Surface className="p-5 md:p-6">
          <SectionTitle note="Формули, параметри з джерелами і результати перевірки точності на реальних і змодельованих поїздках.">Як рахує система</SectionTitle>
          <Link href="/models" className="action-secondary inline-flex" data-testid="link-models">Моделі та точність</Link>
        </Surface>

        <Surface className="p-5 md:p-6">
          <SectionTitle note="Файл JSON з автомобілями, усіма поїздками, персональними моделями і збереженими планами маршрутів.">Вивантажити дані</SectionTitle>
          <a href={`${import.meta.env.VITE_API_BASE_URL ?? ""}/api/me/export`} download="evpredict-export.json" className="action-secondary inline-flex" data-testid="link-export"><Download size={14} />Завантажити JSON</a>
        </Surface>

        <Surface className="p-5 md:p-6">
          <SectionTitle note={vehicle ? `Видаляє ${current} ${plural(current, ["поїздку", "поїздки", "поїздок"])} автомобіля ${vehicle.label} і скидає персональну модель до параметрів довідника.` : "Спочатку оберіть автомобіль."}>Очистити історію поїздок</SectionTitle>
          {!confirmClear ? (
            <button type="button" className="action-secondary" data-testid="button-clear-history" disabled={!vehicle || !current} onClick={() => setConfirmClear(true)}><Trash2 size={14} />Очистити історію</button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13.5px]">Видалити історію без можливості відновлення?</span>
              <button type="button" className="action-primary" data-testid="button-confirm-clear" onClick={() => { saveTrips(vehicle!.vehicleId, []); setConfirmClear(false); setMessage("Історію очищено."); }}>Так, очистити</button>
              <button type="button" className="action-ghost" onClick={() => setConfirmClear(false)}>Скасувати</button>
            </div>
          )}
          {message && <div className="mt-3 text-[13px] text-[hsl(var(--primary))]">{message}</div>}
        </Surface>

        <Surface className="border-[hsl(var(--destructive)/.3)] p-5 md:p-6">
          <SectionTitle note="Обліковий запис і всі пов'язані дані буде остаточно видалено з бази.">Видалити обліковий запис</SectionTitle>
          {!confirmDelete ? (
            <button type="button" className="action-ghost text-[hsl(var(--destructive))]" data-testid="button-delete-account" onClick={() => setConfirmDelete(true)}><Trash2 size={14} />Видалити обліковий запис</button>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-[13.5px]">Остаточно видалити обліковий запис і всі дані?</span>
              <button type="button" className="action-primary bg-[hsl(var(--destructive))]" data-testid="button-confirm-delete" onClick={() => void deleteAccount().catch((e: Error) => setMessage(e.message))}>Так, видалити</button>
              <button type="button" className="action-ghost" onClick={() => setConfirmDelete(false)}>Скасувати</button>
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}
