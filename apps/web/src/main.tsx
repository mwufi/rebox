import '@fontsource-variable/newsreader/opsz.css';
import '@fontsource-variable/newsreader/opsz-italic.css';
import '@fontsource-variable/instrument-sans/index.css';
import '@fontsource-variable/spline-sans-mono/index.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AppRoutes } from './App';
import { locate } from './lib/servers';
import { ServerProvider } from './lib/session';

const here = locate(window.location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ServerProvider serverKey={here.key}>
      <BrowserRouter basename={here.basename} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AppRoutes />
      </BrowserRouter>
    </ServerProvider>
  </StrictMode>,
);
