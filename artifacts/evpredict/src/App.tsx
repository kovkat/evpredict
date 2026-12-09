import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Redirect, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { ErrorBoundary } from '@/components/error-boundary';
import { AppShell } from '@/components/app-shell';
import NotFound from '@/pages/not-found';
import { LoginPage, RegisterPage, ProfilePage } from '@/pages/account-pages';
import { DashboardPage } from '@/pages/dashboard-page';
import { VehiclePage } from '@/pages/vehicle-page';
import { PredictionPage } from '@/pages/prediction-page';
import { ChargingPage } from '@/pages/charging-page';
import { boot, useAppState } from '@/lib/storage';
import { keptScroll, saveScroll } from '@/lib/kept';

// chart-heavy pages are lazy-loaded
const TripsPage = lazy(() => import('@/pages/trips-page').then((m) => ({ default: m.TripsPage })));
const RoutePlannerPage = lazy(() => import('@/pages/route-page').then((m) => ({ default: m.RoutePlannerPage })));
const ConsumptionPage = lazy(() => import('@/pages/consumption-page').then((m) => ({ default: m.ConsumptionPage })));
const DrivePage = lazy(() => import('@/pages/drive-page').then((m) => ({ default: m.DrivePage })));
const ModelsPage = lazy(() => import('@/pages/models-page').then((m) => ({ default: m.ModelsPage })));

const PUBLIC = ['/login', '/register'];

function Shell({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  // each page opens where it was left: the scroll position is kept per path
  useEffect(() => {
    const y = keptScroll(location) ?? 0;
    let n = 0, id = 0;
    // the kept content may take a frame or two to reach its height
    const go = () => { window.scrollTo(0, y); if (++n < 10 && Math.abs(window.scrollY - y) > 2) id = requestAnimationFrame(go); };
    id = requestAnimationFrame(go);
    const onScroll = () => saveScroll(location);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { cancelAnimationFrame(id); window.removeEventListener('scroll', onScroll); };
  }, [location]);
  return <AppShell><Suspense fallback={null}>{children}</Suspense></AppShell>;
}

const TITLES: Record<string, string> = {
  '/login': 'Вхід', '/register': 'Реєстрація', '/dashboard': 'Огляд', '/vehicle': 'Автомобіль', '/battery': 'Моє споживання', '/consumption': 'Моє споживання',
  '/prediction': 'Прогноз поїздки', '/trips': 'Історія поїздок', '/behavior': 'Моє споживання', '/routes': 'Маршрути',
  '/charging': 'Зарядні станції', '/drive': 'У дорозі', '/models': 'Моделі та точність', '/profile': 'Обліковий запис',
};

function Splash({ text, action }: { text: string; action?: ReactNode }) {
  return (
    <main className="flex min-h-[100dvh] flex-col items-center justify-center gap-5 p-6 text-center">
      <span className="flex items-center gap-2.5">
        <span className="sign flex h-10 w-10 items-center justify-center !rounded-[11px]">
          <svg width="16" height="19" viewBox="0 0 15 18" aria-hidden="true"><path d="M9 0 0 10h6l-2 8 11-11H9z" fill="#F5B800" /></svg>
        </span>
        <span className="display text-[20px] font-bold">EVPredict</span>
      </span>
      {!action && <span className="lane-progress block h-[3px] w-40 rounded-full" aria-hidden="true" />}
      <span className="max-w-sm text-[14px] text-dim" role="status" data-testid="text-splash">{text}</span>
      {action}
    </main>
  );
}

function Router() {
  const [location] = useLocation();
  const status = useAppState((s) => s.status);
  const bootError = useAppState((s) => s.bootError);
  useEffect(() => { document.title = TITLES[location] ? `${TITLES[location]} | EVPredict` : 'EVPredict'; }, [location]);

  if (status === 'loading') return <Splash text="Завантажуємо ваші дані" />;
  if (status === 'offline') {
    return <Splash text={bootError} action={<button type="button" className="action-primary" onClick={() => void boot()}>Спробувати ще раз</button>} />;
  }
  const isPublic = PUBLIC.includes(location);
  if (status === 'anon' && !isPublic) return <Redirect to="/login" replace />;
  if (status === 'ready' && isPublic) return <Redirect to="/dashboard" replace />;

  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/login" component={LoginPage} />
        <Route path="/register" component={RegisterPage} />
        <Route path="/"><Redirect to="/dashboard" replace /></Route>
        <Route path="/dashboard"><Shell><DashboardPage /></Shell></Route>
        <Route path="/vehicle"><Shell><VehiclePage /></Shell></Route>
        <Route path="/consumption"><Shell><ConsumptionPage /></Shell></Route>
        <Route path="/battery"><Shell><ConsumptionPage initial="battery" /></Shell></Route>
        <Route path="/prediction"><Shell><PredictionPage /></Shell></Route>
        <Route path="/trips"><Shell><TripsPage /></Shell></Route>
        <Route path="/behavior"><Shell><ConsumptionPage initial="driver" /></Shell></Route>
        <Route path="/routes"><Shell><RoutePlannerPage /></Shell></Route>
        <Route path="/charging"><Shell><ChargingPage /></Shell></Route>
        <Route path="/drive"><Shell><DrivePage /></Shell></Route>
        <Route path="/models"><Shell><ModelsPage /></Shell></Route>
        <Route path="/profile"><Shell><ProfilePage /></Shell></Route>
        <Route path="/settings"><Redirect to="/profile" replace /></Route>
        <Route><Shell><NotFound /></Shell></Route>
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  useEffect(() => { void boot(); }, []);
  return (
    <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <Router />
    </WouterRouter>
  );
}

export default App;
