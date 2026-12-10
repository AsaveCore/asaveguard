import { useEffect, useState } from 'react';

/* Tiny path router — no dependency. The Express backend serves
   index.html for every GET path, so real URLs like /login and /app
   work on reload and on deep links. */

export function navigate(path) {
  if (window.location.pathname === path) return;
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export function usePath() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return path;
}

/* Theme helpers shared by Landing / Login / Dashboard */
export function loadTheme() {
  try {
    const raw = localStorage.getItem('qa-theme-v2');
    const t = JSON.parse(raw);
    return t === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(theme) {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.classList.toggle('light', theme !== 'dark');
  localStorage.setItem('qa-theme-v2', JSON.stringify(theme === 'dark' ? 'dark' : 'light'));
}
