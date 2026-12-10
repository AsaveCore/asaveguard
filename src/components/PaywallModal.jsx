import React, { useEffect } from 'react';
import { XIcon, ShieldIcon, SparklesIcon } from './icons.jsx';
import { useI18n } from '../lib/i18n.jsx';

/* Paywall — shown when POST /api/start answers 402 TRIAL_EXHAUSTED.
   Points the visitor to sign-in (Google/GitHub/credentials) and to the
   upgrade options; can be dismissed. */
export default function PaywallModal({ open, used, limit, onClose, onUpgrade }) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="animate-fade-up fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
      <div className="w-full max-w-[440px] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-charcoal-850">
        {/* header */}
        <div className="relative overflow-hidden bg-gradient-to-br from-amber-500/15 via-sky-500/10 to-transparent px-6 py-6 text-center">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
          >
            <XIcon className="h-4 w-4" />
          </button>
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-orange-500 text-white shadow-glow-sm">
            <ShieldIcon className="h-6 w-6" />
          </span>
          <h2 className="mt-3 text-[17px] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">{t('paywall.title')}</h2>
          <p className="mx-auto mt-1 font-mono text-[11px] font-bold text-amber-600 dark:text-amber-400">
            {used}/{limit}
          </p>
        </div>

        {/* body */}
        <div className="px-6 pb-6 pt-1">
          <p className="text-center text-[13px] leading-relaxed text-slate-600 dark:text-zinc-400">
            {t('paywall.desc', { n: limit })}
          </p>
          <div className="mt-5 space-y-2.5">
            <button
              type="button"
              onClick={onUpgrade}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-[14px] font-bold text-white shadow-glow transition-all hover:brightness-105 active:scale-[0.98]"
            >
              <SparklesIcon className="h-4 w-4" />
              {t('paywall.upgrade')}
            </button>
            <a
              href="/login"
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/10 text-[14px] font-bold text-sky-600 transition-all hover:bg-sky-500/20 active:scale-[0.98] dark:text-sky-400"
            >
              {t('paywall.signIn')}
            </a>
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-full rounded-xl text-[12px] font-semibold text-slate-500 transition-colors hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200"
            >
              {t('paywall.later')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
