import React, { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n.jsx';
import { XIcon, TrashIcon } from './icons.jsx';

/* ------------------------------------------------------------------ */
/*  Usage History panel — the signed-in user's own activity log.       */
/*  Data comes from GET /api/account/logs: the Worker scopes every     */
/*  query to the session user, so entries can never leak across        */
/*  accounts. Retention is a rolling 30-day window (auto-delete).      */
/* ------------------------------------------------------------------ */

/* visual tone per action family */
const TONE = {
  'login.password': 'emerald',
  'login.google': 'emerald',
  'login.github': 'emerald',
  logout: 'slate',
  'scan.start': 'sky',
  'scan.blocked': 'rose',
  'avatar.update': 'amber',
  'billing.request': 'violet',
  'device.claim': 'sky',
  'device.denied': 'rose'
};

const DOT = {
  emerald: 'bg-emerald-500',
  slate: 'bg-slate-400 dark:bg-zinc-500',
  sky: 'bg-sky-500',
  rose: 'bg-rose-500',
  amber: 'bg-amber-500',
  violet: 'bg-violet-500'
};

function relTime(ts, lang) {
  const diff = Date.now() - ts;
  const m = Math.round(diff / 60000);
  if (m < 1) return lang === 'id' ? 'baru saja' : 'just now';
  if (m < 60) return lang === 'id' ? `${m} mnt lalu` : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return lang === 'id' ? `${h} jam lalu` : `${h} h ago`;
  const d = Math.round(h / 24);
  return lang === 'id' ? `${d} hr lalu` : `${d} d ago`;
}

function actLabel(e, t) {
  const key = `hist.act.${e.a || ''}`;
  const label = t(key);
  return label === key ? t('hist.act.unknown') : label;
}

export default function RiwayatPanel({ open, onClose }) {
  const { t, lang } = useI18n();
  const [logs, setLogs] = useState(null); // null = loading
  const [retentionDays, setRetentionDays] = useState(30);
  const [persistent, setPersistent] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/account/logs');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      setLogs(Array.isArray(j.logs) ? j.logs : []);
      setRetentionDays(j.retentionDays || 30);
      setPersistent(j.persistent !== false);
    } catch {
      setError(true);
      setLogs([]);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const fmtTs = (ts) =>
    new Date(ts).toLocaleString(lang === 'id' ? 'id-ID' : 'en-US', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/45 p-3 backdrop-blur-sm dark:bg-black/60"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={t('hist.title')}
    >
      <div
        className="animate-fade-up flex max-h-[85vh] w-full max-w-[440px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl dark:border-white/10 dark:bg-charcoal-800 dark:shadow-glass"
        onClick={(e) => e.stopPropagation()}
      >
        {/* header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 px-4 py-3.5 dark:border-white/[0.06]">
          <div className="min-w-0">
            <h3 className="truncate text-[14px] font-bold text-zinc-800 dark:text-zinc-100">{t('hist.title')}</h3>
            <p className="mt-0.5 text-[10.5px] font-medium leading-snug text-slate-500 dark:text-zinc-500">
              {t('hist.subtitle', { days: retentionDays })}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={load}
              disabled={busy}
              title={t('common.refresh')}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-sky-600 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-sky-400"
            >
              <svg viewBox="0 0 24 24" className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <path d="M21 3v6h-6" />
              </svg>
            </button>
            <button
              type="button"
              onClick={onClose}
              title={t('common.close')}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-rose-500 dark:text-zinc-400 dark:hover:bg-white/[0.06] dark:hover:text-rose-400"
            >
              <XIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* list */}
        <div className="min-h-[120px] flex-1 overflow-y-auto px-2 py-2">
          {logs === null && (
            <div className="flex h-full items-center justify-center py-10">
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-white/15 dark:border-t-sky-500" />
            </div>
          )}

          {logs !== null && logs.length === 0 && (
            <p className="px-4 py-10 text-center text-[12px] font-medium text-slate-400 dark:text-zinc-500">
              {error ? t('hist.unavailable') : t('hist.empty')}
            </p>
          )}

          {logs !== null &&
            logs.map((e, i) => {
              const tone = TONE[e.a] || 'slate';
              return (
                <div
                  key={`${e.t}-${i}`}
                  className="flex items-start gap-2.5 rounded-xl px-3 py-2.5 transition-colors hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                >
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[tone]}`} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[12.5px] font-semibold text-zinc-700 dark:text-zinc-200">
                      {actLabel(e, t)}
                    </p>
                    {e.d && (
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-slate-400 dark:text-zinc-500" title={e.d}>
                        {e.d}
                      </p>
                    )}
                    <p className="mt-0.5 text-[10px] font-medium text-slate-400 dark:text-zinc-600">
                      {fmtTs(e.t)} · {relTime(e.t, lang)}
                    </p>
                  </div>
                </div>
              );
            })}
        </div>

        {/* footer note */}
        <div className="flex items-center gap-2 border-t border-slate-200/80 px-4 py-2.5 dark:border-white/[0.06]">
          <TrashIcon className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-zinc-600" />
          <p className="text-[10px] font-medium leading-snug text-slate-400 dark:text-zinc-600">
            {persistent
              ? t('hist.subtitle', { days: retentionDays })
              : t('hist.unavailable')}
          </p>
        </div>
      </div>
    </div>
  );
}
