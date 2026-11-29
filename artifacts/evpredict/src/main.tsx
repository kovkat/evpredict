import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { initTheme } from '@/lib/theme';

import './index.css';

initTheme();

createRoot(document.getElementById('root')!, {
  onCaughtError: () => undefined,
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
