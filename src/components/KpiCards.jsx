import React from 'react';
import { CursorIcon, ShieldIcon, WarnIcon, OctagonIcon } from './icons.jsx';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  4 KPI stat cards — colored top accent bar + big monospace number   */
/*  + subtle decorative sparkline wave (2x2 mobile / 4x1 desktop).     */
/* ------------------------------------------------------------------ */

const WAVES = {
  pages:
    'M1 16 C 9 16 10 6 18 6 S 30 15 38 12 S 50 5 58 8 S 66 13 71 11',
  pass: 'M1 14 C 8 14 10 9 17 9 S 28 16 36 14 S 47 7 55 8 S 64 12 71 10',
  warn: 'M1 12 C 8 12 10 17 17 16 S 28 5 36 7 S 47 15 55 13 S 64 6 71 8',
  error: 'M1 15 C 8 15 10 5 17 6 S 28 17 36 15 S 47 9 55 11 S 64 15 71 13'
};

const CARDS = [
  {
    key: 'pages',
    labelKey: 'kpi.pages',
    Icon: CursorIcon,
    bar: 'from-sky-400 to-blue-500',
    num: 'text-sky-600 dark:text-sky-400',
    icon: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
    glow: 'shadow-glow-blue'
  },
  {
    key: 'pass',
    labelKey: 'kpi.pass',
    Icon: ShieldIcon,
    bar: 'from-emerald-400 to-emerald-600',
    num: 'text-emerald-600 dark:text-emerald-400',
    icon: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
  },
  {
    key: 'warn',
    labelKey: 'kpi.warn',
    Icon: WarnIcon,
    bar: 'from-amber-400 to-orange-500',
    num: 'text-amber-600 dark:text-amber-400',
    icon: 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
  },
  {
    key: 'error',
    labelKey: 'kpi.error',
    Icon: OctagonIcon,
    bar: 'from-rose-400 to-rose-600',
    num: 'text-rose-600 dark:text-rose-400',
    icon: 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
  }
];

function Sparkline({ path, className }) {
  return (
    <svg
      viewBox="0 0 72 22"
      className={`h-5 w-[68px] shrink-0 ${className || ''}`}
      fill="none"
      aria-hidden="true"
    >
      <path d={path} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

export default function KpiCards({ stats, pulse }) {
  const { t } = useI18n();
  return (
    <section aria-label={t('kpi.pass')} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {CARDS.map((c, i) => (
        <div
          key={c.key}
          className={`card rounded-[5%] animate-slide-in relative overflow-hidden p-3.5 sm:p-4 ${pulse && c.key === 'pages' ? c.glow : ''}`}
          style={{ animationDelay: `${150 + i * 70}ms` }}
        >
          {/* colored top accent bar */}
          <span className={`absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r ${c.bar}`} aria-hidden="true" />
          <div className="flex items-center justify-between gap-2">
            <span className={`kpi-icon shrink-0 ${c.icon}`}>
              <c.Icon className="h-[18px] w-[18px]" />
            </span>
            <Sparkline path={WAVES[c.key]} className={`${c.num} opacity-30`} />
          </div>
          <div className="mt-2.5 font-mono text-[26px] font-bold leading-none tabular-nums sm:text-[30px]">
            <span className={c.num}>{stats[c.key]}</span>
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <span className="truncate text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              {t(c.labelKey)}
            </span>
            {pulse && c.key === 'pages' && (
              <span className="h-1.5 w-1.5 shrink-0 animate-pulse-dot rounded-full bg-sky-500" />
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
