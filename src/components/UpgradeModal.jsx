import React, { useEffect, useState } from 'react';
import { XIcon, CheckIcon, SparklesIcon } from './icons.jsx';
import { useI18n } from '../lib/i18n.jsx';

/* NOTE: the VIP email list is intentionally NOT shipped to the client
   (hidden per owner request). Enforcement lives server-side only —
   server.js VIP_EMAILS defaults + the vip_emails SQL table.

   Upgrade / payment modal — opened from the paywall and the trial badge.
   Flow: pick a plan → pay the exact amount (transfer / QRIS) → click
   "Saya Sudah Bayar — Kirim Konfirmasi" → the Worker saves the request
   into the Supabase payments table (status 'pending', unique 8-char
   reference_code) → the green box shows the reference + a WhatsApp quick-
   confirm button. Reopening the modal while still 'pending' shows the
   same reference again — the send button never reappears. */

/* ================================================================
   PAYMENT CONFIG — DATA MILIK OWNER (isi di SATU tempat ini saja):
   • accounts : rekening tujuan transfer (tampil di modal, nominal
                tagihan otomatis mengikuti paket yang dipilih)
   • qris     : tampilkan catatan QRIS
   • adminWa  : nomor WhatsApp admin, format internasional tanpa '+'
                (contoh 62812xxxxxxx) — dipakai tombol konfirmasi cepat
   ================================================================ */
const PAYMENT = {
  accounts: [
    { bank: 'Bank BCA', number: '0000000000', holder: 'a.n. ASAVEGUARD' },
    { bank: 'DANA / GoPay', number: '08xxxxxxxxxx', holder: 'ASAVEGUARD' }
  ],
  qris: true,
  adminWa: '628000000000'
};

/* Paket harga — harga tetap; nominal di kotak pembayaran mengikuti kartu
   yang dipilih. Default: Tahunan (hemat 25%). */
const PLANS = [
  {
    id: 'monthly',
    amount: 100000,
    oldAmount: null,
    nameKey: 'upgrade.plan.monthly',
    priceKey: 'upgrade.plan.monthlyPrice',
    descKey: 'upgrade.plan.monthlyDesc'
  },
  {
    id: 'yearly',
    amount: 900000,
    oldAmount: 1200000,
    nameKey: 'upgrade.plan.yearly',
    priceKey: 'upgrade.plan.yearlyPrice',
    descKey: 'upgrade.plan.yearlyDesc',
    noteKey: 'upgrade.plan.yearlyNote',
    badgeKey: 'upgrade.plan.saveBadge'
  }
];

const formatRp = (n) => `Rp ${new Intl.NumberFormat('id-ID').format(n)}`;

export default function UpgradeModal({ open, onClose }) {
  const { t } = useI18n();
  const [plan, setPlan] = useState('yearly'); // default: Pro Tahunan
  const [payment, setPayment] = useState(null); // pending row from the server
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [needLogin, setNeedLogin] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  /* every open: reset, then ask the server whether this account already has
     a pending request — if yes, show the green box + old reference at once */
  useEffect(() => {
    if (!open) return undefined;
    setPlan('yearly');
    setPayment(null);
    setBusy(false);
    setNeedLogin(false);
    setError(null);
    let alive = true;
    setChecking(true);
    (async () => {
      try {
        const res = await fetch('/api/billing/request', { method: 'GET' });
        const j = await res.json().catch(() => ({}));
        if (!alive) return;
        if (res.status === 401) setNeedLogin(true);
        else if (res.ok && j.payment) setPayment(j.payment);
      } catch {
        /* offline / server hiccup — the modal still works via POST */
      } finally {
        if (alive) setChecking(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open]);

  if (!open) return null;

  const selected = PLANS.find((p) => p.id === plan) || PLANS[1];

  const request = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/billing/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_type: plan })
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setNeedLogin(true);
      } else if (!res.ok) {
        setError(j.error || `HTTP ${res.status}`);
      } else if (j.payment) {
        setPayment(j.payment);
      } else {
        setError('Server returned no payment data.');
      }
    } catch {
      setError('Server not responding.');
    } finally {
      setBusy(false);
    }
  };

  /* WhatsApp quick-confirm — prefilled with the account email, the chosen
     plan and the reference code (spec: admin verifies in one tap) */
  const planName = payment
    ? t((PLANS.find((p) => p.id === payment.plan_type) || {}).nameKey || payment.plan_type)
    : '';
  const waText = payment
    ? [
        'Halo Admin AsaveGuard,',
        '',
        'Saya sudah membayar untuk upgrade akun:',
        `- Email akun: ${payment.email || '-'}`,
        `- Paket: ${planName}`,
        `- Nominal: ${formatRp(payment.amount)}`,
        `- Kode referensi: ${payment.reference_code}`,
        '',
        'Mohon aktivasi akun saya. Terima kasih!'
      ].join('\n')
    : '';
  const waHref = `https://wa.me/${PAYMENT.adminWa}?text=${encodeURIComponent(waText)}`;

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

          {/* VIP emails — hidden per owner request (list lives server-side only) */}

          {/* payment */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
            <p className="text-[12px] font-bold text-zinc-700 dark:text-zinc-200">{t('upgrade.price')}</p>
            <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-zinc-400">{t('upgrade.priceDesc')}</p>

            {/* ---- plan selector (selectable cards) ---- */}
            <p className="mt-3 text-[11px] font-extrabold uppercase tracking-[0.14em] text-slate-400 dark:text-zinc-500">
              {t('upgrade.plansTitle')}
            </p>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t('upgrade.plansTitle')}>
              {PLANS.map((p) => {
                const active = plan === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    ariaChecked={active}
                    onClick={() => setPlan(p.id)}
                    className={`relative rounded-xl border px-3 py-3 text-left transition-all active:scale-[0.98] ${
                      active
                        ? 'border-sky-500 bg-sky-500/10 ring-2 ring-sky-500/40 dark:border-sky-400 dark:bg-sky-500/10'
                        : 'border-slate-200 bg-white hover:border-sky-400/60 dark:border-white/10 dark:bg-white/[0.04] dark:hover:border-sky-400/50'
                    }`}
                  >
                    {p.badgeKey && (
                      <span className="absolute -top-2 right-2 rounded-full bg-gradient-to-r from-emerald-500 to-emerald-600 px-2 py-[2px] text-[9px] font-extrabold uppercase tracking-wide text-white shadow-glow-sm">
                        {t(p.badgeKey)}
                      </span>
                    )}
                    <span className="flex items-center gap-1.5 text-[12.5px] font-extrabold text-zinc-800 dark:text-zinc-100">
                      {active && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-sky-500" />}
                      {t(p.nameKey)}
                    </span>
                    <span className="mt-1 flex items-baseline gap-1.5">
                      <span className="text-[15px] font-extrabold text-sky-600 dark:text-sky-300">{t(p.priceKey)}</span>
                      {p.oldAmount && (
                        <span className="text-[10.5px] font-semibold text-slate-400 line-through dark:text-zinc-500">
                          {formatRp(p.oldAmount)}
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block text-[10.5px] leading-snug text-slate-500 dark:text-zinc-400">{t(p.descKey)}</span>
                    {p.noteKey && (
                      <span className="mt-0.5 block text-[10px] font-bold text-emerald-600 dark:text-emerald-400">{t(p.noteKey)}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* ---- payment details — amount follows the selected card ---- */}
            <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-bold text-zinc-700 dark:text-zinc-200">{t('upgrade.pay.total')}</span>
                <span className="text-[16px] font-extrabold text-zinc-900 dark:text-white">{formatRp(selected.amount)}</span>
              </div>
              <p className="mt-2 text-[11px] font-semibold text-slate-500 dark:text-zinc-400">{t('upgrade.pay.accounts')}</p>
              <ul className="mt-1 space-y-1">
                {PAYMENT.accounts.map((a) => (
                  <li key={`${a.bank}-${a.number}`} className="flex items-baseline justify-between gap-2 text-[11px]">
                    <span className="font-bold text-zinc-700 dark:text-zinc-200">{a.bank}</span>
                    <span className="text-right">
                      <span className="font-mono font-bold tracking-wide text-zinc-800 dark:text-zinc-100">{a.number}</span>
                      <span className="block text-[9.5px] text-slate-400 dark:text-zinc-500">{a.holder}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {PAYMENT.qris && (
                <p className="mt-1.5 text-[10.5px] font-medium leading-snug text-slate-500 dark:text-zinc-400">{t('upgrade.pay.qris')}</p>
              )}
            </div>

            {/* ---- action area ---- */}
            {!payment ? (
              <button
                type="button"
                onClick={request}
                disabled={busy || checking}
                className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-sky-600 text-[13px] font-bold text-white shadow-glow transition-all hover:brightness-105 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy ? t('upgrade.sending') : t('upgrade.confirmBtn')}
              </button>
            ) : (
              <div className="animate-fade-up mt-3 space-y-2">
                <p className="rounded-lg bg-emerald-500/15 px-3 py-2.5 text-[12px] font-semibold leading-snug text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-300">
                  {t('upgrade.requested')}{' '}
                  <span className="font-mono text-[13px] font-extrabold tracking-[0.18em]">{payment.reference_code}</span>
                </p>
                <p className="text-[11px] leading-snug text-slate-500 dark:text-zinc-400">{t('upgrade.pendingHint')}</p>
                <a
                  href={waHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-green-500 to-emerald-600 text-[12.5px] font-bold text-white shadow-glow-sm transition-all hover:brightness-105 active:scale-[0.98]"
                >
                  <svg viewBox="0 0 24 24" fill="currentColor" className="h-4 w-4" aria-hidden="true">
                    <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.92 9.92 0 0 0 4.79 1.22h.01c5.46 0 9.9-4.45 9.9-9.91A9.85 9.85 0 0 0 12.04 2m0 1.67a8.19 8.19 0 0 1 8.19 8.24c0 4.54-3.67 8.24-8.19 8.24a8.23 8.23 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.19 8.19 0 0 1-1.26-4.38c0-4.54 3.68-8.24 8.24-8.24m-3.5 3.19c-.16 0-.43.06-.66.31-.23.25-.87.85-.87 2.07s.89 2.4 1.01 2.56c.13.16 1.75 2.67 4.23 3.73 2.06.88 2.48.7 2.93.66.45-.04 1.45-.59 1.65-1.17.2-.57.2-1.07.14-1.17-.06-.1-.23-.16-.48-.29-.25-.12-1.45-.72-1.67-.8-.23-.08-.39-.12-.56.13-.17.25-.65.82-.8.99-.14.16-.29.18-.54.06-.25-.13-1.06-.39-2.02-1.24a7.6 7.6 0 0 1-1.4-1.74c-.14-.25-.02-.39.11-.52.11-.11.25-.29.37-.43.13-.15.17-.25.25-.41.08-.17.04-.31-.02-.44-.06-.12-.56-1.35-.77-1.85-.2-.48-.41-.42-.56-.43-.14-.01-.31-.01-.48-.01" />
                  </svg>
                  {t('upgrade.waBtn')}
                </a>
              </div>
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
