import React, { useEffect, useRef, useState } from 'react';
import logoAsav from '../assets/logo-asav.png';
import { navigate, loadTheme, applyTheme } from '../lib/router.js';
import { useI18n, LangToggle } from '../lib/i18n.jsx';
import MatrixRain from '../components/MatrixRain.jsx';
import { LockIcon, EyeIcon, EyeOffIcon, KeyIcon, SunIcon, MoonIcon, ShieldIcon } from '../components/icons.jsx';

/* brand SVGs for the OAuth buttons */
function GoogleIcon({ className = 'h-4 w-4' }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l-.1.1 3.5 2.7.2.1c2.3-2.1 3.8-5.2 3.8-8.8z" />
      <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.8-2.9c-1 .7-2.4 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5l-.1.1-3.6 2.8-.1.1C3.5 21.3 7.4 24 12 24z" />
      <path fill="#FBBC05" d="M5.3 14.4c-.3-.7-.4-1.5-.4-2.4s.2-1.7.4-2.4V9.5L1.5 6.7l-.1.1C.5 8.3 0 10.1 0 12s.5 3.7 1.4 5.2l3.9-2.8z" />
      <path fill="#EA4335" d="M12 4.7c2.2 0 3.7.9 4.6 1.7l3.3-3.2C17.9 1.2 15.2 0 12 0 7.4 0 3.5 2.7 1.4 6.7l3.9 2.9c.9-2.9 3.6-4.9 6.7-4.9z" />
    </svg>
  );
}
function GithubIcon({ className = 'h-4 w-4' }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1.17-.02-2.12-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.34.96.1-.75.4-1.25.72-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.24 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.42-2.7 5.39-5.27 5.68.41.36.78 1.06.78 2.14 0 1.55-.01 2.79-.01 3.17 0 .31.21.67.8.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
    </svg>
  );
}

export default function Login() {
  const { t } = useI18n();
  const [theme, setTheme] = useState(() => loadTheme());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [shake, setShake] = useState(0);
  const [providers, setProviders] = useState({ google: false, github: false });
  const [oauthHint, setOauthHint] = useState(null);
  const userRef = useRef(null);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    userRef.current?.focus();
    /* already signed in? go straight to the dashboard */
    fetch('/api/auth/check')
      .then((r) => {
        if (r.ok) navigate('/app');
      })
      .catch(() => {});
    /* which OAuth providers are configured? */
    fetch('/api/trial')
      .then((r) => r.json())
      .then((j) => j.providers && setProviders(j.providers))
      .catch(() => {});
    /* back from a failed OAuth round-trip */
    if (window.location.search.includes('oauth_error=1')) {
      setError(t('login.oauthError'));
      window.history.replaceState({}, '', '/login');
    }
  }, []);

  const oauthClick = (e, on) => {
    if (!providers[on]) {
      e.preventDefault();
      setOauthHint(t('login.oauthNotConfigured'));
    }
  };

  const onSubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (!username.trim() || !password) {
      setError(t('login.errFill'));
      setShake((s) => s + 1);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('login.errFailed'));
        setShake((s) => s + 1);
        setBusy(false);
        return;
      }
      /* the server already set the HttpOnly session cookie; keep the token
         too so API clients / tools can use Authorization: Bearer */
      try {
        localStorage.setItem('qa-auth-token', JSON.stringify(data.token));
        localStorage.setItem('qa-auth-user', JSON.stringify(data.username));
      } catch {
        /* private mode — cookie still works */
      }
      navigate('/app');
    } catch {
      setError(t('login.errServer'));
      setShake((s) => s + 1);
      setBusy(false);
    }
  };

  const oauthBtn =
    'flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white text-[13px] font-bold text-slate-700 transition-all hover:bg-slate-100 active:scale-[0.98] dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-200 dark:hover:bg-white/[0.10]';

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-x-hidden px-4 py-8">
      {/* ambient glows + falling-code background (monochrome matrix rain) */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <MatrixRain />
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-sky-400/10 blur-[130px] dark:bg-sky-500/[0.13]" />
        <div className="absolute -right-48 bottom-0 h-[520px] w-[520px] rounded-full bg-amber-400/[0.07] blur-[140px] dark:bg-amber-500/[0.10]" />
      </div>

      {/* theme + language toggles — top right */}
      <div className="absolute right-4 top-4 flex items-center gap-2">
        <LangToggle />
        <button
          type="button"
          onClick={() => {
            document.documentElement.classList.add('theme-switching');
            setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
            window.setTimeout(() => document.documentElement.classList.remove('theme-switching'), 340);
          }}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.10]"
        >
          {theme === 'dark' ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
        </button>
      </div>

      <div className="w-full max-w-[400px]">
        {/* brand */}
        <div className="mb-6 flex flex-col items-center text-center">
          <img
            src={logoAsav}
            alt="Logo AsaveGuard"
            className="h-16 w-16 rounded-[10%] object-cover shadow-glow-sm ring-1 ring-slate-200 dark:ring-white/10"
          />
          <h1 className="mt-4 text-[22px] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
            {t('login.welcome')}
          </h1>
          <p className="mt-1.5 text-[13px] text-slate-500 dark:text-zinc-400">{t('login.subtitle')}</p>
        </div>

        {/* card */}
        <div key={shake} className={`card p-6 ${shake ? 'animate-slide-in' : ''}`}>
          <form onSubmit={onSubmit} className="space-y-4" noValidate>
            {/* username */}
            <div>
              <label htmlFor="login-user" className="mb-1.5 block text-[12px] font-bold text-slate-600 dark:text-zinc-300">
                {t('login.username')}
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500">
                  <KeyIcon className="h-4 w-4" />
                </span>
                <input
                  id="login-user"
                  ref={userRef}
                  type="text"
                  autoComplete="username"
                  placeholder="admin"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="input pl-10"
                  disabled={busy}
                />
              </div>
            </div>
            {/* password */}
            <div>
              <label htmlFor="login-pass" className="mb-1.5 block text-[12px] font-bold text-slate-600 dark:text-zinc-300">
                {t('login.password')}
              </label>
              <div className="relative">
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-zinc-500">
                  <LockIcon className="h-4 w-4" />
                </span>
                <input
                  id="login-pass"
                  type={showPw ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="input pl-10 pr-11"
                  disabled={busy}
                />
                <button
                  type="button"
                  onClick={() => setShowPw((v) => !v)}
                  aria-label={showPw ? t('login.hidePw') : t('login.showPw')}
                  className="absolute right-2.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-600 dark:text-zinc-500 dark:hover:bg-white/[0.08] dark:hover:text-zinc-300"
                >
                  {showPw ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {/* error banner */}
            {error && (
              <p className="animate-fade-up flex items-start gap-2 rounded-xl bg-rose-500/10 px-3.5 py-2.5 text-[12px] font-semibold leading-snug text-rose-600 ring-1 ring-rose-500/20 dark:text-rose-400">
                <span aria-hidden="true">⚠</span>
                <span>{error}</span>
              </p>
            )}

            {/* submit */}
            <button
              type="submit"
              disabled={busy}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-sky-600 text-[14px] font-bold text-white shadow-glow-blue transition-all hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  {t('login.signingIn')}
                </>
              ) : (
                <>
                  <ShieldIcon className="h-4 w-4" />
                  {t('login.signIn')}
                </>
              )}
            </button>
          </form>

          {/* OAuth — Google & GitHub */}
          <div className="mt-5">
            <div className="flex items-center gap-3">
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
              <span className="text-[10.5px] font-semibold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                {t('login.orContinue')}
              </span>
              <span className="h-px flex-1 bg-slate-200 dark:bg-white/10" />
            </div>
            <div className="mt-3 space-y-2">
              <a href="/api/auth/google" onClick={(e) => oauthClick(e, 'google')} className={oauthBtn}>
                <GoogleIcon />
                {t('login.google')}
              </a>
              <a href="/api/auth/github" onClick={(e) => oauthClick(e, 'github')} className={oauthBtn}>
                <GithubIcon />
                {t('login.github')}
              </a>
            </div>
            {oauthHint && (
              <p className="animate-fade-up mt-2.5 rounded-xl bg-amber-500/10 px-3 py-2 text-[11px] font-semibold leading-snug text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-400">
                {oauthHint}
              </p>
            )}
          </div>

          {/* free trial — sign in first so the 6 runs bind to the account */}
          <button
            type="button"
            onClick={() => document.getElementById('login-user')?.focus()}
            className="mt-4 flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-[12.5px] font-bold text-emerald-600 transition-all hover:bg-emerald-500/20 active:scale-[0.98] dark:text-emerald-400"
          >
            ✦ {t('login.trial')}
          </button>

          {/* default credential hint — personal local tool */}
          <div className="mt-4 rounded-xl bg-slate-100/80 px-3.5 py-3 text-[11.5px] leading-relaxed text-slate-500 ring-1 ring-slate-200/80 dark:bg-white/[0.04] dark:text-zinc-400 dark:ring-white/[0.06]">
            <p className="font-bold text-slate-600 dark:text-zinc-300">{t('login.defaultCreds')}</p>
            <p className="mt-1 font-mono text-[11.5px]">admin&nbsp;/&nbsp;asaveguard</p>
            <p className="mt-1.5">{t('login.defaultCredsHint')}</p>
          </div>
        </div>

        {/* back link */}
        <p className="mt-5 text-center text-[12.5px] font-semibold text-slate-500 dark:text-zinc-400">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="transition-colors hover:text-sky-500 dark:hover:text-sky-400"
          >
            {t('login.backHome')}
          </button>
        </p>
      </div>
    </div>
  );
}
