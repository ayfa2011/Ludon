import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';
import {
  canTriggerReloadNow,
  markPwaUpdateAvailable,
  registerPwaUpdateExecutor,
} from './utils/pwaUpdate';

if (import.meta.env.PROD) {
  let lastSwCheckAt = 0;
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      markPwaUpdateAvailable();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      if (registration.waiting) {
        markPwaUpdateAvailable();
      }
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        const now = Date.now();
        if (now - lastSwCheckAt < 60_000) return;
        lastSwCheckAt = now;
        registration.update().catch(() => {});
      });
    },
    onRegisterError() {
      // Non-fatal: app runs normally without offline SW caching
    },
  });

  registerPwaUpdateExecutor(async () => {
    if (!canTriggerReloadNow()) {
      throw new Error('Just updated — please wait a moment before reloading again.');
    }
    await updateSW(true);
  });
} else if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((registrations) => {
      registrations.forEach((reg) => {
        const scriptUrl =
          reg.active?.scriptURL ||
          reg.waiting?.scriptURL ||
          reg.installing?.scriptURL ||
          '';
        if (scriptUrl.includes('dev-sw')) {
          reg.unregister().catch(() => {});
        }
      });
    })
    .catch(() => {});
}

createRoot(document.getElementById('root')!).render(<App />);
