import '@fontsource-variable/instrument-sans/index.css';
import '@fontsource-variable/spline-sans-mono/index.css';
import './styles/base.css';
import './styles/pages.css';
import './styles/ui.css';
import './styles/frame.css';
import './styles/table.css';
import './styles/entry.css';
import './styles/graph.css';
import './styles/lists.css';
import './styles/home.css';
import './styles/crm.css';
import './styles/settings.css';
import './styles/edits.css';
import './styles/bots.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from './App';
import { locate } from './lib/servers';
import { ServerProvider } from './lib/session';
import { returnFromProvider } from './lib/signin';

// After an update, an open tab asks for page files that are gone: read the app again, once.
window.addEventListener('vite:preloadError', (e) => {
  const last = Number(sessionStorage.getItem('rebox.reloaded'));
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem('rebox.reloaded', String(Date.now()));
  e.preventDefault();
  window.location.reload();
});

const here = locate(window.location.pathname);
await returnFromProvider();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServerProvider serverKey={here.key}>
      <BrowserRouter basename={here.basename} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppRoutes />
      </BrowserRouter>
    </ServerProvider>
  </StrictMode>,
);
