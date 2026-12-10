import React from 'react';
import { LinkIcon, InputIcon, TableIcon, BracesIcon, CursorIcon, ScanIcon } from './icons.jsx';
import { fmtClock } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  "Element Discovery" — real-time "What I Found" feed.               */
/*  Structured per-page metrics streamed over SSE (event:found).       */
/* ------------------------------------------------------------------ */

const TONES = {
  sky: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  amber: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  emerald: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  violet: 'bg-violet-500/10 text-violet-600 dark:text-violet-400',
  slate: 'bg-slate-500/10 text-slate-600 dark:text-zinc-400'
};

function Metric({ Icon, value, label, tone }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${TONES[tone]}`}
      title={`${value} ${label}`}
    >
      <Icon className="h-3 w-3" />
      <span className="tabular-nums">{value}</span>
      <span className="opacity-80">{label}</span>
    </span>
  );
}

function shortUrl(u) {
  try {
    const p = new URL(u);
    return (p.host + (p.pathname === '/' ? '' : p.pathname)).slice(0, 48);
  } catch {
    return (u || '').slice(0, 48);
  }
}

export default function DiscoveryFeed({ found }) {
  const { t } = useI18n();
  return (
    <section
      className="card animate-slide-in flex flex-col overflow-hidden"
      style={{ animationDelay: '170ms' }}
      aria-label={t('disc.title')}
    >
      <header className="flex items-center gap-2.5 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-500/10 ring-1 ring-sky-500/25">
          <ScanIcon className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
        </span>
        <div className="mr-auto min-w-0">
          <h2 className="truncate font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-zinc-600 dark:text-zinc-300">
            {t('disc.title')}
          </h2>
          <p className="truncate text-[10px] font-medium text-slate-500 dark:text-zinc-500">
            {t('disc.subtitle')}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-slate-500/10 px-2.5 py-1 font-mono text-[10px] font-bold tabular-nums text-slate-600 ring-1 ring-slate-400/30 dark:text-zinc-400">
          {found.length} {t('disc.pages')}
        </span>
      </header>

      <div className="scrollbar-thin max-h-[240px] min-h-[90px] flex-1 overflow-y-auto px-4 py-3">
        {found.length === 0 ? (
          <div className="flex h-full min-h-[80px] flex-col items-center justify-center gap-1.5 text-center">
            <ScanIcon className="h-6 w-6 text-slate-300 dark:text-charcoal-600" />
            <p className="text-[12px] font-medium text-slate-500 dark:text-zinc-500">
              {t('disc.empty')}
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {found.map((f) => (
              <li
                key={`${f.id}-${f.ts}`}
                className="animate-fade-up rounded-xl border border-slate-200/80 bg-slate-50/70 p-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 font-mono text-[10px] text-slate-400 dark:text-zinc-500">
                    {fmtClock(f.ts)}
                  </span>
                  <span
                    className="truncate text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200"
                    title={f.url}
                  >
                    {shortUrl(f.url)}
                  </span>
                  <span
                    className="ml-auto shrink-0 rounded-md bg-slate-200/70 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-slate-500 dark:bg-charcoal-700 dark:text-zinc-400"
                    title={f.viewport}
                  >
                    {String(f.viewport || '').replace('px', '') || '—'}
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Metric Icon={LinkIcon} value={f.menuLinks ?? 0} label={t('disc.menuLinks')} tone="sky" />
                  <Metric Icon={CursorIcon} value={f.buttons ?? 0} label={t('disc.buttons')} tone="slate" />
                  <Metric Icon={InputIcon} value={f.formInputs ?? 0} label={t('disc.formInputs')} tone="amber" />
                  <Metric Icon={TableIcon} value={f.tableRows ?? 0} label={t('disc.tableRows')} tone="emerald" />
                  <Metric Icon={BracesIcon} value={f.apiResponses ?? 0} label={t('disc.apiResponses')} tone="violet" />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
