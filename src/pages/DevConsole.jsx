import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, LangToggle } from '../lib/i18n.jsx';
import { navigate, loadTheme, applyTheme } from '../lib/router.js';
import { loadLS } from '../lib/util.js';
import { GearIcon, SunIcon, MoonIcon, ShieldIcon, SparklesIcon, DatabaseIcon, RadarIcon, LogoutIcon } from '../components/icons.jsx';
import logoAsav from '../assets/logo-asav.png';

/* ==================================================================== */
/*  Dev & Admin Console (/dev) — Strict Admin Guard                      */
/*                                                                        */
/*  Internal administration for AsaveGuard:                               */
/*    • 4 metric cards  — Total Users · Active PRO · Pending Payments ·   */
/*                        Total Scans Run                                 */
/*    • Tab 1 — Payment Confirmations: payments table + Approve Pro       */
/*               (Worker /api/dev/approve-payment, service_role RPC)      */
/*    • Tab 2 — All Users: Free vs PRO badges, quota, expiry,             */
/*               All|Pro Only|Free Only filter + email search             */
/*    • Tab 3 — Security Audit Logs: 50 latest scan_audit_logs rows       */
/*    • Tab 4 — Settings: moved here from the dashboard gear              */
/*                                                                        */
/*  Access: the Worker redirects anonymous visitors to /login and any     */
/*  signed-in non-admin back to the main page (/) — this page re-checks   */
/*  the same rule client-side via /api/auth/check.                        */
/* ==================================================================== */

/* ---------- small helpers ---------- */

function fmtDateTime(iso, lang) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function fmtDay(iso, lang) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

const fmtRp = (n) => `Rp ${Number(n || 0).toLocaleString('id-ID')}`;

async function fetchJson(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error || `HTTP ${r.status}`);
    e.status = r.status;
    throw e;
  }
  return j;
}

/* ---------- metric card ---------- */

function MetricCard({ label, value, tone, Icon, pulse }) {
  const tones = {
    sky: 'from-sky-500/10 text-sky-600 dark:text-sky-400 ring-sky-500/25',
    amber: 'from-amber-500/10 text-amber-600 dark:text-amber-400 ring-amber-500/25',
    emerald: 'from-emerald-500/10 text-emerald-600 dark:text-emerald-400 ring-emerald-500/25',
    violet: 'from-violet-500/10 text-violet-600 dark:text-violet-400 ring-violet-500/25'
  };
  const tn = tones[tone] || tones.sky;
  return (
    <div className="card relative overflow-hidden px-4 py-3.5">
      <div aria-hidden="true" className={`pointer-events-none absolute -right-6 -top-6 h-24 w-24 rounded-full bg-gradient-to-br ${tn.split(' ')[0]} to-transparent`} />
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400">{label}</p>
        <span className={`flex h-7 w-7 items-center justify-center rounded-lg ring-1 ${tn.split(' ')[2]}`}>
          <Icon className={`h-3.5 w-3.5 ${tn.split(' ')[1]} ${tn.split(' ')[2]}`} />
        </span>
      </div>
      <p
        className={`mt-1.5 font-mono text-[26px] font-extrabold leading-none text-zinc-800 dark:text-zinc-100 ${
          pulse ? 'animate-pulse' : ''
        }`}
      >
        {value}
      </p>
    </div>
  );
}

/* ---------- plan / status badges ---------- */

function UserBadge({ user }) {
  const { t } = useI18n();
  if (user.pro || user.plan === 'vip' || user.plan === 'paid') {
    const vip = user.plan === 'vip';
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-extrabold uppercase tracking-wide ring-1 ${
          vip
            ? 'bg-violet-500/10 text-violet-600 ring-violet-500/30 dark:text-violet-300'
            : 'bg-amber-400/15 text-amber-600 ring-amber-500/40 dark:bg-amber-500/10 dark:text-amber-300'
        }`}
        title={vip ? 'VIP — unlimited' : 'PRO subscription'}
      >
        <span aria-hidden="true">👑</span>
        {t('dev.users.badge.pro')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-200 px-2 py-0.5 text-[10.5px] font-extrabold uppercase tracking-wide text-slate-500 ring-1 ring-slate-400/30 dark:bg-white/10 dark:text-zinc-400 dark:ring-white/15">
      {t('dev.users.badge.free')}
    </span>
  );
}

function PayStatusBadge({ status }) {
  const { t } = useI18n();
  const map = {
    pending: 'bg-amber-500/15 text-amber-600 ring-amber-500/30 dark:text-amber-300',
    approved: 'bg-emerald-500/15 text-emerald-600 ring-emerald-500/30 dark:text-emerald-300',
    verified: 'bg-sky-500/15 text-sky-600 ring-sky-500/30 dark:text-sky-300',
    rejected: 'bg-rose-500/15 text-rose-600 ring-rose-500/30 dark:text-rose-300'
  };
  const cls = map[status] || map.pending;
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ring-1 ${cls}`}>
      {t(`dev.pay.status.${status}`) || status}
    </span>
  );
}

const YesNo = ({ on }) => (
  <span
    className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ring-1 ${
      on
        ? 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/30 dark:text-emerald-400'
        : 'bg-slate-400/10 text-slate-500 ring-slate-400/30 dark:text-zinc-500 dark:ring-white/10'
    }`}
  >
    {on ? 'ON' : 'OFF'}
  </span>
);

/* ---------- Tab 1: payments ---------- */

function PaymentsTab({ payments, users, onApprove, busyRef, flash }) {
  const { t, lang } = useI18n();
  /* pending first, then newest */
  const sorted = useMemo(() => {
    const arr = [...(payments || [])];
    arr.sort((a, b) => {
      const pa = a.status === 'pending' ? 0 : 1;
      const pb = b.status === 'pending' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return new Date(b.created_at) - new Date(a.created_at);
    });
    return arr;
  }, [payments]);

  const th = 'px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400';

  return (
    <div className="space-y-3">
      <p className="text-[12px] font-medium leading-snug text-slate-500 dark:text-zinc-400">{t('dev.pay.desc')}</p>
      {flash && (
        <p
          className={`animate-fade-up rounded-xl px-3 py-2 text-[12px] font-semibold ring-1 ${
            flash.ok
              ? 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/25 dark:text-emerald-400'
              : 'bg-rose-500/10 text-rose-600 ring-rose-500/25 dark:text-rose-400'
          }`}
        >
          {flash.text}
        </p>
      )}
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200 dark:ring-white/10">
        <table className="w-full min-w-[760px] border-collapse bg-white dark:bg-white/[0.02]">
          <thead className="border-b border-slate-200 dark:border-white/10">
            <tr>
              <th className={th}>{t('dev.pay.col.email')}</th>
              <th className={th}>{t('dev.pay.col.plan')}</th>
              <th className={th}>{t('dev.pay.col.amount')}</th>
              <th className={th}>{t('dev.pay.col.reference')}</th>
              <th className={th}>{t('dev.pay.col.status')}</th>
              <th className={th}>{t('dev.pay.col.date')}</th>
              <th className={th}>{t('dev.pay.col.action')}</th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-10 text-center text-[12.5px] font-semibold text-slate-400 dark:text-zinc-500">
                  {t('dev.pay.empty')}
                </td>
              </tr>
            )}
            {sorted.map((p) => (
              <tr key={p.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-white/[0.05] dark:hover:bg-white/[0.03]">
                <td className="max-w-[220px] truncate px-3 py-2.5 text-[12.5px] font-semibold text-zinc-800 dark:text-zinc-100" title={p.email || ''}>
                  {p.email || '—'}
                </td>
                <td className="px-3 py-2.5 text-[12px] font-semibold text-zinc-700 dark:text-zinc-300">
                  {t(p.plan_type === 'yearly' ? 'dev.pay.plan.yearly' : 'dev.pay.plan.monthly')}
                </td>
                <td className="px-3 py-2.5 font-mono text-[12px] font-bold text-zinc-800 dark:text-zinc-200">{fmtRp(p.amount)}</td>
                <td className="px-3 py-2.5">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] font-extrabold tracking-widest text-slate-700 ring-1 ring-slate-300/60 dark:bg-white/10 dark:text-zinc-200 dark:ring-white/15">
                    {p.reference_code}
                  </span>
                </td>
                <td className="px-3 py-2.5">
                  <PayStatusBadge status={p.status} />
                </td>
                <td className="px-3 py-2.5 text-[11.5px] font-medium text-slate-500 dark:text-zinc-400">{fmtDateTime(p.created_at, lang)}</td>
                <td className="px-3 py-2.5">
                  {p.status === 'pending' ? (
                    <button
                      type="button"
                      onClick={() => onApprove(p)}
                      disabled={busyRef === p.reference_code}
                      className="rounded-xl bg-emerald-500 px-3 py-1.5 text-[11.5px] font-bold text-white shadow-sm transition-colors hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busyRef === p.reference_code ? t('dev.pay.approving') : t('dev.pay.approve')}
                    </button>
                  ) : (
                    <span className="text-[11px] font-medium text-slate-400 dark:text-zinc-600">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Tab 2: users ---------- */

function UsersTab({ users }) {
  const { t, lang } = useI18n();
  const [filter, setFilter] = useState('all'); // all | pro | free
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    let arr = [...(users || [])];
    if (filter === 'pro') arr = arr.filter((u) => u.pro || u.plan === 'vip' || u.plan === 'paid');
    if (filter === 'free') arr = arr.filter((u) => !(u.pro || u.plan === 'vip' || u.plan === 'paid'));
    const needle = q.trim().toLowerCase();
    if (needle) {
      arr = arr.filter(
        (u) =>
          String(u.email || '').toLowerCase().includes(needle) ||
          String(u.username || '').toLowerCase().includes(needle)
      );
    }
    return arr;
  }, [users, filter, q]);

  const quotaLabel = (u) => {
    if (u.pro || u.plan === 'vip') {
      if (u.plan === 'vip') return t('dev.users.quota.unlimited');
      const n = Number.isFinite(parseInt(u.quota_remaining, 10)) ? parseInt(u.quota_remaining, 10) : null;
      return n != null ? t('dev.users.quota.pro', { n }) : t('dev.users.quota.unlimited');
    }
    if (u.quota_status === 'denied') return t('dev.users.quota.denied');
    const n = Number.isFinite(parseInt(u.quota_remaining, 10)) ? parseInt(u.quota_remaining, 10) : null;
    return n != null ? t('dev.users.quota.free', { n }) : '—';
  };

  const th = 'px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400';
  const tabBtn = (id) =>
    `rounded-full px-3 py-1.5 text-[11.5px] font-bold transition-colors ${
      filter === id
        ? 'bg-sky-500 text-white shadow-sm'
        : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-zinc-300 dark:hover:bg-white/10'
    }`;

  return (
    <div className="space-y-3">
      <p className="text-[12px] font-medium leading-snug text-slate-500 dark:text-zinc-400">{t('dev.users.desc')}</p>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 rounded-full bg-white p-1 ring-1 ring-slate-200 dark:bg-white/[0.04] dark:ring-white/10">
          <button type="button" className={tabBtn('all')} onClick={() => setFilter('all')}>
            {t('dev.users.filter.all')}
          </button>
          <button type="button" className={tabBtn('pro')} onClick={() => setFilter('pro')}>
            {t('dev.users.filter.pro')}
          </button>
          <button type="button" className={tabBtn('free')} onClick={() => setFilter('free')}>
            {t('dev.users.filter.free')}
          </button>
        </div>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('dev.users.search')}
          className="min-w-[180px] flex-1 rounded-xl border border-slate-300 bg-slate-100/80 px-3 py-1.5 text-[12px] font-medium text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-sky-500 focus:ring-2 focus:ring-sky-500/20 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-100 dark:placeholder:text-zinc-500 sm:max-w-[280px]"
        />
        <span className="ml-auto font-mono text-[11px] font-bold text-slate-400 dark:text-zinc-500">
          {t('dev.users.showing', { n: filtered.length })}
        </span>
      </div>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200 dark:ring-white/10">
        <table className="w-full min-w-[720px] border-collapse bg-white dark:bg-white/[0.02]">
          <thead className="border-b border-slate-200 dark:border-white/10">
            <tr>
              <th className={th}>{t('dev.users.col.email')}</th>
              <th className={th}>{t('dev.users.col.badge')}</th>
              <th className={th}>{t('dev.users.col.quota')}</th>
              <th className={th}>{t('dev.users.col.expires')}</th>
              <th className={th}>{t('dev.users.col.lastLogin')}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-10 text-center text-[12.5px] font-semibold text-slate-400 dark:text-zinc-500">
                  {t('dev.users.empty')}
                </td>
              </tr>
            )}
            {filtered.map((u) => (
              <tr key={u.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-white/[0.05] dark:hover:bg-white/[0.03]">
                <td className="max-w-[260px] px-3 py-2.5">
                  <p className="truncate text-[12.5px] font-semibold text-zinc-800 dark:text-zinc-100" title={u.email || u.username}>
                    {u.email || u.username}
                  </p>
                  <p className="truncate text-[10.5px] font-medium text-slate-400 dark:text-zinc-500">@{u.username}</p>
                </td>
                <td className="px-3 py-2.5">
                  <UserBadge user={u} />
                </td>
                <td className="px-3 py-2.5 font-mono text-[12px] font-bold text-zinc-700 dark:text-zinc-300">{quotaLabel(u)}</td>
                <td className="px-3 py-2.5 text-[11.5px] font-medium text-slate-500 dark:text-zinc-400">
                  {u.pro && u.expires_at ? fmtDay(u.expires_at, lang) : t('dev.users.expiresNever')}
                </td>
                <td className="px-3 py-2.5 text-[11.5px] font-medium text-slate-500 dark:text-zinc-400">{fmtDateTime(u.last_login_at, lang) || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Tab 3: security audit logs ---------- */

function AuditTab({ logs }) {
  const { t, lang } = useI18n();
  const th = 'px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wider text-slate-500 dark:text-zinc-400';
  return (
    <div className="space-y-3">
      <p className="text-[12px] font-medium leading-snug text-slate-500 dark:text-zinc-400">{t('dev.audit.desc')}</p>
      <div className="overflow-x-auto rounded-2xl ring-1 ring-slate-200 dark:ring-white/10">
        <table className="w-full min-w-[860px] border-collapse bg-white dark:bg-white/[0.02]">
          <thead className="border-b border-slate-200 dark:border-white/10">
            <tr>
              <th className={th}>{t('dev.audit.col.time')}</th>
              <th className={th}>{t('dev.audit.col.user')}</th>
              <th className={th}>{t('dev.audit.col.target')}</th>
              <th className={th}>{t('dev.audit.col.mode')}</th>
              <th className={th}>{t('dev.audit.col.probes')}</th>
              <th className={th}>{t('dev.audit.col.consent')}</th>
              <th className={th}>{t('dev.audit.col.ip')}</th>
              <th className={th}>{t('dev.audit.col.result')}</th>
            </tr>
          </thead>
          <tbody>
            {(logs || []).length === 0 && (
              <tr>
                <td colSpan={8} className="px-3 py-10 text-center text-[12.5px] font-semibold text-slate-400 dark:text-zinc-500">
                  {t('dev.audit.empty')}
                </td>
              </tr>
            )}
            {(logs || []).map((l) => {
              const blocked = Boolean(l.block_reason);
              return (
                <tr key={l.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-white/[0.05] dark:hover:bg-white/[0.03]">
                  <td className="whitespace-nowrap px-3 py-2.5 text-[11.5px] font-medium text-slate-500 dark:text-zinc-400">
                    {fmtDateTime(l.created_at, lang)}
                  </td>
                  <td className="max-w-[180px] truncate px-3 py-2.5 text-[12px] font-semibold text-zinc-800 dark:text-zinc-100" title={l.user_email || ''}>
                    {l.user_email || '—'}
                  </td>
                  <td className="max-w-[240px] px-3 py-2.5">
                    <span className="block truncate font-mono text-[11.5px] font-medium text-sky-600 dark:text-sky-400" title={l.target_url || ''}>
                      {l.target_url || '—'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] font-bold uppercase text-slate-600 ring-1 ring-slate-300/60 dark:bg-white/10 dark:text-zinc-300 dark:ring-white/15">
                      {l.scan_mode || '?'}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <YesNo on={l.active_probes_enabled === true} />
                  </td>
                  <td className="px-3 py-2.5">
                    <YesNo on={l.ownership_consent_accepted === true} />
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[11.5px] font-medium text-zinc-600 dark:text-zinc-400">{l.ip_address || '—'}</td>
                  <td className="px-3 py-2.5">
                    {blocked ? (
                      <span
                        className="inline-flex items-center rounded-full bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-bold text-rose-600 ring-1 ring-rose-500/30 dark:text-rose-400"
                        title={l.block_reason}
                      >
                        {t('dev.audit.blocked')}
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10.5px] font-bold text-emerald-600 ring-1 ring-emerald-500/25 dark:text-emerald-400">
                        {t('dev.audit.allowed')}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Tab 4: settings (moved from the dashboard gear) ---------- */

function SettingsTab() {
  const { t } = useI18n();
  const [aiKey, setAiKey] = useState(() => loadLS('qa-ai-settings', { apiKey: '', baseUrl: '' }).apiKey || '');
  const [aiBase, setAiBase] = useState(() => loadLS('qa-ai-settings', { apiKey: '', baseUrl: '' }).baseUrl || '');
  const [proxy, setProxy] = useState(() => loadLS('qa-browser-proxy', ''));
  const [saved, setSaved] = useState(false);

  /* persisted live to localStorage (same keys the engine reads), the ✓
     hint only appears once the admin actually edits something */
  useEffect(() => {
    localStorage.setItem('qa-ai-settings', JSON.stringify({ apiKey: aiKey, baseUrl: aiBase }));
  }, [aiKey, aiBase]);
  useEffect(() => {
    localStorage.setItem('qa-browser-proxy', JSON.stringify(proxy));
  }, [proxy]);

  const edit = (setter) => (e) => {
    setter(e.target.value);
    setSaved(true);
  };

  const field =
    'w-full rounded-xl border px-3 py-2 text-[12px] outline-none transition-colors placeholder:text-slate-400 focus:ring-2 bg-slate-100/80 border-slate-300 text-slate-900 focus:border-sky-500 focus:ring-sky-500/20 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-sky-500/70 dark:focus:ring-sky-500/25';
  const label = 'mb-1 block text-[11px] font-semibold text-slate-500 dark:text-zinc-400';

  return (
    <div className="space-y-4">
      <p className="text-[12px] font-medium leading-snug text-slate-500 dark:text-zinc-400">{t('dev.settings.desc')}</p>
      <div className="grid max-w-[560px] gap-3">
        <div>
          <label className={label}>{t('bar.aiKey')}</label>
          <input
            type="password"
            className={field}
            placeholder="sk-… (OpenAI-compatible)"
            autoComplete="off"
            value={aiKey}
            onChange={edit(setAiKey)}
          />
        </div>
        <div>
          <label className={label}>{t('bar.aiBase')}</label>
          <input
            type="text"
            className={field}
            placeholder="https://api.openai.com/v1"
            autoComplete="off"
            spellCheck={false}
            value={aiBase}
            onChange={edit(setAiBase)}
          />
        </div>
        <div>
          <label className={label}>{t('bar.proxy')}</label>
          <input
            type="text"
            className={field}
            placeholder="http://127.0.0.1:8080 or socks5://…"
            autoComplete="off"
            spellCheck={false}
            value={proxy}
            onChange={edit(setProxy)}
          />
        </div>
        <p className="text-[10.5px] leading-snug text-slate-500 dark:text-zinc-500">{t('bar.settingsNote')}</p>
        {saved && (
          <p className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400">✓ {t('dev.settings.saved')}</p>
        )}
      </div>
    </div>
  );
}

/* ---------- page ---------- */

const TABS = ['payments', 'users', 'audit', 'settings'];

export default function DevConsole() {
  const { t, lang } = useI18n();

  /* ---- Strict Admin Guard (client-side mirror of the Worker rule) ---- */
  const [guard, setGuard] = useState('checking'); // checking | ok
  useEffect(() => {
    let alive = true;
    fetch('/api/auth/check')
      .then((r) => r.json().catch(() => ({})))
      .then((j) => {
        if (!alive) return;
        if (!j || !j.authenticated) navigate('/login'); // anonymous → sign-in
        else if (!j.admin) navigate('/'); // regular user → main page
        else setGuard('ok');
      })
      .catch(() => alive && navigate('/login'));
    return () => {
      alive = false;
    };
  }, []);

  /* ---- theme (parity with Landing / Login) ---- */
  const [theme, setTheme] = useState(() => loadTheme());
  useEffect(() => applyTheme(theme), [theme]);

  /* ---- data ---- */
  const [overview, setOverview] = useState(null);
  const [payments, setPayments] = useState([]);
  const [users, setUsers] = useState([]);
  const [audit, setAudit] = useState([]);
  const [tab, setTab] = useState('payments');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [busyRef, setBusyRef] = useState(null);
  const [flash, setFlash] = useState(null);
  const mountedRef = useRef(true);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, pay, usr, aud] = await Promise.all([
        fetchJson('/api/dev/overview'),
        fetchJson('/api/dev/payments'),
        fetchJson('/api/dev/users'),
        fetchJson('/api/dev/audit-logs')
      ]);
      if (!mountedRef.current) return;
      setOverview(ov);
      setPayments(pay.payments || []);
      setUsers(usr.users || []);
      setAudit(aud.logs || []);
    } catch (e) {
      if (!mountedRef.current) return;
      if (e.status === 401) {
        navigate('/login');
        return;
      }
      if (e.status === 403) {
        navigate('/'); // demoted / not admin → main page
        return;
      }
      setError(t('dev.err.load', { msg: String(e.message || e).slice(0, 140) }));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    mountedRef.current = true;
    if (guard === 'ok') loadAll();
    return () => {
      mountedRef.current = false;
    };
  }, [guard, loadAll]);

  /* ---- approve payment ---- */
  const onApprove = useCallback(
    async (payment) => {
      setBusyRef(payment.reference_code);
      setFlash(null);
      try {
        const r = await fetch('/api/dev/approve-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reference_code: payment.reference_code })
        });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) {
          navigate('/login');
          return;
        }
        if (r.status === 403) {
          navigate('/');
          return;
        }
        if (!r.ok) {
          setFlash({ ok: false, text: t('dev.pay.err', { msg: String(j.error || r.status).slice(0, 160) }) });
          return;
        }
        const until = j.expires_at ? fmtDay(j.expires_at, lang) : '—';
        setFlash({
          ok: true,
          text: t('dev.pay.ok', {
            email: j.email || payment.email || '—',
            plan: j.plan_type === 'pro_yearly' ? t('dev.pay.plan.yearly') : t('dev.pay.plan.monthly'),
            date: until
          })
        });
        /* refresh the affected datasets */
        try {
          const [ov, pay, usr] = await Promise.all([
            fetchJson('/api/dev/overview'),
            fetchJson('/api/dev/payments'),
            fetchJson('/api/dev/users')
          ]);
          setOverview(ov);
          setPayments(pay.payments || []);
          setUsers(usr.users || []);
        } catch {
          /* refresh is best-effort */
        }
      } catch (e) {
        setFlash({ ok: false, text: t('dev.pay.err', { msg: String(e.message || e).slice(0, 160) }) });
      } finally {
        if (mountedRef.current) setBusyRef(null);
      }
    },
    [t, lang]
  );

  if (guard !== 'ok') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4">
        <img
          src={logoAsav}
          alt="Logo AsaveGuard"
          className="h-14 w-14 rounded-[10%] object-cover ring-1 ring-slate-200 dark:ring-white/10"
        />
        <span className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-sky-500 dark:border-white/15 dark:border-t-sky-500" />
        <p className="text-[12px] font-semibold text-slate-400 dark:text-zinc-500">{t('dev.guard.checking')}</p>
      </div>
    );
  }

  const num = (v) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : t('dev.card.none'));
  const cardCls = 'min-w-0 flex-1 cursor-pointer rounded-2xl text-left transition-transform hover:scale-[1.02]';

  return (
    <div className="relative min-h-screen">
      {/* ambient glows — parity with the dashboard */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden">
        <div className="absolute -left-40 -top-40 h-[480px] w-[480px] rounded-full bg-sky-400/10 blur-[130px] dark:bg-sky-500/[0.13]" />
        <div className="absolute -right-48 top-1/4 h-[520px] w-[520px] rounded-full bg-violet-400/[0.06] blur-[140px] dark:bg-violet-500/[0.10]" />
      </div>

      {/* ================= header ================= */}
      <header className="sticky top-0 z-40 bg-gradient-to-b from-slate-50 via-slate-50/85 to-transparent px-3 pb-2 pt-2.5 dark:from-charcoal-950 dark:via-charcoal-950/90 sm:px-5 sm:pt-3">
        <div className="mx-auto max-w-[1400px]">
          <div className="card flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <img
                src={logoAsav}
                alt="Logo AsaveGuard"
                className="h-9 w-9 shrink-0 rounded-[10%] object-cover ring-1 ring-slate-200 dark:ring-white/10"
              />
              <div className="min-w-0">
                <p className="flex items-center gap-2 truncate text-[14.5px] font-extrabold text-zinc-800 dark:text-zinc-100">
                  {t('dev.title')}
                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-wide text-violet-600 dark:text-violet-300">
                    ADMIN
                  </span>
                </p>
                <p className="truncate text-[11px] font-medium text-slate-500 dark:text-zinc-400">{t('dev.subtitle')}</p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => navigate('/app')}
                className="flex h-9 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100/80 px-3 text-[12px] font-bold text-slate-600 transition-colors hover:text-sky-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-sky-300"
                title={t('dev.back')}
              >
                <RadarIcon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{t('dev.back')}</span>
              </button>
              <LangToggle />
              <button
                type="button"
                onClick={() => setTheme((x) => (x === 'dark' ? 'light' : 'dark'))}
                aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 bg-slate-100/80 text-slate-600 transition-colors hover:text-amber-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-amber-300"
              >
                {theme === 'dark' ? <SunIcon className="h-4 w-4" /> : <MoonIcon className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  fetch('/api/logout', { method: 'POST' }).catch(() => {});
                  navigate('/login');
                }}
                aria-label={t('bar.signOut')}
                title={t('bar.signOutTitle')}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-slate-200 bg-slate-100/80 text-slate-600 transition-colors hover:text-rose-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-rose-400"
              >
                <LogoutIcon className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* ================= body ================= */}
      <main className="mx-auto max-w-[1400px] space-y-4 px-3 py-4 sm:px-5 sm:py-5">
        {/* ---- 4 metric cards ---- */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <button type="button" className={cardCls} onClick={() => setTab('users')}>
            <MetricCard label={t('dev.card.users')} value={overview ? num(overview.total_users) : '…'} tone="sky" Icon={DatabaseIcon} />
          </button>
          <button type="button" className={cardCls} onClick={() => setTab('users')}>
            <MetricCard label={t('dev.card.pro')} value={overview ? num(overview.pro_users) : '…'} tone="violet" Icon={SparklesIcon} />
          </button>
          <button type="button" className={cardCls} onClick={() => setTab('payments')}>
            <MetricCard
              label={t('dev.card.pending')}
              value={overview ? num(overview.pending_payments) : '…'}
              tone="amber"
              Icon={GearIcon}
              pulse={overview && parseInt(overview.pending_payments, 10) > 0}
            />
          </button>
          <button type="button" className={cardCls} onClick={() => setTab('audit')}>
            <MetricCard label={t('dev.card.scans')} value={overview ? num(overview.total_scans) : '…'} tone="emerald" Icon={ShieldIcon} />
          </button>
        </div>

        {/* ---- tab bar ---- */}
        <div className="card flex flex-wrap items-center gap-1.5 px-2.5 py-2">
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-full px-3.5 py-1.5 text-[12px] font-bold transition-colors ${
                tab === id
                  ? 'bg-sky-500 text-white shadow-sm'
                  : 'text-slate-500 hover:bg-slate-100 dark:text-zinc-400 dark:hover:bg-white/[0.06]'
              }`}
            >
              {t(`dev.tab.${id}`)}
              {id === 'payments' && overview && parseInt(overview.pending_payments, 10) > 0 && (
                <span className="ml-1.5 rounded-full bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-amber-900">
                  {overview.pending_payments}
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            onClick={loadAll}
            disabled={loading}
            className="ml-auto flex h-8 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100/80 px-3 text-[11.5px] font-bold text-slate-600 transition-colors hover:text-sky-500 disabled:opacity-60 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-sky-300"
          >
            <span className={loading ? 'inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-400 border-t-transparent' : 'inline-block h-3 w-3 rounded-full border-2 border-current border-t-transparent'} />
            {loading ? t('dev.refreshing') : t('dev.refresh')}
          </button>
        </div>

        {error && (
          <p className="animate-fade-up rounded-xl bg-rose-500/10 px-3 py-2 text-[12px] font-semibold text-rose-600 ring-1 ring-rose-500/25 dark:text-rose-400">
            {error}
          </p>
        )}

        {/* ---- tab content ---- */}
        <div className="card px-3.5 py-4 sm:px-4">
          {tab === 'payments' && <PaymentsTab payments={payments} onApprove={onApprove} busyRef={busyRef} flash={flash} />}
          {tab === 'users' && <UsersTab users={users} />}
          {tab === 'audit' && <AuditTab logs={audit} />}
          {tab === 'settings' && <SettingsTab />}
        </div>

        <footer className="pb-4 text-center text-[11px] text-slate-400 dark:text-zinc-600">
          {t('app.footerPolicy')}
        </footer>
      </main>
    </div>
  );
}
