import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { initTheme } from './lib/theme-store';

initTheme();

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Missing #root element');

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Register the hand-written service worker in production only, so the
// Vite dev server / HMR is unaffected. See public/sw.js for the rules
// (app shell + posters cached; streams/media are never cached).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => undefined))
      .catch(() => {
        /* Offline support is progressive enhancement; ignore failures. */
      });
  });
}
