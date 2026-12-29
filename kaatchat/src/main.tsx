import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { applyPrefs } from './app/prefs';
import { desktop, isDesktop } from './platform/desktop';
import './styles.css';

applyPrefs();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// The Claude connection, where this build has one. It answers only when it is turned on in Settings.
if (desktop?.connect) void import('./connect/host').then((m) => m.startConnect(desktop!.connect!));

// Offline shell for the web build (the desktop app is already offline).
if (import.meta.env.PROD && !isDesktop && 'serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
