import React, { useEffect } from 'react';
import { ShieldIcon } from './icons.jsx';
import { useI18n } from '../lib/i18n.jsx';

/* ================================================================
   Security Compliance Shield — dark cybersecurity alert (EN | ID).
   Shown when a target hits the forbidden list (instant frontend
   pre-check, or the Worker's authoritative 403 FORBIDDEN_TARGET).
   "Change Target URL" closes the alert and refocuses the URL field.
   ================================================================ */
export default function SecurityShieldModal({ shield, onClose }) {
  const { t } = useI18n();

  useEffect(() => {
    if (!shield) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shield, onClose]);

  const changeTarget = () => {
    onClose();
    /* wait for the modal to unmount, then bring the cursor back to the
       target URL input (spec: langsung mengarahkan kursor ke kolom URL) */
    window.setTimeout(() => {
      const el = document.getElementById('target-url-input');
      if (el) {
        el.focus();
        el.select();
      }
    }, 80);
  };

  if (!shield) return null;

  return (
    <div
      className="animate-fade-up fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="alertdialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-[440px] overflow-hidden rounded-2xl border border-rose-500/40 bg-slate-950 shadow-2xl ring-1 ring-rose-500/25"
        onClick={(e) => e.stopPropagation()}
      >
        {/* header — red alert band */}
        <div className="relative border-b border-rose-500/25 bg-gradient-to-br from-rose-950/80 via-slate-950 to-slate-950 px-6 py-6 text-center">
          <span className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-rose-500/70 to-transparent" />
          <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-500/15 ring-1 ring-rose-500/40 shadow-glow-rose">
            <ShieldIcon className="h-8 w-8 text-rose-400" />
          </span>
          <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-rose-500/15 px-3 py-1 font-mono text-[9.5px] font-extrabold uppercase tracking-[0.18em] text-rose-300 ring-1 ring-rose-500/40">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-rose-400" aria-hidden="true" />
            Security Policy Violation
          </span>
          <h2 className="mt-2.5 text-[15px] font-extrabold uppercase leading-snug tracking-wide text-white">
            {t('shield.title')}
          </h2>
        </div>

        {/* body */}
        <div className="space-y-3 px-6 py-5">
          <p className="text-[12.5px] leading-relaxed text-amber-100/80">{t('shield.body')}</p>
          <p className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] font-semibold leading-snug text-amber-200">
            <span aria-hidden="true">→</span>
            {t('shield.action')}
          </p>
          {shield.target && (
            <p className="rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-[11px] leading-snug text-slate-400">
              <span className="font-bold uppercase tracking-wider text-slate-500">{t('shield.targetLabel')}:</span>{' '}
              <span className="break-all font-mono text-rose-300">{shield.target}</span>
              {shield.match ? <span className="block pt-0.5 font-mono text-[10px] text-slate-500">[{shield.type}: {shield.match}]</span> : null}
            </p>
          )}
        </div>

        {/* action — back to the URL field */}
        <div className="px-6 pb-6">
          <button
            type="button"
            onClick={changeTarget}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-amber-600 text-[13px] font-bold text-white shadow-glow-rose transition-all hover:brightness-110 active:scale-[0.98]"
          >
            {t('shield.changeUrl')}
          </button>
        </div>
      </div>
    </div>
  );
}
