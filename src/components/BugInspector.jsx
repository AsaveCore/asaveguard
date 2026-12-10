import React, { useMemo, useState } from 'react';
import { CopyIcon, CheckIcon, WarnIcon, OctagonIcon, ChevronIcon } from './icons.jsx';
import { TYPE_LABEL, fmtClock, copyText } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  "Findings & Quick Fixes (Bug Inspector)"                           */
/*  Collapsible accordion cards + severity badges + screenshot modal   */
/*  + 1-click "Copy AI Fix Prompt".                                    */
/* ------------------------------------------------------------------ */

const FILTERS = [
  { id: 'all', key: 'bug.all' },
  { id: 'critical', key: 'bug.critical' },
  { id: 'warning', key: 'bug.warning' }
];

function SeverityBadge({ severity }) {
  const { t } = useI18n();
  const critical = severity === 'critical';
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider ring-1 ${
        critical
          ? 'bg-rose-500/15 text-rose-600 ring-rose-500/40 dark:text-rose-400'
          : 'bg-amber-500/15 text-amber-600 ring-amber-500/40 dark:text-amber-400'
      }`}
    >
      {critical ? <OctagonIcon className="h-3 w-3" /> : <WarnIcon className="h-3 w-3" />}
      {critical ? t('bug.critical') : t('bug.warning')}
    </span>
  );
}

function IssueAccordion({ issue, open, onToggle, onOpenScreenshot, index }) {
  const [copied, setCopied] = useState(false);
  const { t } = useI18n();
  const critical = issue.severity === 'critical';

  const copy = async () => {
    const text = issue.fixPrompt || `${issue.title}\n${issue.detail}\nURL: ${issue.url}`;
    await copyText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <article
      className={`animate-fade-up overflow-hidden rounded-xl border bg-slate-50/60 dark:bg-white/[0.03] ${
        critical
          ? 'border-slate-200 border-l-[3px] border-l-rose-500 dark:border-white/10 dark:border-l-rose-500'
          : 'border-slate-200 border-l-[3px] border-l-amber-500 dark:border-white/10 dark:border-l-amber-500'
      }`}
      style={{ animationDelay: `${Math.min(index, 6) * 50}ms` }}
    >
      {/* accordion header */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-slate-100/60 dark:hover:bg-white/[0.04]"
      >
        <SeverityBadge severity={issue.severity} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-zinc-800 dark:text-zinc-100" title={issue.title}>
          {issue.title}
        </span>
        <span className="hidden shrink-0 font-mono text-[10px] text-slate-400 dark:text-zinc-500 sm:block">
          #{issue.id} · {fmtClock(issue.ts)}
        </span>
        <ChevronIcon
          className={`h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 dark:text-zinc-500 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* accordion body */}
      {open && (
        <div className="animate-fade-up border-t border-slate-200/70 px-3.5 py-3 dark:border-white/[0.06]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-md bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-charcoal-700 dark:text-zinc-300">
              {TYPE_LABEL[issue.type] || issue.type}
            </span>
            <span className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-600 dark:text-sky-400">
              {issue.viewport}
            </span>
            <code
              className="min-w-0 max-w-full truncate rounded-md bg-slate-200/70 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-charcoal-700 dark:text-zinc-400"
              title={issue.url}
            >
              {issue.url}
            </code>
          </div>

          {issue.detail && (
            <p className="mt-2 break-words text-[11.5px] leading-relaxed text-slate-600 dark:text-zinc-400">
              {issue.detail}
            </p>
          )}

          {/* Workers edition embeds evidence as a data URL (screenshotData);
              the Node.js edition references files under /screenshots. */}
          {(issue.screenshotData || issue.screenshot) && (
            <button
              type="button"
              className="group relative mt-2.5 block w-full overflow-hidden rounded-lg border border-slate-200 dark:border-white/10"
              onClick={() => onOpenScreenshot(issue)}
              aria-label="Open screenshot"
            >
              <img
                src={issue.screenshotData || `/screenshots/${issue.screenshot}`}
                alt={`Screenshot bug: ${issue.title}`}
                className="h-36 w-full object-cover object-top transition-transform duration-200 group-hover:scale-[1.03] sm:h-40"
                loading="lazy"
              />
              <span className="absolute bottom-1.5 right-1.5 rounded-md bg-black/60 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur">
                {t('bug.enlarge')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={copy}
            className={`mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-[11.5px] font-semibold transition-all active:scale-[0.98] ${
              copied
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'border-sky-500/40 bg-sky-500/10 text-sky-600 hover:bg-sky-500/20 dark:text-sky-400'
            }`}
          >
            {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
            {copied ? t('bug.copied') : t('bug.copyPrompt')}
          </button>
        </div>
      )}
    </article>
  );
}

export default function BugInspector({ issues, onOpenScreenshot }) {
  const [filter, setFilter] = useState('all');
  const [openIds, setOpenIds] = useState(() => new Set());
  const { t } = useI18n();

  const counts = useMemo(
    () => ({
      all: issues.length,
      critical: issues.filter((i) => i.severity === 'critical').length,
      warning: issues.filter((i) => i.severity === 'warning').length
    }),
    [issues]
  );

  const filtered = useMemo(
    () => (filter === 'all' ? issues : issues.filter((i) => i.severity === filter)),
    [issues, filter]
  );

  const toggle = (id) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section
      className="card animate-slide-in p-4 sm:p-5"
      style={{ animationDelay: '280ms' }}
      aria-label="Bug inspector"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
          {t('bug.title')}
        </h2>
        <span className="rounded-full border border-slate-200 bg-slate-100/80 px-2 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-400">
          {t('bug.badge')}
        </span>
        <span className="ml-auto text-[11px] font-medium text-slate-500 dark:text-zinc-500">
          {counts.all} {t('bug.issues')}
        </span>
      </div>

      {/* filter pills — horizontally scrollable on mobile */}
      <div className="scrollbar-thin -mx-1 mt-3 flex gap-2 overflow-x-auto px-1 pb-1">
        {FILTERS.map((f) => {
          const active = filter === f.id;
          const n = counts[f.id];
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`pill ${
                active
                  ? f.id === 'critical'
                    ? 'border-rose-500 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                    : f.id === 'warning'
                      ? 'border-amber-500 bg-amber-500/10 text-amber-600 dark:text-amber-400'
                      : 'border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-400'
              }`}
            >
              {t(f.key)} <span className="ml-0.5 font-bold">({n})</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 space-y-3">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 py-10 text-center dark:border-white/10">
            <ShieldNoBug />
            <p className="text-[13px] font-medium text-slate-600 dark:text-zinc-400">
              {issues.length === 0 ? t('bug.noneYet') : t('bug.noneFilter')}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-600">
              {issues.length === 0 ? t('bug.runFirst') : t('bug.tryFilter')}
            </p>
          </div>
        ) : (
          filtered.map((issue, i) => (
            <IssueAccordion
              key={issue.id}
              issue={issue}
              index={i}
              open={openIds.has(issue.id)}
              onToggle={() => toggle(issue.id)}
              onOpenScreenshot={onOpenScreenshot}
            />
          ))
        )}
      </div>
    </section>
  );
}

function ShieldNoBug() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      className="h-8 w-8 text-emerald-500/70"
    >
      <path d="M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3z" />
      <path d="M9 12l2 2 4-4" />
    </svg>
  );
}
