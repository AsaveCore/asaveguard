import React, { useEffect, useState } from 'react';
import logoAsav from '../assets/logo-asav.png';
import { navigate, loadTheme, applyTheme } from '../lib/router.js';
import { useI18n, LangToggle } from '../lib/i18n.jsx';
import MatrixRain from '../components/MatrixRain.jsx';
import {
  SunIcon,
  MoonIcon,
  RadarIcon,
  ZapIcon,
  ShieldIcon,
  VideoIcon,
  SparklesIcon,
  PhoneIcon,
  GlobeIcon,
  DownloadIcon,
  LockIcon
} from '../components/icons.jsx';

const ACCENTS = {
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 ring-sky-500/20',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 ring-amber-500/20',
  rose: 'bg-rose-500/10 text-rose-600 dark:text-rose-400 ring-rose-500/20',
  indigo: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 ring-indigo-500/20',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 ring-emerald-500/20',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400 ring-violet-500/20'
};

function Logo({ size = 'h-9 w-9' }) {
  return (
    <img
      src={logoAsav}
      alt="Logo AsaveGuard"
      className={`${size} shrink-0 rounded-[10%] object-cover ring-1 ring-slate-200 dark:ring-white/10`}
    />
  );
}

function ThemeToggle({ theme, onToggle }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-300 dark:hover:bg-white/[0.10]"
    >
      {theme === 'dark' ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
    </button>
  );
}

/* ---------- hero mock: a stylized screenshot of the QA dashboard ---------- */
function HeroMock() {
  const kpis = [
    { label: 'Pages', value: '12', cls: 'text-sky-500' },
    { label: 'Passed', value: '46', cls: 'text-emerald-500' },
    { label: 'Warnings', value: '3', cls: 'text-amber-500' },
    { label: 'Critical', value: '0', cls: 'text-rose-500' }
  ];
  const lines = [
    { tag: 'ok', text: '✓ /dashboard rendered — 0 console errors' },
    { tag: 'warn', text: '⚠ slow response 3.4s → GET /api/reports' },
    { tag: 'ok', text: '✓ clicking tab "Billing" …' },
    { tag: 'err', text: '✕ overflow at 390px: .table-wrapper' }
  ];
  return (
    <div className="card relative overflow-hidden p-0 shadow-xl shadow-slate-300/50 dark:shadow-black/60">
      {/* browser chrome */}
      <div className="flex items-center gap-2 border-b border-slate-200/80 bg-slate-100/70 px-4 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-amber-400" />
        <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" />
        <span className="ml-3 flex min-w-0 flex-1 items-center gap-1.5 rounded-lg bg-white px-3 py-1 font-mono text-[10.5px] text-slate-500 ring-1 ring-slate-200 dark:bg-white/[0.05] dark:text-zinc-400 dark:ring-white/[0.08]">
          <LockIcon className="h-3 w-3 shrink-0 text-emerald-500" />
          <span className="truncate">asaveguard · QA Bot — smoke test running…</span>
        </span>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-600 ring-1 ring-amber-500/20 dark:text-amber-400 sm:flex">
          <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-amber-500" />
          LIVE
        </span>
      </div>
      {/* body */}
      <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
        <div className="grid grid-cols-2 gap-2.5 sm:col-span-1">
          {kpis.map((k) => (
            <div key={k.label} className="rounded-xl bg-slate-100/80 px-3 py-2.5 ring-1 ring-slate-200/70 dark:bg-white/[0.04] dark:ring-white/[0.06]">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 dark:text-zinc-500">{k.label}</p>
              <p className={`mt-0.5 font-mono text-lg font-bold ${k.cls}`}>{k.value}</p>
            </div>
          ))}
        </div>
        <div className="overflow-hidden rounded-xl bg-charcoal-900 p-3 font-mono text-[10.5px] leading-relaxed ring-1 ring-white/10 sm:col-span-1">
          {lines.map((l) => (
            <p key={l.text} className="truncate text-zinc-400">
              {l.text}
            </p>
          ))}
          <p className="mt-1 text-sky-400">
            scanning<span className="animate-blink">▊</span>
          </p>
        </div>
        {/* progress */}
        <div className="sm:col-span-2">
          <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold text-slate-400 dark:text-zinc-500">
            <span>Mobile sweep · 390px — page 6/12</span>
            <span className="font-mono">64%</span>
          </div>
          <div className="relative h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-white/[0.08]">
            <div className="h-full w-[64%] rounded-full bg-gradient-to-r from-sky-500 to-amber-400" />
            <div className="absolute inset-y-0 w-14 animate-sweep bg-gradient-to-r from-transparent via-white/50 to-transparent" />
          </div>
        </div>
      </div>
      {/* scanning laser */}
      <div className="pointer-events-none absolute inset-x-0 top-16 h-[2px] animate-laser bg-gradient-to-r from-transparent via-sky-400/70 to-transparent" />
    </div>
  );
}

export default function Landing() {
  const { t } = useI18n();
  const [theme, setTheme] = useState(() => loadTheme());
  const [signedIn, setSignedIn] = useState(false);

  const FEATURES = [
    { icon: RadarIcon, title: t('land.f1.title'), desc: t('land.f1.desc'), accent: 'sky' },
    { icon: ZapIcon, title: t('land.f2.title'), desc: t('land.f2.desc'), accent: 'amber' },
    { icon: ShieldIcon, title: t('land.f3.title'), desc: t('land.f3.desc'), accent: 'rose' },
    { icon: VideoIcon, title: t('land.f4.title'), desc: t('land.f4.desc'), accent: 'indigo' },
    { icon: SparklesIcon, title: t('land.f5.title'), desc: t('land.f5.desc'), accent: 'emerald' },
    { icon: PhoneIcon, title: t('land.f6.title'), desc: t('land.f6.desc'), accent: 'violet' }
  ];

  const STEPS = [
    { n: '01', title: t('land.step1.title'), desc: t('land.step1.desc') },
    { n: '02', title: t('land.step2.title'), desc: t('land.step2.desc') },
    { n: '03', title: t('land.step3.title'), desc: t('land.step3.desc') }
  ];

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    let alive = true;
    fetch('/api/auth/check')
      .then((r) => r.json().catch(() => ({})))
      .then((j) => alive && setSignedIn(Boolean(j && j.authenticated)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const go = (e, href) => {
    e.preventDefault();
    navigate(href);
  };

  const scrollTo = (e, id) => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="relative min-h-screen overflow-x-hidden">
      {/* ambient glows + falling-code background (monochrome matrix rain) */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <MatrixRain />
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-sky-400/10 blur-[130px] dark:bg-sky-500/[0.13]" />
        <div className="absolute -right-48 top-1/4 h-[520px] w-[520px] rounded-full bg-amber-400/[0.07] blur-[140px] dark:bg-amber-500/[0.10]" />
        <div className="absolute bottom-0 left-1/3 h-[380px] w-[380px] rounded-full bg-indigo-400/[0.05] blur-[130px] dark:bg-indigo-500/[0.08]" />
      </div>

      {/* ══════════ navbar ══════════ */}
      <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/80 backdrop-blur-md dark:border-white/[0.06] dark:bg-charcoal-950/80">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <a href="/" onClick={(e) => go(e, '/')} className="flex min-w-0 items-center gap-2.5">
            <Logo />
            <span className="truncate text-[15px] font-extrabold tracking-tight text-zinc-800 dark:text-zinc-100">
              AsaveGuard
            </span>
            <span className="hidden shrink-0 rounded-full bg-sky-500/10 px-2 py-0.5 text-[10px] font-bold text-sky-600 ring-1 ring-sky-500/20 dark:text-sky-400 md:inline">
              QA TESTER
            </span>
          </a>
          <nav className="hidden items-center gap-1 text-[13px] font-semibold text-slate-600 dark:text-zinc-300 md:flex">
            <a href="#features" onClick={(e) => scrollTo(e, 'features')} className="rounded-lg px-3 py-1.5 transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]">
              {t('land.nav.features')}
            </a>
            <a href="#how" onClick={(e) => scrollTo(e, 'how')} className="rounded-lg px-3 py-1.5 transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]">
              {t('land.nav.how')}
            </a>
          </nav>
          <div className="flex shrink-0 items-center gap-2">
            <LangToggle />
            <ThemeToggle
              theme={theme}
              onToggle={() => {
                document.documentElement.classList.add('theme-switching');
                setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
                window.setTimeout(() => document.documentElement.classList.remove('theme-switching'), 340);
              }}
            />
            <button
              type="button"
              onClick={(e) => go(e, signedIn ? '/app' : '/login')}
              className="flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-sky-600 px-4 text-[13px] font-bold text-white shadow-glow-blue transition-all hover:brightness-105 active:scale-[0.97]"
            >
              {signedIn ? t('land.cta.openDashboard') : t('land.cta.signIn')}
            </button>
          </div>
        </div>
      </header>

      {/* ══════════ hero ══════════ */}
      <section className="mx-auto max-w-6xl px-4 pb-14 pt-12 sm:px-6 sm:pb-20 sm:pt-16">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-2 lg:gap-12">
          <div className="animate-slide-in text-center lg:text-left">
            <span className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white/70 px-3.5 py-1.5 text-[11.5px] font-bold text-slate-600 shadow-sm dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
              <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-emerald-500" />
              {t('land.badge')}
            </span>
            <h1 className="mt-5 text-[clamp(2rem,6.5vw,3.4rem)] font-extrabold leading-[1.08] tracking-tight text-zinc-900 dark:text-zinc-50">
              {t('land.hero1')}{' '}
              <span className="bg-gradient-to-r from-sky-500 via-indigo-500 to-amber-500 bg-clip-text text-transparent">
                {t('land.hero2')}
              </span>
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-[15px] leading-relaxed text-slate-600 dark:text-zinc-400 lg:mx-0">
              {t('land.heroDesc')}
            </p>
            <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row lg:justify-start">
              {/* the free trial is account-bound → sign in first (dashboard if already signed in) */}
              <button
                type="button"
                onClick={(e) => go(e, signedIn ? '/app' : '/login')}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-6 text-[14px] font-bold text-white shadow-glow-blue transition-all hover:brightness-105 active:scale-[0.98] sm:w-auto"
              >
                {t('land.cta.startTrial')}
                <span aria-hidden="true">→</span>
              </button>
              <a
                href="#features"
                onClick={(e) => scrollTo(e, 'features')}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-6 text-[14px] font-bold text-slate-700 transition-colors hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-200 dark:hover:bg-white/[0.10] sm:w-auto"
              >
                <GlobeIcon className="h-4 w-4" />
                {t('land.cta.explore')}
              </a>
            </div>
            {/* stat chips */}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-2 lg:justify-start">
              {[t('land.chip1'), t('land.chip2'), t('land.chip3'), t('land.chip4')].map((s) => (
                <span
                  key={s}
                  className="rounded-full border border-slate-200 bg-white/70 px-3 py-1 text-[11px] font-semibold text-slate-500 dark:border-white/[0.08] dark:bg-white/[0.04] dark:text-zinc-400"
                >
                  {s}
                </span>
              ))}
            </div>
          </div>
          <div className="animate-slide-in [animation-delay:120ms]">
            <HeroMock />
          </div>
        </div>
      </section>

      {/* ══════════ free trial band ══════════ */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="card flex flex-col items-center justify-between gap-4 rounded-3xl border border-emerald-500/30 bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-transparent p-6 sm:flex-row sm:p-7">
          <div className="min-w-0 text-center sm:text-left">
            <p className="flex items-center justify-center gap-2 text-[11.5px] font-extrabold uppercase tracking-[0.18em] text-emerald-600 dark:text-emerald-400 sm:justify-start">
              <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[9px] font-bold text-white">{t('land.trial.tag')}</span>
              {t('land.trial.title')}
            </p>
            <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-zinc-400">{t('land.trial.desc')}</p>
          </div>
          <button
            type="button"
            onClick={(e) => go(e, signedIn ? '/app' : '/login')}
            className="flex h-10 shrink-0 items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-5 text-[13px] font-bold text-white shadow-glow-blue transition-all hover:brightness-105 active:scale-[0.97]"
          >
            {t('land.cta.startTrial')}
            <DownloadIcon className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* ══════════ features ══════════ */}
      <section id="features" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-[11.5px] font-extrabold uppercase tracking-[0.18em] text-sky-500 dark:text-sky-400">
            {t('land.sec1.tag')}
          </p>
          <h2 className="mt-2.5 text-[clamp(1.5rem,4vw,2.2rem)] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
            {t('land.sec1.title')}
          </h2>
          <p className="mt-3.5 text-[14.5px] leading-relaxed text-slate-600 dark:text-zinc-400">{t('land.sec1.desc')}</p>
        </div>
        <div className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="card group p-5 transition-transform duration-200 hover:-translate-y-1">
              <span className={`flex h-10 w-10 items-center justify-center rounded-xl ring-1 ${ACCENTS[f.accent]}`}>
                <f.icon className="h-5 w-5" />
              </span>
              <h3 className="mt-3.5 text-[15px] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">{f.title}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-zinc-400">{f.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ══════════ how it works ══════════ */}
      <section id="how" className="mx-auto max-w-6xl scroll-mt-16 px-4 py-12 sm:px-6 sm:py-16">
        <div className="mx-auto max-w-2xl text-center">
          <p className="text-[11.5px] font-extrabold uppercase tracking-[0.18em] text-amber-500 dark:text-amber-400">
            {t('land.sec2.tag')}
          </p>
          <h2 className="mt-2.5 text-[clamp(1.5rem,4vw,2.2rem)] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">
            {t('land.sec2.title')}
          </h2>
        </div>
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-3">
          {STEPS.map((s) => (
            <div key={s.n} className="card relative p-5">
              <span className="font-mono text-[26px] font-bold text-slate-200 dark:text-white/[0.09]">{s.n}</span>
              <h3 className="mt-1 text-[15px] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">{s.title}</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-slate-600 dark:text-zinc-400">{s.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ══════════ CTA band ══════════ */}
      <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-14">
        <div className="relative overflow-hidden rounded-3xl bg-charcoal-900 px-6 py-10 text-center shadow-xl shadow-slate-300/40 ring-1 ring-white/10 dark:shadow-black/60 sm:px-10 sm:py-12">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            <div className="absolute -left-20 -top-24 h-64 w-64 rounded-full bg-sky-500/20 blur-[90px]" />
            <div className="absolute -bottom-24 -right-16 h-64 w-64 rounded-full bg-amber-500/15 blur-[90px]" />
          </div>
          <h2 className="relative text-[clamp(1.4rem,3.8vw,2rem)] font-extrabold tracking-tight text-white">
            {t('land.cta.ready')}
          </h2>
          <p className="relative mx-auto mt-3 max-w-lg text-[14px] leading-relaxed text-zinc-400">{t('land.cta.readyDesc')}</p>
          <div className="relative mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <button
              type="button"
              onClick={(e) => go(e, signedIn ? '/app' : '/login')}
              className="inline-flex h-11 items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-7 text-[14px] font-bold text-white shadow-glow-blue transition-all hover:brightness-105 active:scale-[0.98]"
            >
              {t('land.cta.startTrial')}
              <DownloadIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={(e) => go(e, signedIn ? '/app' : '/login')}
              className="inline-flex h-11 items-center gap-2 rounded-xl border border-white/20 bg-white/[0.06] px-7 text-[14px] font-bold text-zinc-100 transition-all hover:bg-white/[0.10] active:scale-[0.98]"
            >
              {signedIn ? t('land.cta.openDashboard') : t('land.cta.startTesting')}
            </button>
          </div>
        </div>
      </section>

      {/* ══════════ footer ══════════ */}
      <footer className="border-t border-slate-200/70 dark:border-white/[0.06]">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-3 px-4 py-6 sm:flex-row sm:px-6">
          <div className="flex items-center gap-2.5">
            <Logo size="h-7 w-7" />
            <span className="text-[13px] font-extrabold tracking-tight text-zinc-800 dark:text-zinc-100">AsaveGuard</span>
          </div>
          <p className="text-center text-[11.5px] leading-relaxed text-slate-400 dark:text-zinc-500">{t('land.footer')}</p>
          <button
            type="button"
            onClick={(e) => go(e, signedIn ? '/app' : '/login')}
            className="text-[12.5px] font-bold text-sky-600 transition-colors hover:text-sky-500 dark:text-sky-400"
          >
            {signedIn ? `${t('land.cta.openDashboard')} →` : `${t('land.cta.signIn')} →`}
          </button>
        </div>
      </footer>
    </div>
  );
}
