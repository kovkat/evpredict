import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { initTheme } from '@/lib/theme';
import { registerServiceWorker } from '@/lib/pwa';

import './index.css';

initTheme();
registerServiceWorker();

createRoot(document.getElementById('root')!, {
  onCaughtError: () => undefined,
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
