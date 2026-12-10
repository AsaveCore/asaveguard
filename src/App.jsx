import React, { useCallback, useEffect, useRef, useState } from 'react';
import CommandBar from './components/CommandBar.jsx';
import CctvCard from './components/CctvCard.jsx';
import TerminalCard from './components/TerminalCard.jsx';
import DiscoveryFeed from './components/DiscoveryFeed.jsx';
import KpiCards from './components/KpiCards.jsx';
import AiSummaryCard from './components/AiSummaryCard.jsx';
import BugInspector from './components/BugInspector.jsx';
import Lightbox from './components/Lightbox.jsx';
import AssistantChat from './components/AssistantChat.jsx';
import PaywallModal from './components/PaywallModal.jsx';
import UpgradeModal from './components/UpgradeModal.jsx';
import SecurityShieldModal from './components/SecurityShieldModal.jsx';
import { fmtElapsed, normalizeUrlInput, isProtectedTarget } from './lib/util.js';
import { findForbiddenTarget } from './lib/blocked-targets.js';
import { useI18n } from './lib/i18n.jsx';
import { navigate } from './lib/router.js';
import { claimFreeQuota } from './lib/device.js';
import { XIcon } from './components/icons.jsx';
import logoAsav from './assets/logo-asav.png';
import RiwayatPanel from './components/RiwayatPanel.jsx';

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
  const { t } = useI18n();

  /* ---------------- auth gate ---------------- */
  // The dashboard renders for a signed-in session only: the free trial
  // (6 runs) is bound to the account and enforced server-side on /api/start,
  // so an anonymous visitor is sent to /login before anything renders.
  const [auth, setAuth] = useState('checking'); // checking | ok
  const [me, setMe] = useState(null); // { username, plan } | null when anonymous
  /* licensing info from GET /api/trial (works for anonymous + signed-in) */
  const [license, setLicense] = useState(null);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  /* device fingerprinting: warning when the free quota was denied because
     this device already claimed it with a different account */
  const [deviceDenied, setDeviceDenied] = useState(false);
  /* Security Compliance Shield: forbidden-target alert (blacklist hit) */
  const [shield, setShield] = useState(null); // { target, type, match } | null

  const refreshLicense = useCallback(async () => {
    try {
      const r = await fetch('/api/trial');
      const j = await r.json();
      setLicense(j);
      setMe(j.authenticated ? { username: j.username, plan: j.plan } : null);
    } catch {
      /* offline — keep whatever we had */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    fetch('/api/auth/check')
      .then((r) => r.json().catch(() => ({})))
      .then((j) => {
        if (!alive) return;
        /* the free trial is bound to an account — no session → login first */
        if (!j || !j.authenticated) {
          navigate('/login');
          return;
        }
        setMe({ username: j.username, plan: j.plan });
        setAuth('ok');
        /* ---- device fingerprinting (automatic after sign-in) ----
           Sends user_id / email / device_id to /api/claim-free-quota.
           The Worker resolves the account server-side and binds the
           device. 'denied' → this device already claimed the free quota
           with another account → show the warning notification. */
        claimFreeQuota({ email: j.email || null }).then((r) => {
          if (!alive) return;
          if (r && r.status === 'denied') setDeviceDenied(true);
          else refreshLicense(); // quota granted → update the trial badge
        });
      })
      .catch(() => alive && setAuth('ok'));
    refreshLicense();
    return () => {
      alive = false;
    };
  }, [refreshLicense]);

  const doLogout = useCallback(async () => {
    try {
      await fetch('/api/logout', { method: 'POST' });
    } catch {
      /* cookie is cleared client-side below regardless */
    }
    try {
      localStorage.removeItem('qa-auth-token');
      localStorage.removeItem('qa-auth-user');
    } catch {
      /* private mode */
    }
    navigate('/login');
  }, []);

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
  const [viewportMode, setViewportMode] = useState(() => {
    const saved = loadLS('qa-viewport', 'both');
    /* 'native' was removed in the Workers edition — restore gracefully */
    return saved === 'native' ? 'both' : saved;
  });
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
  /* ---- security scan options (Security mode) ---- */
  const [secOpts, setSecOpts] = useState(() => {
    const saved = loadLS('qa-sec-opts', {}) || {};
    /* Active probes ALWAYS start OFF (passive-first compliance rule) —
       a leftover "on" from an earlier session is intentionally not restored. */
    return {
      enabled: saved.enabled !== false,
      activeProbes: false,
      probeConsent: false,
      fileProbe: saved.fileProbe !== false,
      urlProbe: saved.urlProbe !== false
    };
  });
  /* Active probes ON but ownership consent missing → Start Test disabled */
  const probesNeedConsent = Boolean(secOpts.activeProbes && !secOpts.probeConsent);

  useEffect(() => localStorage.setItem('qa-url', JSON.stringify(url)), [url]);
  useEffect(() => localStorage.setItem('qa-mode', JSON.stringify(mode)), [mode]);
  useEffect(() => localStorage.setItem('qa-viewport', JSON.stringify(viewportMode)), [viewportMode]);
  useEffect(() => localStorage.setItem('qa-credentials', JSON.stringify(credentials)), [credentials]);
  useEffect(() => localStorage.setItem('qa-headed', JSON.stringify(headed)), [headed]);
  useEffect(() => localStorage.setItem('qa-native', JSON.stringify(nativeCfg)), [nativeCfg]);
  useEffect(() => localStorage.setItem('qa-chaos-extras', JSON.stringify(chaosExtras)), [chaosExtras]);
  useEffect(() => localStorage.setItem('qa-sec-opts', JSON.stringify(secOpts)), [secOpts]);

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
      setError(t('bar.errInvalidUrl'));
      return;
    }
    if (isNative && !nativeCfg.appPath && !nativeCfg.appId) {
      setError(t('bar.errNativeMissing'));
      return;
    }
    /* protected-target pre-check: this app itself is off-limits unless the
       account is a dev account (the Worker enforces the same rule again) */
    if (!isNative && normalized && !(license && license.dev) && isProtectedTarget(normalized)) {
      setError(t('bar.errProtectedTarget'));
      return;
    }
    /* ---- Security Compliance Shield: instant frontend pre-check ----
       The Worker enforces the same list again (authoritative 403); the
       request is never sent and no quota is consumed either way. */
    if (!isNative && normalized) {
      const banned = findForbiddenTarget(normalized, {
        allowLocal: !(license && license.engine === 'workers-phase1')
      });
      if (banned) {
        setShield({ target: normalized, type: banned.type, match: banned.match });
        setError(null);
        return;
      }
    }
    /* ---- active probes need the ownership consent (also enforced server-side) ---- */
    if (secOpts.activeProbes && !secOpts.probeConsent) {
      setError(t('bar.errProbeConsent'));
      return;
    }
    const targetLabel = isNative ? `app://${nativeCfg.appId || nativeCfg.appFile}` : normalized;
    /* ---------------- TOTAL RESET of the previous run ----------------
       every panel starts from zero: AI summary (verdict/issues/fixes),
       Bug Inspector, KPI counts, Element Discovery, CCTV and the log
       stream are wiped so nothing from the old scan leaks through. */
    setError(null);
    setLightbox(null); // close a screenshot modal left open by the old run
    setIssues([]);
    setStats(ZERO_STATS);
    setSummary(null);
    setElapsed('0:00');
    setRunStartedAt(Date.now());
    setRunTarget(targetLabel);
    setStatus('running');
    /* Live Execution Stream: empty, then ONLY the initial log of the new scan */
    setLogs([
      {
        id: `boot-${Date.now()}`,
        ts: Date.now(),
        level: 'info',
        msg: `${t('term.scanStart', { mode })} ${targetLabel}`
      }
    ]);
    /* reset live monitor feeds (CCTV frame + activity banner + discovery) */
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
          securityScan: { ...secOpts, enabled: mode === 'security' || secOpts.enabled },
          /* ---- compliance flags (audit + 403 consent rule on the Worker) ---- */
          active_probes_enabled: Boolean(secOpts.activeProbes),
          ownership_consent_accepted: Boolean(secOpts.probeConsent),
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
        if (res.status === 401) {
          doLogout();
          return;
        }
        if (res.status === 402) {
          /* free trial exhausted → paywall */
          const data = await res.json().catch(() => ({}));
          setPaywallOpen(true);
          setLicense((prev) => ({ ...(prev || {}), runsUsed: data.used, remaining: 0 }));
          setStatus('idle');
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (data.code === 'FORBIDDEN_TARGET') {
          /* Security Compliance Shield — the Worker refused the target */
          setShield({
            target: normalized || data.match || '',
            type: data.reason || 'forbidden',
            match: data.match || ''
          });
          setStatus('idle');
          return;
        }
        if (data.code === 'OWNERSHIP_CONSENT_REQUIRED') {
          setError(t('bar.errProbeConsent'));
          setStatus('idle');
          return;
        }
        setError(
          data.warning === 'PROTECTED_TARGET'
            ? t('bar.errProtectedTarget')
            : data.error || 'Failed to start the test'
        );
        setStatus('idle');
        return;
      }
      /* a run consumes one trial credit → refresh the badge */
      refreshLicense();
      if (!isNative) pushHistory(normalized);
    } catch {
      setError(t('login.errServer'));
      setStatus('idle');
    }
  }, [url, mode, viewportMode, credentials, headed, nativeCfg, chaosExtras, secOpts, license, t, refreshLicense, doLogout]);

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

  /* block rendering until the session check settles */
  if (auth !== 'ok') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <img
          src={logoAsav}
          alt="Logo AsaveGuard"
          className="h-14 w-14 rounded-[10%] object-cover ring-1 ring-slate-200 dark:ring-white/10"
        />
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-white/15 dark:border-t-sky-500" />
        <p className="text-[12px] font-semibold text-slate-400 dark:text-zinc-500">{t('app.checking')}</p>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen">
      {/* ambient electric-blue / amber glows */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-sky-400/10 blur-[130px] dark:bg-sky-500/[0.13]" />
        <div className="absolute -right-48 top-1/4 h-[520px] w-[520px] rounded-full bg-amber-400/[0.06] blur-[140px] dark:bg-amber-500/[0.10]" />
        <div className="absolute bottom-0 left-1/3 h-[380px] w-[380px] rounded-full bg-indigo-400/[0.05] blur-[130px] dark:bg-indigo-500/[0.08]" />
      </div>

      {/* ============ Device-quota warning (denied) ============ */}
      {deviceDenied && (
        <div
          role="alert"
          className="animate-fade-up fixed left-1/2 top-3 z-[60] flex w-[min(92vw,620px)] -translate-x-1/2 items-start gap-3 rounded-2xl bg-white px-4 py-3 shadow-glow-sm ring-1 ring-amber-500/40 dark:bg-zinc-900 dark:ring-amber-500/30"
        >
          <span aria-hidden="true" className="mt-0.5 text-[16px] leading-none">
            ⚠
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-bold text-amber-600 dark:text-amber-400">{t('device.deniedTitle')}</p>
            <p className="mt-0.5 text-[12px] font-medium leading-snug text-slate-600 dark:text-zinc-400">
              {t('device.deniedMsg')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDeviceDenied(false)}
            aria-label={t('common.close')}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-zinc-200"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
      )}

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
        onLogout={doLogout}
        error={error}
        setError={setError}
        nativeCfg={nativeCfg}
        setNativeCfg={setNativeCfg}
        chaosExtras={chaosExtras}
        setChaosExtras={setChaosExtras}
        secOpts={secOpts}
        setSecOpts={setSecOpts}
        probesNeedConsent={probesNeedConsent}
        /* ---- licensing / trial UI ---- */
        me={me}
        license={license}
        onOpenUpgrade={() => setUpgradeOpen(true)}
        onSignOut={doLogout}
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
          {t('app.footer')}
          <span className="mt-1 block text-[10px] leading-snug">{t('app.footerPolicy')}</span>
        </footer>
      </main>

      {/* ================= Screenshot modal ================= */}
      {lightbox && <Lightbox issue={lightbox} onClose={() => setLightbox(null)} />}

      {/* ================= Paywall (trial exhausted) & Upgrade ================= */}
      <PaywallModal
        open={paywallOpen}
        used={license ? license.runsUsed : undefined}
        limit={license ? license.trialLimit : 10}
        onClose={() => setPaywallOpen(false)}
        onUpgrade={() => {
          setPaywallOpen(false);
          setUpgradeOpen(true);
        }}
      />
      <UpgradeModal open={upgradeOpen} onClose={() => setUpgradeOpen(false)} />
      <SecurityShieldModal shield={shield} onClose={() => setShield(null)} />

      {/* ================= Floating AI Assistant (app info & usage guide) ================= */}
      <AssistantChat />
    </div>
  );
}
