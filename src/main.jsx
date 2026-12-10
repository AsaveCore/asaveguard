import React from 'react';
import { createRoot } from 'react-dom/client';
import { usePath } from './lib/router.js';
import { I18nProvider } from './lib/i18n.jsx';
import App from './App.jsx';
import Landing from './pages/Landing.jsx';
import Login from './pages/Login.jsx';
import DevConsole from './pages/DevConsole.jsx';
import './index.css';

/* Public marketing site (/), sign-in (/login), the Dev & Admin Console (/dev —
   strict ADMIN_EMAIL guard, non-admins are redirected back to /), and
   everything else → the QA dashboard (sign-in required — the 10-run free
   trial is bound to the account). */
function Router() {
  const path = usePath();
  if (path === '/login') return <Login />;
  if (path === '/' || path === '/index.html') return <Landing />;
  if (path === '/dev' || path.startsWith('/dev/')) return <DevConsole />;
  return <App />;
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <I18nProvider>
      <Router />
    </I18nProvider>
  </React.StrictMode>
);
