import React, { useEffect, useState } from 'react';
import { XIcon, CopyIcon, CheckIcon } from './icons.jsx';
import { TYPE_LABEL, fmtClock, copyText } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  Screenshot preview modal — always dark for maximum contrast.       */
/* ------------------------------------------------------------------ */

export default function Lightbox({ issue, onClose }) {
  const [copied, setCopied] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose]);

  const copy = async () => {
    await copyText(issue.fixPrompt || `${issue.title}\n${issue.detail || ''}\nURL: ${issue.url}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className="animate-fade-up fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 backdrop-blur-sm sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Screenshot issue ${issue.id}`}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-charcoal-850 shadow-glass"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3 border-b border-white/[0.08] px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wider ${
                issue.severity === 'critical' ? 'bg-rose-500/15 text-rose-400' : 'bg-amber-500/15 text-amber-400'
              }`}
            >
              {issue.severity === 'critical' ? t('bug.critical') : t('bug.warning')}
            </span>
            <span className="truncate text-[13px] font-semibold text-zinc-100">{issue.title}</span>
          </div>
          <button
            className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-charcoal-700 hover:text-white"
            onClick={onClose}
            aria-label="Close"
          >
            <XIcon className="h-5 w-5" />
          </button>
        </header>

        <div className="scrollbar-thin flex-1 overflow-y-auto bg-charcoal-950">
          {/* Workers edition embeds evidence as a data URL (screenshotData);
              the Node.js edition references files under /screenshots. */}
          {issue.screenshotData || issue.screenshot ? (
            <img
              src={issue.screenshotData || `/screenshots/${issue.screenshot}`}
              alt={`Screenshot bug: ${issue.title}`}
              className="mx-auto max-h-[62vh] w-auto max-w-full object-contain"
            />
          ) : (
            <div className="flex h-40 items-center justify-center text-sm text-zinc-500">
              {t('lb.noShot')}
            </div>
          )}
        </div>

        <footer className="space-y-2.5 border-t border-white/[0.08] px-4 py-3">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="rounded-md bg-charcoal-700 px-1.5 py-0.5 font-semibold text-zinc-300">
              {TYPE_LABEL[issue.type] || issue.type}
            </span>
            <span className="rounded-md bg-charcoal-700 px-1.5 py-0.5 font-semibold text-zinc-300">
              {issue.viewport}
            </span>
            <span className="rounded-md bg-charcoal-700 px-1.5 py-0.5 font-semibold text-zinc-300">
              {fmtClock(issue.ts)}
            </span>
            <code className="min-w-0 max-w-full truncate rounded-md bg-charcoal-700 px-1.5 py-0.5 font-mono text-zinc-400">
              {issue.url}
            </code>
          </div>
          {issue.detail && (
            <p className="max-h-24 overflow-y-auto text-[12px] leading-relaxed text-zinc-400">{issue.detail}</p>
          )}
          <button
            onClick={copy}
            className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold transition-all active:scale-[0.98] ${
              copied
                ? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/40'
                : 'bg-gradient-to-r from-amber-500 to-orange-600 text-white shadow-glow-sm hover:brightness-110'
            }`}
          >
            {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
            {copied ? t('bug.copied') : t('bug.copyPrompt')}
          </button>
        </footer>
      </div>
    </div>
  );
}
