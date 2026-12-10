import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { installStaleChunkReload } from './lib/stale-chunks';
import { installPwaSupport } from './features/notifications/push/push-client';
import './styles/index.css';

// A tab still on the previous deploy reloads once when a screen chunk is gone (ADR-0021 slice C).
installStaleChunkReload();
// P1b: installable web app and phone notifications (public/sw.js).
installPwaSupport();

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
