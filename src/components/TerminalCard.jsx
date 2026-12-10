import React, { useEffect, useRef, useState } from 'react';
import { CopyIcon, CheckIcon } from './icons.jsx';
import { fmtClock, LOG_STYLES, copyText } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  ">_ LIVE EXECUTION STREAM" — high-contrast developer terminal.     */
/*  Stays dark in BOTH themes for maximum readability.                 */
/* ------------------------------------------------------------------ */

export default function TerminalCard({ logs, running, onClear }) {
  const bodyRef = useRef(null);
  const [stick, setStick] = useState(true);
  const [copied, setCopied] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    if (stick && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [logs, stick]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    const isBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 30;
    stickRefSync(isBottom);
  };
  const stickRefSync = (v) => setStick(v);

  const copyAll = async () => {
    const text = logs
      .map((l) => `[${fmtClock(l.ts)}] ${(LOG_STYLES[l.level] || LOG_STYLES.info).label} ${l.msg}`)
      .join('\n');
    await copyText(text || '(empty log)');
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <section
      className="card animate-slide-in overflow-hidden"
      style={{ animationDelay: '110ms' }}
      aria-label="Live execution stream"
    >
      <header className="flex items-center gap-2.5 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
        <span className="truncate font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-zinc-600 dark:text-zinc-400">
          {t('term.title')}
        </span>
        {running && (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider text-emerald-600 ring-1 ring-emerald-500/30 dark:text-emerald-400">
            <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-emerald-500" />
            {t('term.live')}
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-[10px] tabular-nums text-slate-400 dark:text-zinc-500">{logs.length}</span>
          <button
            type="button"
            onClick={copyAll}
            disabled={!logs.length}
            title={t('term.copyAll')}
            aria-label={t('term.copyAll')}
            className={`rounded-lg p-1.5 transition-colors disabled:opacity-40 ${
              copied
                ? 'text-emerald-500'
                : 'text-slate-400 hover:bg-slate-200/60 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-zinc-200'
            }`}
          >
            {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onClear}
            className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-400 transition-colors hover:bg-slate-200/60 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-zinc-200"
          >
            {t('term.clear')}
          </button>
        </div>
      </header>

      <div
        ref={bodyRef}
        onScroll={onScroll}
        className="terminal-body h-[280px] overflow-y-auto overflow-x-hidden bg-charcoal-950 px-3 py-3 font-mono text-[11.5px] leading-relaxed lg:h-[360px]"
      >
        {logs.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="text-zinc-600">{t('term.awaiting')}</p>
            <p className="text-zinc-700">
              {t('term.fillUrl')} <span className="text-amber-500/90">{t('term.startTest')}</span>
            </p>
          </div>
        )}
        {logs.map((l) => {
          const st = LOG_STYLES[l.level] || LOG_STYLES.info;
          return (
            <div key={l.id} className="animate-fade-up flex gap-2 py-[1px]">
              <span className="shrink-0 select-none text-zinc-600">{fmtClock(l.ts)}</span>
              <span
                className={`shrink-0 select-none rounded px-1 text-[9px] font-bold leading-[16px] ${st.badge}`}
              >
                {st.label}
              </span>
              <span className={`min-w-0 break-words ${st.text}`}>{l.msg}</span>
            </div>
          );
        })}
        {running && (
          <div className="mt-1 flex items-center gap-2 text-emerald-500">
            <span className="select-none text-zinc-600">$</span>
            <span className="inline-block h-3.5 w-2 animate-blink bg-emerald-500/80" />
          </div>
        )}
      </div>
    </section>
  );
}
