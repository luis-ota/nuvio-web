import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { initTheme } from './lib/theme-store';

// The inline script in index.html already applied these same CSS variables
// before first paint; initTheme keeps the store in sync and re-applies them.
initTheme();

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');

// StrictMode only double-renders in development; in production builds React
// treats it as a no-op, so it costs nothing on first paint. Keep it.
createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Register the hand-written service worker in production only, so the
// Vite dev server / HMR is unaffected. See public/sw.js for the rules
// (app shell + posters cached; streams/media are never cached).
//
// Registration waits for the window load event and then for an idle
// callback (with a hard timeout fallback), so installing the worker and
// precaching the app shell never compete with first paint or the hero
// image. The timeout bounds the delay, so offline support is still
// installed on the first visit and the update check via reg.update()
// still runs, shortly after load.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  let registerAttempted = false;
  const registerServiceWorker = () => {
    if (registerAttempted) return;
    registerAttempted = true;
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => undefined))
      .catch(() => {
        /* Offline support is progressive enhancement; ignore failures. */
      });
  };
  const scheduleRegistration = () => {
    const idleWindow = window as Window & {
      requestIdleCallback?: (cb: () => void, options?: { timeout: number }) => number;
    };
    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleWindow.requestIdleCallback(registerServiceWorker, { timeout: 2500 });
    } else {
      window.setTimeout(registerServiceWorker, 2500);
    }
  };
  if (document.readyState === 'complete') {
    scheduleRegistration();
  } else {
    window.addEventListener('load', scheduleRegistration, { once: true });
  }
}
