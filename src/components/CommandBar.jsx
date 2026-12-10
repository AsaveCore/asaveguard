import React, { useEffect, useRef, useState } from 'react';
import {
  KeyIcon,
  SunIcon,
  MoonIcon,
  PlayIcon,
  StopIcon,
  ShieldIcon,
  ZapIcon,
  MonitorIcon,
  PhoneIcon,
  TrashIcon,
  XIcon,
  EyeIcon,
  EyeOffIcon,
  NativeAppIcon,
  UploadIcon,
  DeviceIcon,
  FlaskIcon,
  WifiIcon,
  GearIcon,
  GlobeIcon,
  DownloadIcon,
  RadarIcon,
  DatabaseIcon,
  LogoutIcon,
  SparklesIcon
} from './icons.jsx';
import { normalizeUrlInput, loadLS } from '../lib/util.js';
import { useI18n, LangToggle } from '../lib/i18n.jsx';
import logoAsav from '../assets/logo-asav.png';
import RiwayatPanel from './RiwayatPanel.jsx';

/* ------------------------------------------------------------------ */
/*  Floating Top Bar + Test Configuration Panel                        */
/*  1. Top bar  — brand (left) + trial/lang/theme/settings/avatar      */
/*  2. Config  — row 1: URL + Auto-Login + Start Test                  */
/*               row 2: Smoke/Chaos + viewport + scenario popovers     */
/* ------------------------------------------------------------------ */

/* Workers edition: desktop + mobile web viewports only — native (.apk/.ipa)
   testing lives in the Node.js edition, so no Native App button here. */
const VIEWPORTS = [
  { id: 'both', key: 'vp.both' },
  { id: 'desktop', key: 'vp.desktop', Icon: MonitorIcon },
  { id: 'mobile', key: 'vp.mobile', Icon: PhoneIcon }
];

/* ---------- licensing badge (trial / VIP / PRO) ---------- */

function TrialBadge({ me, license, onOpenUpgrade }) {
  const { t } = useI18n();
  if (!license) return null;
  const plan = license.plan || 'trial';
  const unlimited = Boolean(license.unlimited);

  if (plan === 'vip' || plan === 'paid') {
    return (
      <span
        className="hidden shrink-0 cursor-default items-center gap-1.5 rounded-full border border-amber-500/40 bg-gradient-to-r from-amber-500/15 to-sky-500/10 px-3 py-1.5 text-[11px] font-extrabold text-amber-600 ring-1 ring-amber-500/30 dark:text-amber-300 sm:flex"
        title={plan === 'vip' ? t('trial.plan.vip') : t('trial.plan.paid')}
      >
        ✦ {plan === 'vip' ? t('trial.plan.vip') : t('trial.plan.paid')}
      </span>
    );
  }

  const remaining = license.remaining;
  const exhausted = remaining != null && remaining <= 0;
  const label = exhausted
    ? t('trial.exhausted')
    : `${t(me ? 'trial.badge.user' : 'trial.badge.anon')} · ${license.runsUsed}/${license.trialLimit}`;
  return (
    <button
      type="button"
      onClick={onOpenUpgrade}
      className={`hidden shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-extrabold transition-all sm:flex ${
        exhausted
          ? 'border-amber-500/50 bg-gradient-to-r from-amber-500/20 to-orange-500/15 text-amber-600 hover:brightness-105 dark:text-amber-300'
          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400'
      }`}
      title={exhausted ? t('paywall.upgrade') : remaining != null ? t('trial.left', { n: remaining }) : ''}
    >
      {exhausted ? '⚠' : '✦'} {label}
      {!exhausted && remaining != null && (
        <span className="font-mono text-[10px] opacity-80">· {t('trial.left', { n: remaining })}</span>
      )}
    </button>
  );
}

/* ---------- brand ---------- */

function Brand() {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      {/* logo AsaveGuard — square, 10% radius (not circular) */}
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[10%] bg-black shadow-glow-blue ring-1 ring-slate-200 dark:ring-white/15"
        title="AsaveGuard"
      >
        <img
          src={logoAsav}
          alt="Logo AsaveGuard"
          className="h-full w-full object-contain"
          draggable="false"
        />
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h1 className="truncate text-[15px] font-extrabold tracking-tight text-zinc-900 dark:text-white">
            AsaveGuard
          </h1>
          <span className="hidden shrink-0 items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-[3px] font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-sky-600 dark:text-sky-300 xl:inline-flex">
            AI Vision Engine
          </span>
        </div>
        <p className="hidden truncate text-[10px] font-medium text-slate-500 dark:text-zinc-500 sm:block">
          {t('app.tagline')}
        </p>
      </div>
    </div>
  );
}

/* ---------- URL pill + history dropdown ---------- */

function UrlField({ url, setUrl, history, removeFromHistory, className, running, onStart, setError }) {
  const [histOpen, setHistOpen] = useState(false);
  const closeTimer = useRef(null);
  const { t } = useI18n();

  const openHist = () => {
    window.clearTimeout(closeTimer.current);
    setHistOpen(true);
  };
  const scheduleClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setHistOpen(false), 140);
  };
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  return (
    <div className={`relative min-w-0 ${className || ''}`}>
      <div className="flex items-center rounded-full border border-slate-300 bg-slate-100/80 transition-colors focus-within:border-sky-500 focus-within:ring-2 focus-within:ring-sky-500/20 dark:border-white/10 dark:bg-white/[0.05]">
        <span className="select-none pl-3 pr-1.5 font-mono text-[10px] font-bold tracking-wider text-slate-400 dark:text-zinc-500">
          URL
        </span>
        <input
          id="target-url-input"
          className="min-w-0 flex-1 bg-transparent py-2 pr-3.5 font-mono text-[12.5px] text-slate-900 outline-none placeholder:text-slate-400 dark:text-zinc-100 dark:placeholder:text-zinc-600"
          placeholder={t('bar.urlPlaceholder')}
          value={url}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => {
            setUrl(e.target.value);
            setError(null);
          }}
          onFocus={openHist}
          onBlur={scheduleClose}
          onKeyDown={(e) => e.key === 'Enter' && !running && onStart()}
          aria-label={t('bar.aria.url')}
        />
      </div>

      {histOpen && history.length > 0 && (
        <div className="absolute inset-x-0 top-full z-50 mt-2 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <p className="px-3.5 pb-1 pt-2.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-slate-400 dark:text-zinc-500">
            {t('bar.recent')}
          </p>
          {history.map((h) => (
            <div key={h} className="group flex items-center gap-2 px-3.5 py-2 hover:bg-sky-500/5">
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-left font-mono text-[12px] text-slate-700 dark:text-zinc-300"
                title={h}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setUrl(h);
                  setError(null);
                  setHistOpen(false);
                }}
              >
                {h.replace(/^https?:\/\//, '')}
              </button>
              <button
                type="button"
                className="rounded p-1 text-slate-400 opacity-60 transition-opacity hover:opacity-100 dark:text-zinc-500"
                aria-label={`Remove ${h} from history`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  removeFromHistory(h);
                }}
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- segmented toggles ---------- */

function SegGroup({ label, children }) {
  return (
    <div
      className="flex max-w-full items-center overflow-x-auto rounded-full border border-slate-200 bg-slate-100/80 p-0.5 scrollbar-thin dark:border-white/10 dark:bg-white/[0.04]"
      role="radiogroup"
      aria-label={label}
    >
      {children}
    </div>
  );
}

function SegBtn({ active, activeCls, onClick, Icon, children, ariaChecked }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={ariaChecked}
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[12px] font-semibold transition-all duration-150 ${
        active ? activeCls : 'text-slate-500 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200'
      }`}
    >
      {Icon && <Icon className="h-3.5 w-3.5" />}
      {children}
    </button>
  );
}

function ModeSeg({ mode, setMode }) {
  const { t } = useI18n();
  return (
    <SegGroup label={t('bar.modeAria')}>
      <SegBtn
        active={mode === 'smoke'}
        ariaChecked={mode === 'smoke'}
        onClick={() => setMode('smoke')}
        Icon={ShieldIcon}
        activeCls="bg-sky-500/15 text-sky-600 shadow-sm dark:text-sky-300"
      >
        Smoke
      </SegBtn>
      <SegBtn
        active={mode === 'chaos'}
        ariaChecked={mode === 'chaos'}
        onClick={() => setMode('chaos')}
        Icon={ZapIcon}
        activeCls="bg-amber-500/15 text-amber-600 shadow-sm dark:text-amber-300"
      >
        Chaos
      </SegBtn>
      <SegBtn
        active={mode === 'security'}
        ariaChecked={mode === 'security'}
        onClick={() => setMode('security')}
        Icon={RadarIcon}
        activeCls="bg-rose-500/15 text-rose-600 shadow-sm dark:text-rose-300"
      >
        Security
      </SegBtn>
    </SegGroup>
  );
}

function ViewportSeg({ viewportMode, setViewportMode }) {
  const { t } = useI18n();
  return (
    <SegGroup label={t('bar.vpAria')}>
      {VIEWPORTS.map(({ id, key, Icon }) => (
        <SegBtn
          key={id}
          active={viewportMode === id}
          ariaChecked={viewportMode === id}
          onClick={() => setViewportMode(id)}
          Icon={Icon}
          activeCls="bg-sky-500/15 text-sky-600 shadow-sm dark:text-sky-300"
        >
          {t(key)}
        </SegBtn>
      ))}
    </SegGroup>
  );
}

/* ---------- auto-login popover ---------- */

function usePopoverClose(ref, open, setOpen) {
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!ref.current) return;
      /* This component can be rendered twice (desktop row + mobile stack) with
         a shared `open` state. The hidden (display:none) duplicate must NEVER
         close the popover — otherwise every click inside the visible form
         (e.g. typing the email/password) is seen as an "outside click" and
         the form instantly hides. Hidden elements have offsetParent === null. */
      if (ref.current.offsetParent === null) return;
      if (!ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (ref.current && ref.current.offsetParent === null) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, setOpen]);
}

function MiniSwitch({ checked, onChange, disabled, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 ${
        checked ? 'bg-sky-500 shadow-glow-blue' : 'bg-slate-300 dark:bg-charcoal-600'
      } ${disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'}`}
    >
      <span
        className={`inline-block h-[18px] w-[18px] transform rounded-full bg-white shadow transition-transform duration-200 ${
          checked ? 'translate-x-[24px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

function LoginPopover({ credentials, setCredentials, headed, setHeaded, running, open, setOpen }) {
  const ref = useRef(null);
  const [showPass, setShowPass] = useState(false);
  const hasCreds = Boolean(credentials.username && credentials.password);
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (!ref.current) return;
      /* This component is rendered twice (desktop row + mobile stack) with a
         shared `open` state. The hidden (display:none) duplicate must NEVER
         close the popover — otherwise every click inside the visible form
         (e.g. typing the email/password) is seen as an "outside click" and
         the form instantly hides. Hidden elements have offsetParent === null. */
      if (ref.current.offsetParent === null) return;
      if (!ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (ref.current && ref.current.offsetParent === null) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, setOpen]);

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.autoLoginTitle')}
        className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all ${
          open
            ? 'border-amber-500/60 bg-amber-500/10 text-amber-600 dark:text-amber-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-600 hover:border-amber-400/50 hover:text-amber-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-amber-300'
        }`}
      >
        <KeyIcon className={`h-4 w-4 ${open || hasCreds ? 'text-amber-500' : ''}`} />
        <span className="hidden xl:inline">{t('bar.autoLogin')}</span>
        {hasCreds && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[330px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
            <p className="flex items-center gap-2 text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
              <KeyIcon className="h-4 w-4 text-amber-500" />
              {t('bar.autoLoginHeading')}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
              aria-label={t('common.close')}
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                {t('bar.userEmail')}
              </label>
              <input
                className="input"
                placeholder="admin@web.com"
                autoComplete="off"
                value={credentials.username}
                onChange={(e) => setCredentials({ ...credentials, username: e.target.value })}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                {t('login.password')}
              </label>
              <div className="relative">
                <input
                  className="input pr-10"
                  type={showPass ? 'text' : 'password'}
                  placeholder="••••••••"
                  autoComplete="new-password"
                  value={credentials.password}
                  onChange={(e) => setCredentials({ ...credentials, password: e.target.value })}
                />
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition-colors hover:text-sky-500 dark:text-zinc-500 dark:hover:text-sky-400"
                  onClick={() => setShowPass((s) => !s)}
                  aria-label={showPass ? t('login.hidePw') : t('login.showPw')}
                  tabIndex={-1}
                >
                  {showPass ? <EyeOffIcon className="h-4 w-4" /> : <EyeIcon className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                  {t('bar.headedTitle')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.headedDesc')}
                </p>
              </div>
              <MiniSwitch
                checked={headed}
                onChange={setHeaded}
                disabled={running}
                label={t('bar.headedAria')}
              />
            </div>

            <p className="text-[11px] leading-snug text-slate-500 dark:text-zinc-500">
              {t('bar.autoLoginNote')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- native app panel (Module 1: .apk / .ipa) ---------- */

function NativeAppPanel({ nativeCfg, setNativeCfg, running, open, setOpen }) {
  const ref = useRef(null);
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [devices, setDevices] = useState(null); // { appium, devices: [] }
  const { t } = useI18n();
  usePopoverClose(ref, open, setOpen);

  const isConfigured = Boolean(nativeCfg.appPath || nativeCfg.appId);

  const loadDevices = async () => {
    setErr(null);
    try {
      const r = await fetch('/api/mobile/devices');
      const j = await r.json();
      setDevices({ appium: j.appium || { reachable: false }, devices: j.devices || [] });
    } catch {
      setErr('Could not reach the server to list devices.');
    }
  };

  useEffect(() => {
    if (open && !devices && !running) loadDevices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const onPickFile = async (file) => {
    if (!file || running) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/mobile/app?filename=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Upload failed (HTTP ${res.status})`);
      setNativeCfg((c) => ({ ...c, appPath: j.app.file, appFile: j.app.file, platform: j.app.platform }));
    } catch (e) {
      setErr(e && e.message ? e.message : 'Upload failed');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const removeApp = async () => {
    setBusy(true);
    try {
      await fetch('/api/mobile/app', { method: 'DELETE' });
      setNativeCfg((c) => ({ ...c, appPath: null, appFile: null }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.native')}
        className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all ${
          open
            ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
            : isConfigured
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-600 hover:border-emerald-400/50 hover:text-emerald-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-emerald-300'
        }`
      }
      >
        <UploadIcon className="h-4 w-4" />
        <span className="hidden xl:inline">{t('bar.native')}</span>
        {isConfigured && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[340px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
            <p className="flex items-center gap-2 text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
              <NativeAppIcon className="h-4 w-4 text-emerald-500" />
              {t('bar.nativeTitle')}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
              aria-label={t('common.close')}
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            {/* app binary */}
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                {t('bar.appFile')}
              </label>
              <input
                ref={fileRef}
                type="file"
                accept=".apk,.ipa"
                className="hidden"
                onChange={(e) => onPickFile(e.target.files && e.target.files[0])}
              />
              {nativeCfg.appFile ? (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2">
                  <NativeAppIcon className="h-4 w-4 shrink-0 text-emerald-500" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-zinc-700 dark:text-zinc-200" title={nativeCfg.appFile}>
                    {nativeCfg.appFile}
                  </span>
                  <span className="shrink-0 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-[9px] font-bold uppercase text-emerald-600 dark:text-emerald-300">
                    {nativeCfg.platform}
                  </span>
                  <button
                    type="button"
                    onClick={removeApp}
                    disabled={busy || running}
                    className="rounded p-1 text-slate-400 transition-colors hover:text-rose-500"
                    aria-label="Remove the uploaded app"
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => fileRef.current && fileRef.current.click()}
                  disabled={busy || running}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-2.5 text-[12px] font-semibold text-slate-500 transition-colors hover:border-emerald-400 hover:text-emerald-600 disabled:opacity-45 dark:border-white/15 dark:text-zinc-400 dark:hover:text-emerald-300"
                >
                  <UploadIcon className={`h-4 w-4 ${busy ? 'animate-bounce' : ''}`} />
                  {busy ? t('bar.uploading') : t('bar.upload')}
                </button>
              )}
            </div>

            {/* already-installed app */}
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                {t('bar.appPackage')}
              </label>
              <input
                className="input"
                placeholder="com.example.app"
                autoComplete="off"
                spellCheck={false}
                value={nativeCfg.appId || ''}
                onChange={(e) => setNativeCfg((c) => ({ ...c, appId: e.target.value }))}
              />
            </div>

            {/* device */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                  {t('bar.device')}
                </label>
                <button
                  type="button"
                  onClick={loadDevices}
                  disabled={running}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-500 transition-colors hover:border-sky-400 hover:text-sky-600 disabled:opacity-45 dark:border-white/10 dark:text-zinc-400"
                >
                  <DeviceIcon className="h-3 w-3" /> {t('common.refresh')}
                </button>
              </div>
              <select
                className="input"
                value={nativeCfg.deviceUdid || ''}
                onChange={(e) => setNativeCfg((c) => ({ ...c, deviceUdid: e.target.value || null }))}
              >
                <option value="">{t('bar.deviceAuto')}</option>
                {(devices ? devices.devices : []).map((d) => (
                  <option key={d.udid} value={d.udid}>
                    {d.model} ({d.udid})
                  </option>
                ))}
              </select>
              {devices && (
                <p className="mt-1.5 text-[10.5px] font-medium text-slate-500 dark:text-zinc-500">
                  {t('bar.appium')}{' '}
                  <span className={devices.appium.reachable ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                    {devices.appium.reachable ? `${t('bar.appiumOk')}${devices.appium.version ? ' (v' + devices.appium.version + ')' : ''}` : t('bar.appiumBad')}
                  </span>
                  {!devices.appium.reachable && t('bar.appiumHint')}
                  {devices && devices.devices.length === 0 && devices.appium.reachable && t('bar.noDevice')}
                </p>
              )}
            </div>

            {err && <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">{err}</p>}

            <p className="text-[11px] leading-snug text-slate-500 dark:text-zinc-500">
              {t('bar.nativeNote')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- chaos scenarios panel (Modules 2 & 3) ---------- */

function ChaosExtrasPanel({ chaosExtras, setChaosExtras, running, open, setOpen }) {
  const ref = useRef(null);
  const { t } = useI18n();
  usePopoverClose(ref, open, setOpen);
  const anyActive = chaosExtras.canaryCycle || chaosExtras.faults !== 'off' || chaosExtras.offline;
  const FAULTS = [
    { id: 'off', key: 'bar.fault.off' },
    { id: '503', key: 'bar.fault.503' },
    { id: '504', key: 'bar.fault.504' },
    { id: 'reset', key: 'bar.fault.reset' },
    { id: 'stall', key: 'bar.fault.stall' },
    { id: 'corrupt-json', key: 'bar.fault.corrupt' }
  ];
  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.chaos')}
        className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all ${
          open
            ? 'border-rose-500/60 bg-rose-500/10 text-rose-600 dark:text-rose-300'
            : anyActive
            ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-600 hover:border-rose-400/50 hover:text-rose-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-rose-300'
        }`
      }
      >
        <FlaskIcon className="h-4 w-4" />
        <span className="hidden xl:inline">{t('bar.chaos')}</span>
        {anyActive && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[340px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
            <p className="flex items-center gap-2 text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
              <FlaskIcon className="h-4 w-4 text-rose-500" />
              {t('bar.chaos')}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
              aria-label={t('common.close')}
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            {/* canary save-cycle */}
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                  {t('bar.canary')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.canaryDesc')}
                </p>
              </div>
              <MiniSwitch
                checked={chaosExtras.canaryCycle}
                onChange={(v) => setChaosExtras((c) => ({ ...c, canaryCycle: v }))}
                disabled={running}
                label={t('bar.canary')}
              />
            </div>

            {/* canary read-back verification URL (only when canary is on) */}
            {chaosExtras.canaryCycle && (
              <div className="animate-fade-up rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
                <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                  {t('bar.verifyUrl')}
                </label>
                <input
                  type="text"
                  className="input"
                  placeholder={t('bar.verifyUrlPh')}
                  maxLength={300}
                  disabled={running}
                  value={chaosExtras.verifyUrl || ''}
                  onChange={(e) => setChaosExtras((c) => ({ ...c, verifyUrl: e.target.value }))}
                />
                <p className="mt-1 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.verifyUrlDesc')}
                </p>
              </div>
            )}

            {/* fault injection */}
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                {t('bar.faults')}
              </label>
              <select
                className="input"
                value={chaosExtras.faults || 'off'}
                onChange={(e) => setChaosExtras((c) => ({ ...c, faults: e.target.value }))}
              >
                {FAULTS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {t(f.key)}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                {t('bar.faultsDesc')}
              </p>
            </div>

            {/* offline kill-switch (native) */}
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                  <WifiIcon className="h-3.5 w-3.5" /> {t('bar.offline')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.offlineDesc')}
                </p>
              </div>
              <MiniSwitch
                checked={chaosExtras.offline}
                onChange={(v) => setChaosExtras((c) => ({ ...c, offline: v }))}
                disabled={running}
                label={t('bar.offline')}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- security scan panel (Security mode) ---------- */

function SecurityPanel({ secOpts, setSecOpts, running, open, setOpen, license, onOpenUpgrade }) {
  const ref = useRef(null);
  const { t } = useI18n();
  usePopoverClose(ref, open, setOpen);
  const anyOff = !secOpts.activeProbes || !secOpts.fileProbe || !secOpts.urlProbe;
  /* Trial exhausted & not upgraded → the toggle routes to the Upgrade modal
     instead of enabling active probes (compliance spec). */
  const trialExhausted =
    license && !license.unlimited && license.remaining != null && license.remaining <= 0;
  const handleProbesToggle = (v) => {
    if (v && trialExhausted) {
      setOpen(false);
      if (onOpenUpgrade) onOpenUpgrade();
      return;
    }
    /* turning OFF always clears the consent — ON requires a fresh tick */
    setSecOpts((c) => ({ ...c, activeProbes: v, probeConsent: v ? Boolean(c.probeConsent) : false }));
  };
  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.security')}
        className={`flex h-9 items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition-all ${
          open
            ? 'border-rose-500/60 bg-rose-500/10 text-rose-600 dark:text-rose-300'
            : anyOff
            ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-600 hover:border-rose-400/50 hover:text-rose-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-rose-300'
        }`}
      >
        <RadarIcon className="h-4 w-4" />
        <span className="hidden xl:inline">{t('bar.security')}</span>
        {!anyOff && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" aria-hidden="true" />}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[350px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
            <p className="flex items-center gap-2 text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
              <RadarIcon className="h-4 w-4 text-rose-500" />
              {t('bar.securityTitle')}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
              aria-label={t('common.close')}
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            {/* database & exposure checks */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                <DatabaseIcon className="h-3.5 w-3.5 text-sky-500" /> {t('bar.dbsec')}
              </p>
              <ul className="mt-1 space-y-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                <li>{t('bar.dbsec1')}</li>
                <li>{t('bar.dbsec2')}</li>
                <li>{t('bar.dbsec3')}</li>
              </ul>
            </div>

            {/* headers / cookies / transport / CORS */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <p className="flex items-center gap-1.5 text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                <ShieldIcon className="h-3.5 w-3.5 text-sky-500" /> {t('bar.hardening')}
              </p>
              <ul className="mt-1 space-y-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                <li>{t('bar.hard1')}</li>
                <li>{t('bar.hard2')}</li>
                <li>{t('bar.hard3')}</li>
                <li>{t('bar.hard4')}</li>
              </ul>
            </div>

            {/* active probes toggle — PRO · Owner Only (compliance-gated) */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                    {t('bar.activeProbes')}
                    <span className="rounded-full bg-gradient-to-r from-amber-400 to-yellow-500 px-1.5 py-[1px] text-[8.5px] font-extrabold uppercase tracking-wider text-amber-950 shadow-sm">
                      PRO
                    </span>
                    <span className="rounded-full bg-orange-500/15 px-1.5 py-[1px] text-[8.5px] font-extrabold uppercase tracking-wider text-orange-600 ring-1 ring-orange-500/40 dark:text-orange-300">
                      {t('bar.probeOwner')}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                    {t('bar.activeProbesDesc')}
                  </p>
                </div>
                <MiniSwitch
                  checked={secOpts.activeProbes}
                  onChange={handleProbesToggle}
                  disabled={running}
                  label={t('bar.activeProbes')}
                />
              </div>
              {secOpts.activeProbes && (
                <div className="mt-2 space-y-1.5 border-t border-slate-200/70 pt-2 dark:border-white/[0.06]">
                  <label className="flex cursor-pointer items-start gap-2">
                    <input
                      type="checkbox"
                      checked={Boolean(secOpts.probeConsent)}
                      onChange={(e) => setSecOpts((c) => ({ ...c, probeConsent: e.target.checked }))}
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-rose-500"
                    />
                    <span className="text-[10.5px] font-semibold leading-snug text-zinc-700 dark:text-zinc-200">
                      {t('bar.probeConsent')}
                    </span>
                  </label>
                  <p className="text-[9.5px] leading-snug text-slate-400 dark:text-zinc-500">
                    {t('bar.probeConsentNotice')}
                  </p>
                  {!secOpts.probeConsent && (
                    <p className="rounded-lg bg-amber-500/10 px-2 py-1.5 text-[10px] font-semibold leading-snug text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-300">
                      {t('bar.probeConsentWarn')}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* URL SQLi toggle */}
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                  {t('bar.urlProbes')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.urlProbesDesc')}
                </p>
              </div>
              <MiniSwitch
                checked={secOpts.urlProbe}
                onChange={(v) => setSecOpts((c) => ({ ...c, urlProbe: v }))}
                disabled={running}
                label={t('bar.urlProbes')}
              />
            </div>

            {/* sensitive path toggle */}
            <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-semibold leading-tight text-zinc-700 dark:text-zinc-200">
                  {t('bar.fileProbe')}
                </p>
                <p className="mt-0.5 text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
                  {t('bar.fileProbeDesc')}
                </p>
              </div>
              <MiniSwitch
                checked={secOpts.fileProbe}
                onChange={(v) => setSecOpts((c) => ({ ...c, fileProbe: v }))}
                disabled={running}
                label={t('bar.fileProbe')}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- theme toggle ---------- */

function ThemeToggle({ theme, onToggleTheme }) {
  return (
    <button
      type="button"
      onClick={onToggleTheme}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-100/80 text-slate-600 transition-colors hover:text-amber-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-amber-300"
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
    >
      {theme === 'dark' ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
    </button>
  );
}

/* ---------- CTA ---------- */

function Cta({ running, elapsed, canStart, onStart, onStop, probesNeedConsent, className }) {
  const { t } = useI18n();
  if (running) {
    return (
      <button
        type="button"
        onClick={onStop}
        className={`flex shrink-0 items-center justify-center gap-2 rounded-[5%] bg-gradient-to-r from-red-500 to-rose-600 px-5 py-2.5 text-[13px] font-bold text-white shadow-glow-rose transition-all hover:brightness-110 active:scale-[0.97] ${className || ''}`}
      >
        <StopIcon className="h-3.5 w-3.5" />
        {t('bar.stop')}
        <span className="font-mono text-[11px] font-semibold opacity-90">{elapsed}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onStart}
      disabled={!canStart}
      title={probesNeedConsent ? t('bar.probeConsentWarn') : undefined}
      className={`flex shrink-0 items-center justify-center gap-2 rounded-[5%] bg-gradient-to-r from-amber-500 to-orange-600 px-5 py-2.5 text-[13px] font-bold text-white shadow-glow transition-all hover:brightness-110 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none ${className || ''}`}
    >
      <PlayIcon className="h-3.5 w-3.5" />
      {t('bar.start')}
    </button>
  );
}

/* ---------- global settings popover (top bar) ---------- */

function SettingsPopover({ running }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  const [aiKey, setAiKey] = useState(() => loadLS('qa-ai-settings', { apiKey: '', baseUrl: '' }).apiKey || '');
  const [aiBase, setAiBase] = useState(() => loadLS('qa-ai-settings', { apiKey: '', baseUrl: '' }).baseUrl || '');
  const [proxy, setProxy] = useState(() => loadLS('qa-browser-proxy', ''));
  usePopoverClose(ref, open, setOpen);

  useEffect(() => {
    localStorage.setItem('qa-ai-settings', JSON.stringify({ apiKey: aiKey, baseUrl: aiBase }));
  }, [aiKey, aiBase]);
  useEffect(() => {
    localStorage.setItem('qa-browser-proxy', JSON.stringify(proxy));
  }, [proxy]);

  const field =
    'w-full rounded-xl border px-3 py-2 text-[12px] outline-none transition-colors placeholder:text-slate-400 focus:ring-2 bg-slate-100/80 border-slate-300 text-slate-900 focus:border-sky-500 focus:ring-sky-500/20 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-sky-500/70 dark:focus:ring-sky-500/25';
  const label = 'mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400';

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.settings')}
        title={t('bar.settings')}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors ${
          open
            ? 'border-sky-500/60 bg-sky-500/10 text-sky-600 dark:text-sky-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-600 hover:text-sky-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-sky-300'
        }`}
      >
        <GearIcon className="h-4 w-4" />
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[330px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-4 py-3 dark:border-white/[0.06]">
            <p className="flex items-center gap-2 text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
              <GearIcon className="h-4 w-4 text-sky-500" />
              {t('bar.settings')}
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-lg p-1 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
              aria-label={t('common.close')}
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-3 px-4 py-3.5">
            <div>
              <label className={label}>{t('bar.aiKey')}</label>
              <input
                type="password"
                className={field}
                placeholder="sk-… (OpenAI-compatible)"
                autoComplete="off"
                value={aiKey}
                onChange={(e) => setAiKey(e.target.value)}
              />
            </div>
            <div>
              <label className={label}>{t('bar.aiBase')}</label>
              <input
                type="text"
                className={field}
                placeholder="https://api.openai.com/v1"
                autoComplete="off"
                spellCheck={false}
                value={aiBase}
                onChange={(e) => setAiBase(e.target.value)}
              />
            </div>
            <div>
              <label className={label}>{t('bar.proxy')}</label>
              <input
                type="text"
                className={field}
                placeholder="http://127.0.0.1:8080 or socks5://…"
                autoComplete="off"
                spellCheck={false}
                value={proxy}
                onChange={(e) => setProxy(e.target.value)}
              />
            </div>
            <p className="text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">
              {t('bar.settingsNote')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- user avatar menu (top bar) ---------- */

function AvatarMenu({ history, removeFromHistory, running, onLogout, me, license, onOpenUpgrade }) {
  const ref = useRef(null);
  const fileRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfMsg, setPdfMsg] = useState(null);
  const [avatar, setAvatar] = useState(null);
  const [dev, setDev] = useState(false);
  const [avBusy, setAvBusy] = useState(false);
  const [avMsg, setAvMsg] = useState(null); // null | 'saved' | 'tooBig' | 'err'
  const [riwayatOpen, setRiwayatOpen] = useState(false);
  const { t } = useI18n();
  usePopoverClose(ref, open, setOpen);

  /* load this session's saved avatar + dev flag (private endpoints only) */
  useEffect(() => {
    fetch('/api/account/avatar')
      .then((r) => r.json().catch(() => ({})))
      .then((j) => {
        if (j && j.avatar) setAvatar(j.avatar);
        if (j && j.dev) setDev(true);
      })
      .catch(() => {});
  }, []);

  /* file → square JPEG data URL (center-crop + downscale) → POST */
  const onPickFile = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || avBusy) return;
    if (!/^image\//.test(file.type)) {
      setAvMsg('err');
      return;
    }
    setAvBusy(true);
    setAvMsg(null);
    const render = (size, quality) =>
      new Promise((resolve) => {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          const side = Math.min(img.naturalWidth, img.naturalHeight);
          const sx = (img.naturalWidth - side) / 2;
          const sy = (img.naturalHeight - side) / 2;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          resolve(null);
        };
        img.src = url;
      });
    (async () => {
      try {
        let dataUrl = await render(160, 0.85);
        if (dataUrl && dataUrl.length > 180000) dataUrl = await render(112, 0.8);
        if (!dataUrl) {
          setAvMsg('err');
          return;
        }
        const res = await fetch('/api/account/avatar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ avatar: dataUrl })
        });
        if (res.ok) {
          setAvatar(dataUrl);
          setAvMsg('saved');
        } else if (res.status === 400) {
          setAvMsg('tooBig');
        } else {
          setAvMsg('err');
        }
      } catch {
        setAvMsg('err');
      } finally {
        setAvBusy(false);
      }
    })();
  };

  const onRemoveAvatar = async () => {
    if (avBusy || !avatar) return;
    setAvBusy(true);
    setAvMsg(null);
    try {
      const res = await fetch('/api/account/avatar', { method: 'DELETE' });
      if (res.ok) {
        setAvatar(null);
        setAvMsg('saved');
      } else setAvMsg('err');
    } catch {
      setAvMsg('err');
    } finally {
      setAvBusy(false);
    }
  };

  const filenameFromDisposition = (res) => {
    try {
      const cd = res.headers.get('content-disposition') || '';
      const m = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd);
      return m ? decodeURIComponent(m[1].replace(/"/g, '')) : null;
    } catch {
      return null;
    }
  };

  const onDownloadPdf = async () => {
    if (pdfBusy || running) return;
    setPdfBusy(true);
    setPdfMsg(null);
    try {
      const res = await fetch('/api/report.pdf');
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `Export failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filenameFromDisposition(res) || 'AsaveGuard-Test-Report.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
      setPdfMsg(null);
    } catch (e) {
      setPdfMsg(e && e.message ? e.message : 'PDF export failed');
    } finally {
      setPdfBusy(false);
    }
  };

  const onClearHistory = () => {
    [...history].forEach((h) => removeFromHistory(h));
  };

  const initials = (me && me.username ? me.username.slice(0, 2) : 'AG').toUpperCase();
  const plan = (me && me.plan) || (license ? license.plan : 'trial') || 'trial';
  const planLabel = plan === 'vip' ? t('trial.plan.vip') : plan === 'paid' ? t('trial.plan.paid') : t('trial.badge.user');
  const item =
    'flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45';

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t('bar.account')}
        title={t('bar.account')}
        className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-amber-400 to-sky-500 font-mono text-[12px] font-bold text-white shadow-glow-sm ring-1 ring-white/40 transition-transform hover:brightness-105 active:scale-95 dark:ring-white/20"
      >
        {avatar ? (
          <img
            src={avatar}
            alt={me && me.username ? me.username : 'avatar'}
            className="h-full w-full object-cover"
            draggable="false"
          />
        ) : (
          initials
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[270px] max-w-[calc(100vw-28px)] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass">
          <div className="flex items-center gap-3 px-4 py-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gradient-to-br from-amber-400 to-sky-500 font-mono text-[15px] font-bold text-white shadow-glow-sm ring-1 ring-white/40">
              {avatar ? (
                <img
                  src={avatar}
                  alt={me && me.username ? me.username : 'avatar'}
                  className="h-full w-full object-cover"
                  draggable="false"
                />
              ) : (
                initials
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-[13px] font-bold text-zinc-800 dark:text-zinc-100">
                <span className="truncate">{me ? me.username : 'AsaveGuard'}</span>
                {dev && (
                  <span
                    className="shrink-0 rounded bg-sky-500/15 px-1 py-0.5 font-mono text-[9px] font-bold text-sky-600 dark:text-sky-400"
                    title={t('bar.devNote')}
                  >
                    {t('bar.devBadge')}
                  </span>
                )}
              </p>
              <p className="truncate text-[10.5px] font-medium text-slate-500 dark:text-zinc-500">
                {plan === 'trial' ? t('bar.localSession') : planLabel}
              </p>
            </div>
          </div>
          <div className="space-y-1 border-t border-slate-200/80 px-2 py-2 dark:border-white/[0.06]">
            {plan === 'trial' && (
              <button
                type="button"
                className={`${item} text-amber-600 hover:bg-amber-500/10 dark:text-amber-400`}
                onClick={() => {
                  setOpen(false);
                  onOpenUpgrade && onOpenUpgrade();
                }}
              >
                <SparklesIcon className="h-4 w-4 shrink-0 text-amber-500" />
                <span className="min-w-0 flex-1 truncate">{t('trial.upgradeCta')}</span>
              </button>
            )}
            <button
              type="button"
              className={`${item} text-zinc-700 hover:bg-slate-100 disabled:text-slate-400 dark:text-zinc-200 dark:hover:bg-white/[0.05]`}
              onClick={() => fileRef.current && fileRef.current.click()}
              disabled={avBusy}
            >
              <SparklesIcon className="h-4 w-4 shrink-0 text-fuchsia-500" />
              <span className="min-w-0 flex-1 truncate">{avBusy ? t('bar.avatarSaving') : t('bar.changeAvatar')}</span>
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onPickFile} />
            {avatar && (
              <button
                type="button"
                className={`${item} text-zinc-700 hover:bg-slate-100 disabled:text-slate-400 dark:text-zinc-200 dark:hover:bg-white/[0.05]`}
                onClick={onRemoveAvatar}
                disabled={avBusy}
              >
                <TrashIcon className="h-4 w-4 shrink-0 text-rose-500" />
                <span className="min-w-0 flex-1 truncate">{t('bar.avatarRemove')}</span>
              </button>
            )}
            <button
              type="button"
              className={`${item} text-zinc-700 hover:bg-slate-100 disabled:text-slate-400 dark:text-zinc-200 dark:hover:bg-white/[0.05]`}
              onClick={() => {
                setOpen(false);
                setRiwayatOpen(true);
              }}
            >
              <RadarIcon className="h-4 w-4 shrink-0 text-sky-500" />
              <span className="min-w-0 flex-1 truncate">{t('bar.history')}</span>
            </button>
            <button
              type="button"
              className={`${item} text-zinc-700 hover:bg-slate-100 disabled:text-slate-400 dark:text-zinc-200 dark:hover:bg-white/[0.05]`}
              onClick={onDownloadPdf}
              disabled={pdfBusy || running}
            >
              <DownloadIcon className="h-4 w-4 shrink-0 text-emerald-500" />
              <span className="min-w-0 flex-1 truncate">{pdfBusy ? t('bar.preparingPdf') : t('bar.pdf')}</span>
            </button>
            <button
              type="button"
              className={`${item} text-zinc-700 hover:bg-slate-100 disabled:text-slate-400 dark:text-zinc-200 dark:hover:bg-white/[0.05]`}
              onClick={onClearHistory}
              disabled={!history.length}
            >
              <TrashIcon className="h-4 w-4 shrink-0 text-rose-500" />
              <span className="min-w-0 flex-1 truncate">{t('bar.clearHistory')}</span>
              {Boolean(history.length) && (
                <span className="shrink-0 rounded-full bg-slate-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-500 dark:bg-white/10 dark:text-zinc-400">
                  {history.length}
                </span>
              )}
            </button>
          </div>
          <div className="border-t border-slate-200/80 px-2 py-2 dark:border-white/[0.06]">
            <button
              type="button"
              className={`${item} text-rose-600 hover:bg-rose-500/10 dark:text-rose-400`}
              onClick={onLogout}
              title={t('bar.signOutTitle')}
            >
              <LogoutIcon className="h-4 w-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{t('bar.signOut')}</span>
            </button>
          </div>
          {pdfMsg && (
            <p className="border-t border-slate-200/80 px-4 py-2 text-[10.5px] font-semibold leading-snug text-red-500 dark:border-white/[0.06] dark:text-red-400">
              {pdfMsg}
            </p>
          )}
          {avMsg && (
            <p
              className={`border-t border-slate-200/80 px-4 py-2 text-[10.5px] font-semibold leading-snug dark:border-white/[0.06] ${
                avMsg === 'saved'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-red-500 dark:text-red-400'
              }`}
            >
              {avMsg === 'saved' ? t('bar.avatarSaved') : avMsg === 'tooBig' ? t('bar.avatarTooBig') : t('bar.avatarErr')}
            </p>
          )}
          <p className="border-t border-slate-200/80 px-4 py-2.5 text-[10px] font-medium leading-snug text-slate-400 dark:border-white/[0.06] dark:text-zinc-600">
            {t('bar.privacyNote')}
          </p>
        </div>
      )}
      <RiwayatPanel open={riwayatOpen} onClose={() => setRiwayatOpen(false)} />
    </div>
  );
}

/* ---------- main header ---------- */

export default function CommandBar({
  url,
  setUrl,
  mode,
  setMode,
  viewportMode,
  setViewportMode,
  credentials,
  setCredentials,
  history,
  removeFromHistory,
  headed,
  setHeaded,
  running,
  elapsed,
  onStart,
  onStop,
  theme,
  onToggleTheme,
  onLogout,
  error,
  setError,
  /* ---- additive plugin props (Module 1-3 UI) ---- */
  nativeCfg,
  setNativeCfg,
  chaosExtras,
  setChaosExtras,
  /* ---- security scan props (Security mode) ---- */
  secOpts,
  setSecOpts,
  /* ---- licensing / trial UI ---- */
  me,
  license,
  onOpenUpgrade,
  probesNeedConsent
}) {
  const normalized = normalizeUrlInput(url);
  const [loginOpen, setLoginOpen] = useState(false);
  const [nativeOpen, setNativeOpen] = useState(false);
  const [chaosOpen, setChaosOpen] = useState(false);
  const [secOpen, setSecOpen] = useState(false);
  const isNative = viewportMode === 'native';
  /* native runs need an app source; web runs need a URL (legacy behavior) */
  const canStart = isNative
    ? Boolean((nativeCfg && (nativeCfg.appPath || nativeCfg.appId)) || normalized)
    : Boolean(normalized);

  const loginProps = { credentials, setCredentials, headed, setHeaded, running, open: loginOpen, setOpen: setLoginOpen };
  const nativeProps = { nativeCfg, setNativeCfg, running, open: nativeOpen, setOpen: setNativeOpen };
  const chaosProps = { chaosExtras, setChaosExtras, running, open: chaosOpen, setOpen: setChaosOpen };
  const secProps = { secOpts, setSecOpts, running, open: secOpen, setOpen: setSecOpen, license, onOpenUpgrade };
  const urlProps = { url, setUrl, history, removeFromHistory, running, onStart, setError };

  return (
    <header className="sticky top-0 z-40 bg-gradient-to-b from-slate-50 via-slate-50/85 to-transparent px-3 pb-2 pt-2.5 dark:from-charcoal-950 dark:via-charcoal-950/90 sm:px-5 sm:pt-3">
      <div className="mx-auto max-w-[1600px] space-y-2">
        {/* ═══ 1. Top floating bar — navigation & account utilities only ═══ */}
        <div className="card flex items-center justify-between gap-2.5 px-3.5 py-2.5">
          <Brand />
          <div className="flex shrink-0 items-center gap-2">
            <TrialBadge me={me} license={license} onOpenUpgrade={onOpenUpgrade} />
            <LangToggle />
            <ThemeToggle theme={theme} onToggleTheme={onToggleTheme} />
            <SettingsPopover running={running} />
            <AvatarMenu
              history={history}
              removeFromHistory={removeFromHistory}
              running={running}
              onLogout={onLogout}
              me={me}
              license={license}
              onOpenUpgrade={onOpenUpgrade}
            />
          </div>
        </div>

        {/* ═══ 2. Test configuration panel — target & execution ═══ */}
        <div className="card px-3.5 py-3">
          {/* Row 1 — target & main execution: URL · Auto-Login · Start Test */}
          <div className="flex flex-wrap items-center gap-2.5">
            <UrlField
              {...urlProps}
              className="w-full min-w-0 flex-1 sm:w-auto sm:min-w-[220px]"
            />
            <LoginPopover {...loginProps} />
            <Cta
              running={running}
              elapsed={elapsed}
              canStart={canStart && !probesNeedConsent}
              probesNeedConsent={probesNeedConsent}
              onStart={onStart}
              onStop={onStop}
              className="min-w-[150px] flex-1 sm:flex-none"
            />
          </div>

          {/* Row 2 — mode & test configuration */}
          <div className="mt-2.5 flex flex-wrap items-center gap-2.5 border-t border-slate-200/70 pt-2.5 dark:border-white/[0.06]">
            <ModeSeg mode={mode} setMode={setMode} />
            <ViewportSeg viewportMode={viewportMode} setViewportMode={setViewportMode} />
            {isNative && <NativeAppPanel {...nativeProps} />}
            {mode === 'chaos' && <ChaosExtrasPanel {...chaosProps} />}
            {mode === 'security' && <SecurityPanel {...secProps} />}
          </div>
        </div>

        {error && (
          <p className="animate-fade-up mt-1.5 px-1.5 text-[11.5px] font-semibold text-red-500 dark:text-red-400">
            {error}
          </p>
        )}
      </div>
    </header>
  );
}
