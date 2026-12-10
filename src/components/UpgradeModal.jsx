import React, { useEffect, useState } from 'react';
import { XIcon, CheckIcon, SparklesIcon } from './icons.jsx';
import { useI18n } from '../lib/i18n.jsx';

/* VIP emails — kept in one place here AND in server defaults + the
   vip_emails SQL table; the server is the source of truth for enforcement. */
export const VIP_EMAILS = [
  'payshermann12@gmail.com',
  'payshermann26@gmail.com',
  'pay.shermann.ps@gmail.com',
  'orcap180@gmail.com'
];

/* Upgrade / payment modal — opened from the paywall and the trial badge.
   The actual payment method is confirmed offline with the admin; this modal
   records the request server-side (POST /api/billing/request → payments). */
export default function UpgradeModal({ open, onClose }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [ref, setRef] = useState(null);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const request = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/billing/request', { method: 'POST' });
      const j = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setNeedLogin(true);
      } else if (!res.ok) {
        setError(j.error || `HTTP ${res.status}`);
      } else {
        setRef(j.payment && j.payment.id ? String(j.payment.id).slice(0, 8).toUpperCase() : 'OK');
      }
    } catch {
      setError('Server not responding.');
    } finally {
      setBusy(false);
    }
  };

  const perk = (k) => (
    <li key={k} className="flex items-start gap-2.5">
      <span className="mt-0.5 flex h-4.5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15">
        <CheckIcon className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
      </span>
      <span className="text-[12.5px] leading-relaxed text-slate-600 dark:text-zinc-300">{t(k)}</span>
    </li>
  );

  return (
    <div
      className="animate-fade-up fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="max-h-[92vh] w-full max-w-[480px] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-charcoal-850"
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="relative bg-gradient-to-br from-amber-500/15 via-sky-500/10 to-transparent px-6 py-6 text-center">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="absolute right-3 top-3 rounded-lg p-1.5 text-slate-400 transition-colors hover:text-slate-600 dark:hover:text-zinc-200"
          >
            <XIcon className="h-4 w-4" />
          </button>
          <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-amber-400 to-sky-500 text-white shadow-glow-sm">
            <SparklesIcon className="h-6 w-6" />
          </span>
          <h2 className="mt-3 text-[17px] font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50">{t('upgrade.title')}</h2>
          <p className="mx-auto mt-1 max-w-[360px] text-[12.5px] leading-relaxed text-slate-500 dark:text-zinc-400">{t('upgrade.desc')}</p>
        </div>

        <div className="space-y-5 px-6 py-5">
          {/* perks */}
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-slate-400 dark:text-zinc-500">
              {t('upgrade.perksTitle')}
            </p>
            <ul className="mt-2.5 space-y-2">
              {perk('upgrade.perk1')}
              {perk('upgrade.perk2')}
              {perk('upgrade.perk3')}
              {perk('upgrade.perk4')}
            </ul>
          </div>

          {/* VIP emails */}
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
            <p className="text-[12px] font-bold text-emerald-700 dark:text-emerald-300">{t('upgrade.vipNote')}</p>
            <ul className="mt-1.5 space-y-0.5">
              {VIP_EMAILS.map((e) => (
                <li key={e} className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  ✦ {e}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-[11px] text-emerald-700/80 dark:text-emerald-400/80">
              {t('trial.plan.vip')} — login pakai email ini lewat Google/GitHub.
            </p>
          </div>

          {/* payment */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
            <p className="text-[12px] font-bold text-zinc-700 dark:text-zinc-200">{t('upgrade.price')}</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-zinc-400">{t('upgrade.priceDesc')}</p>
            {ref ? (
              <p className="animate-fade-up mt-3 rounded-lg bg-emerald-500/15 px-3 py-2 text-[12px] font-semibold leading-snug text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300">
                {t('upgrade.requested')} <span className="font-mono">{ref}</span>
              </p>
            ) : (
              <button
                type="button"
                onClick={request}
                disabled={busy}
                className="mt-3 flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-600 text-[13px] font-bold text-white shadow-glow transition-all hover:brightness-105 active:scale-[0.98] disabled:opacity-60"
              >
                {busy ? '…' : t('upgrade.requestBtn')}
              </button>
            )}
            {needLogin && (
              <p className="animate-fade-up mt-2.5 flex flex-wrap items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-[12px] font-semibold text-amber-700 ring-1 ring-amber-500/30 dark:text-amber-400">
                {t('upgrade.needLogin')}
                <a href="/login" className="inline-flex items-center rounded-lg bg-sky-500 px-2.5 py-1 text-[11px] font-bold text-white hover:brightness-105">
                  {t('trial.loginCta')}
                </a>
              </p>
            )}
            {error && <p className="mt-2 text-[11.5px] font-semibold text-rose-600 dark:text-rose-400">{error}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
