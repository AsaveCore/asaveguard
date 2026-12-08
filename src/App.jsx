import React, { useCallback, useEffect, useRef, useState } from 'react';
import CommandBar from './components/CommandBar.jsx';
import CctvCard from './components/CctvCard.jsx';
import TerminalCard from './components/TerminalCard.jsx';
import DiscoveryFeed from './components/DiscoveryFeed.jsx';
import KpiCards from './components/KpiCards.jsx';
import AiSummaryCard from './components/AiSummaryCard.jsx';
import BugInspector from './components/BugInspector.jsx';
import Lightbox from './components/Lightbox.jsx';
import { fmtElapsed, normalizeUrlInput } from './lib/util.js';

const ZERO_STATS = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };

function loadLS(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

export default function App() {
  /* ---------------- theme ---------------- */
  // Default is LIGHT mode. Key is qa-theme-v2 so the new default also applies
  // to browsers that still hold a preference saved under the old key;
  // a chosen theme (light/dark) is still remembered across sessions.
  const [theme, setTheme] = useState(() => loadLS('qa-theme-v2', 'light'));
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    localStorage.setItem('qa-theme-v2', JSON.stringify(theme));
  }, [theme]);

  const toggleTheme = useCallback(() => {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
    window.setTimeout(() => root.classList.remove('theme-switching'), 340);
  }, []);

  /* ---------------- form state ---------------- */
  // Target URL starts blank; the last entered URL and Auto-Login credentials
  // are remembered in localStorage across sessions.
  const [url, setUrl] = useState(() => loadLS('qa-url', ''));
  const [mode, setMode] = useState(() => loadLS('qa-mode', 'smoke'));
  const [viewportMode, setViewportMode] = useState(() => loadLS('qa-viewport', 'both'));
  const [credentials, setCredentials] = useState(() => {
    const saved = loadLS('qa-credentials', { username: '', password: '' });
    return {
      username: (saved && saved.username) || '',
      password: (saved && saved.password) || ''
    };
  });
  const [history, setHistory] = useState(() => loadLS('qa-history', []));
  const [headed, setHeaded] = useState(() => loadLS('qa-headed', false)); // headed Chromium toggle
  /* ---- additive plugin state (Modules 1-3) ---- */
  const [nativeCfg, setNativeCfg] = useState(() => loadLS('qa-native', { appPath: null, appFile: null, appId: '', deviceUdid: '', platform: 'android' }));
  const [chaosExtras, setChaosExtras] = useState(() => loadLS('qa-chaos-extras', { canaryCycle: true, faults: 'off', offline: false }));

  useEffect(() => localStorage.setItem('qa-url', JSON.stringify(url)), [url]);
  useEffect(() => localStorage.setItem('qa-mode', JSON.stringify(mode)), [mode]);
  useEffect(() => localStorage.setItem('qa-viewport', JSON.stringify(viewportMode)), [viewportMode]);
  useEffect(() => localStorage.setItem('qa-credentials', JSON.stringify(credentials)), [credentials]);
  useEffect(() => localStorage.setItem('qa-headed', JSON.stringify(headed)), [headed]);
  useEffect(() => localStorage.setItem('qa-native', JSON.stringify(nativeCfg)), [nativeCfg]);
  useEffect(() => localStorage.setItem('qa-chaos-extras', JSON.stringify(chaosExtras)), [chaosExtras]);

  const removeFromHistory = (h) =>
    setHistory((prev) => {
      const next = prev.filter((x) => x !== h);
      localStorage.setItem('qa-history', JSON.stringify(next));
      return next;
    });

  /* ---------------- run state ---------------- */
  const [status, setStatus] = useState('idle');
  const [stats, setStats] = useState(ZERO_STATS);
  const [issues, setIssues] = useState([]);
  const [logs, setLogs] = useState([]);
  const [runStartedAt, setRunStartedAt] = useState(null);
  const [elapsed, setElapsed] = useState('0:00');
  const [error, setError] = useState(null);
  const [lightbox, setLightbox] = useState(null);
  const [summary, setSummary] = useState(null);
  const [runId, setRunId] = useState(0); // increments per finished run → key for the AI summary card
  const [runTarget, setRunTarget] = useState(''); // URL of the last started run (for the AI report)
  /* ---- live visual monitor & real-time data inspector ---- */
  const [frame, setFrame] = useState(null); // latest live JPEG frame
  const [activity, setActivity] = useState(null); // "Scanning…" banner state
  const [found, setFound] = useState([]); // "What I Found" discovery events (newest first)
  const esRef = useRef(null);

  const running = status === 'running' || status === 'stopping';

  /* ---------------- SSE ---------------- */
  useEffect(() => {
    const es = new EventSource('/api/events');
    esRef.current = es;

    es.addEventListener('log', (e) => {
      const entry = JSON.parse(e.data);
      setLogs((prev) => {
        const next = [...prev, entry];
        return next.length > 500 ? next.slice(next.length - 500) : next;
      });
    });

    es.addEventListener('issue', (e) => {
      const issue = JSON.parse(e.data);
      setIssues((prev) => [issue, ...prev].slice(0, 100));
    });

    es.addEventListener('stats', (e) => setStats(JSON.parse(e.data)));

    /* ---- live monitor streams ---- */
    es.addEventListener('frame', (e) => {
      const f = JSON.parse(e.data);
      setFrame({ jpeg: f.jpeg, format: f.format, url: f.url, viewport: f.viewport, ts: f.ts, source: f.source, device: f.device });
    });
    es.addEventListener('activity', (e) => setActivity(JSON.parse(e.data)));
    es.addEventListener('found', (e) => {
      const item = JSON.parse(e.data);
      setFound((prev) => [item, ...prev].slice(0, 40));
    });

    es.addEventListener('status', (e) => {
      const d = JSON.parse(e.data);
      setStatus(d.status);
      if (d.startedAt) setRunStartedAt(d.startedAt);
      if (d.target) setRunTarget(d.target);
      if (d.status === 'running') {
        setSummary(null);
      }
      if (d.summary) {
        setSummary(d.summary);
        setRunId((x) => x + 1);
      }
    });

    // initial snapshot on (re)connect
    es.addEventListener('state', (e) => {
      const d = JSON.parse(e.data);
      setStatus(d.status);
      setStats(d.stats || ZERO_STATS);
      setIssues(d.issues || []);
      if (d.target) setRunTarget(d.target);
      if (d.startedAt && d.status === 'running') setRunStartedAt(d.startedAt);
      /* live monitor replay */
      if (d.lastFrame) setFrame(d.lastFrame);
      if (d.activity) setActivity(d.activity);
      if (Array.isArray(d.found) && d.found.length) setFound(d.found);
      /* if the page (re)loaded after a run already finished, synthesize the
         summary trigger so the AI Summary card renders & fetches again */
      if ((d.status === 'done' || d.status === 'error') && d.finishedAt) {
        const s = d.stats || ZERO_STATS;
        setSummary((prev) => prev || {
          ...s,
          issues: (s.warn || 0) + (s.error || 0),
          durationSec: d.startedAt ? Math.max(1, Math.round((d.finishedAt - d.startedAt) / 1000)) : 0,
          aborted: false
        });
        setRunId((x) => x + 1);
      }
    });

    return () => es.close();
  }, []);

  /* ---------------- elapsed ticker ---------------- */
  useEffect(() => {
    if (status !== 'running' || !runStartedAt) return;
    const t = setInterval(() => setElapsed(fmtElapsed(Date.now() - runStartedAt)), 500);
    setElapsed(fmtElapsed(Date.now() - runStartedAt));
    return () => clearInterval(t);
  }, [status, runStartedAt]);

  /* ---------------- actions ---------------- */
  const pushHistory = (u) =>
    setHistory((prev) => {
      const next = [u, ...prev.filter((x) => x !== u)].slice(0, 6);
      localStorage.setItem('qa-history', JSON.stringify(next));
      return next;
    });

  const onStart = useCallback(async () => {
    const isNative = viewportMode === 'native';
    const normalized = normalizeUrlInput(url);
    if (!isNative && !normalized) {
      setError('Invalid URL. Example: localhost:3000 or https://app.com');
      return;
    }
    if (isNative && !nativeCfg.appPath && !nativeCfg.appId) {
      setError('Upload an .apk/.ipa file (or enter the app package id) in the App & Device panel first.');
      return;
    }
    const targetLabel = isNative ? `app://${nativeCfg.appId || nativeCfg.appFile}` : normalized;
    setError(null);
    setLogs([]);
    setIssues([]);
    setStats(ZERO_STATS);
    setSummary(null);
    setElapsed('0:00');
    setRunStartedAt(Date.now());
    setRunTarget(targetLabel);
    setStatus('running');
    /* reset live monitor feeds */
    setFrame(null);
    setActivity(null);
    setFound([]);
    try {
      const res = await fetch('/api/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: normalized || '',
          mode,
          viewportMode: isNative ? 'mobile' : viewportMode,
          headed,
          credentials:
            credentials.username && credentials.password
              ? { username: credentials.username, password: credentials.password }
              : null,
          /* ---- additive options ---- */
          targetType: isNative ? 'native' : 'web',
          chaosExtras,
          browserProxy: loadLS('qa-browser-proxy', '') || null,
          native: isNative
            ? {
                appPath: nativeCfg.appPath || null,
                appId: (nativeCfg.appId || '').trim() || null,
                platform: nativeCfg.platform || 'android',
                deviceUdid: nativeCfg.deviceUdid || null
              }
            : null
        })
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Failed to start the test');
        setStatus('idle');
        return;
      }
      if (!isNative) pushHistory(normalized);
    } catch {
      setError('Server not responding — check the terminal (npm start)');
      setStatus('idle');
    }
  }, [url, mode, viewportMode, credentials, headed, nativeCfg, chaosExtras]);

  const onStop = useCallback(async () => {
    setStatus('stopping');
    try {
      await fetch('/api/stop', { method: 'POST' });
    } catch {
      /* noop */
    }
  }, []);

  /* approximate frame transport latency (server ts → now) */
  const frameLatency = frame ? Math.max(0, Math.min(9999, Date.now() - frame.ts)) : null;

  return (
    <div className="relative min-h-screen">
      {/* ambient electric-blue / amber glows */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-sky-400/10 blur-[130px] dark:bg-sky-500/[0.13]" />
        <div className="absolute -right-48 top-1/4 h-[520px] w-[520px] rounded-full bg-amber-400/[0.06] blur-[140px] dark:bg-amber-500/[0.10]" />
        <div className="absolute bottom-0 left-1/3 h-[380px] w-[380px] rounded-full bg-indigo-400/[0.05] blur-[130px] dark:bg-indigo-500/[0.08]" />
      </div>

      {/* ============ Floating Unified Command Bar ============ */}
      <CommandBar
        url={url}
        setUrl={setUrl}
        mode={mode}
        setMode={setMode}
        viewportMode={viewportMode}
        setViewportMode={setViewportMode}
        credentials={credentials}
        setCredentials={setCredentials}
        history={history}
        removeFromHistory={removeFromHistory}
        headed={headed}
        setHeaded={setHeaded}
        running={running}
        status={status}
        elapsed={elapsed}
        onStart={onStart}
        onStop={onStop}
        theme={theme}
        onToggleTheme={toggleTheme}
        error={error}
        setError={setError}
        nativeCfg={nativeCfg}
        setNativeCfg={setNativeCfg}
        chaosExtras={chaosExtras}
        setChaosExtras={setChaosExtras}
      />

      {/* ============ Split-Screen Command Center ============ */}
      <main className="mx-auto max-w-[1600px] px-3 py-4 sm:px-5 sm:py-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 xl:gap-5">
          {/* Left column (5 cols): CCTV + terminal + discovery feed */}
          <div className="min-w-0 space-y-4 lg:col-span-5">
            <CctvCard
              frame={frame}
              activity={activity}
              running={running}
              status={status}
              target={runTarget}
              headed={headed}
              latency={frameLatency}
            />
            <TerminalCard logs={logs} running={running} onClear={() => setLogs([])} />
            <DiscoveryFeed found={found} running={running} activity={activity} />
          </div>

          {/* Right column (7 cols): KPIs + AI summary + bug inspector */}
          <div className="min-w-0 space-y-4 lg:col-span-7">
            <KpiCards stats={stats} pulse={running} />
            <AiSummaryCard
              target={runTarget}
              mode={mode}
              stats={stats}
              issues={issues}
              summary={summary}
              running={running}
              runId={runId}
            />
            <BugInspector issues={issues} onOpenScreenshot={setLightbox} />
          </div>
        </div>

        <footer className="mt-7 hidden text-center text-[11px] text-slate-400 md:block dark:text-zinc-600">
          AsaveGuard (QA Tester) — smoke &amp; chaos testing for your personal web apps. Targets: localhost, LAN,
          staging, or live HTTPS.
        </footer>
      </main>

      {/* ================= Screenshot modal ================= */}
      {lightbox && <Lightbox issue={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}
