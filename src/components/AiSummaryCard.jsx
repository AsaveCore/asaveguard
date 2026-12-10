import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SparklesIcon, RefreshIcon, CheckIcon, WarnIcon, OctagonIcon, DownloadIcon, GlobeIcon, TerminalIcon, DeviceIcon, KeyIcon } from './icons.jsx';
import { fmtClock, loadLS } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';

/* ------------------------------------------------------------------ */
/*  "AI Summary — Plain Language | Score %"                            */
/*  Calls POST /api/explain-report when a run finishes and renders     */
/*  the result in plain, friendly English.                             */
/* ------------------------------------------------------------------ */

const BADGE_META = {
  ok: { key: 'ai.badge.ok', cls: 'bg-emerald-500/15 text-emerald-600 ring-emerald-500/40 dark:text-emerald-400' },
  minor: { key: 'ai.badge.minor', cls: 'bg-amber-500/15 text-amber-600 ring-amber-500/40 dark:text-amber-400' },
  critical: { key: 'ai.badge.critical', cls: 'bg-rose-500/15 text-rose-600 ring-rose-500/40 dark:text-rose-400' }
};

function scoreTone(score) {
  if (score == null) return 'text-slate-400 dark:text-zinc-500';
  if (score >= 90) return 'text-emerald-600 dark:text-emerald-400';
  if (score >= 70) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

const TITLES = {
  en: { problems: 'Top Issues Found', suggestions: 'Practical Fix Suggestions', reread: 'Regenerate', source: 'Local summary', typing: 'AI is writing the summary…' }
};
void TITLES; /* superseded by the i18n dictionary — kept for reference */

function TypingDots() {
  return (
    <span className="inline-flex items-center gap-1" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-400"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  );
}

function SkeletonLine({ w, delay }) {
  return (
    <div
      className="h-3.5 animate-pulse rounded-full bg-slate-200 dark:bg-charcoal-700"
      style={{ width: w, animationDelay: `${delay}ms` }}
    />
  );
}

export default function AiSummaryCard({ target, mode, stats, issues, summary, running, runId }) {
  const { t, lang, setLang } = useI18n(); // summary language = the GLOBAL EN/ID toggle
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const reqSeq = useRef(0);
  const fetchedRun = useRef(null); // runId guard: auto-fetch once per run
  const langRef = useRef(lang); // current summary language without effect re-runs
  const staleRun = useRef(false); // a NEW run started → late responses are dropped
  const [pdfBusy, setPdfBusy] = useState(false); // PDF report download in progress
  const [pdfError, setPdfError] = useState(null);
  /* ---- AI provider settings (Gemini 2.5 / OpenAI-compatible) ---- */
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiSettings, setAiSettings] = useState(() => loadLS('qa-ai-settings', {}) || {});
  const AI_PROVIDERS = {
    auto: t('ai.provider.auto'),
    gemini: t('ai.provider.gemini'),
    openai: t('ai.provider.openai')
  };
  const AI_MODELS = [
    { id: 'gemini-3.5-flash', label: t('ai.model.35f') },
    { id: 'gemini-3.5-flash-lite', label: t('ai.model.35fl') },
    { id: 'gemini-3.8-flash', label: t('ai.model.38f') },
    { id: 'gemini-2.5-flash', label: t('ai.model.25f') },
    { id: 'gemini-2.5-pro', label: t('ai.model.25p') }
  ];
  /* ---- Dev Mode (Module 4): technical logs for developers ---- */
  const [devMode, setDevMode] = useState(false);
  const [devData, setDevData] = useState(null);
  const [devLoading, setDevLoading] = useState(false);
  const [devError, setDevError] = useState(null);

  const report = useMemo(
    () => ({
      targetUrl: target || '',
      mode: mode || 'smoke',
      pagesChecked: stats.pages || 0,
      passedCount: stats.pass || 0,
      warningsCount: stats.warn || 0,
      criticalCount: stats.error || 0,
      issues: (issues || []).slice(0, 25).map((i) => ({
        type: i.type,
        severity: i.severity,
        title: i.title,
        url: i.url,
        viewport: i.viewport
      }))
    }),
    [target, mode, stats, issues]
  );

  const fetchExplanation = useCallback(
    async (language) => {
      const seq = ++reqSeq.current;
      staleRun.current = false;
      setLoading(true);
      setError(null);
      try {
        /* optional AI credentials from the Settings popover (localStorage) —
           omitted when empty so the request stays byte-identical to before */
        const aiCfg = loadLS('qa-ai-settings', null) || {};
        const res = await fetch('/api/explain-report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...report,
            language,
            apiKey: aiCfg.apiKey || undefined,
            baseUrl: aiCfg.baseUrl || undefined,
            provider: aiCfg.provider || 'auto',
            model: aiCfg.model || undefined
          })
        });
        const json = await res.json().catch(() => ({}));
        if (seq !== reqSeq.current || staleRun.current) return; // superseded / new scan started
        if (!res.ok) throw new Error(json.error || 'Failed to load the AI summary');
        setData(json);
      } catch (e) {
        if (seq !== reqSeq.current || staleRun.current) return;
        setError(e && e.message ? e.message : 'Failed to load the AI summary');
      } finally {
        if (seq === reqSeq.current && !staleRun.current) setLoading(false);
      }
    },
    [report]
  );

  /* ---------------- TOTAL RESET at the start of a new run ----------------
     verdict / main issues / practical fixes of the PREVIOUS scan must
     never leak into the next one: everything is cleared the moment the
     scanner starts, and the body shows the analyzing skeleton instead. */
  useEffect(() => {
    if (running) {
      staleRun.current = true; // drop in-flight responses of the old run
      reqSeq.current += 1; // invalidate any pending setState from them
      setData(null);
      setError(null);
      setLoading(false);
      setDevData(null);
      setDevError(null);
      setDevLoading(false);
    }
  }, [running]);

  /* auto-call as soon as the run finishes — in the UI language chosen in
     the header (EN/ID), never a hard-coded default */
  useEffect(() => {
    if (!summary || running) return;
    if (fetchedRun.current === runId) return;
    fetchedRun.current = runId;
    fetchExplanation(langRef.current);
  }, [summary, running, runId, fetchExplanation]);

  /* the summary language ALWAYS follows the header EN/ID toggle — when
     the user flips it, a finished report is re-translated immediately */
  useEffect(() => {
    langRef.current = lang;
    if (!summary || running) return;
    fetchedRun.current = runId;
    fetchExplanation(lang);
  }, [lang]); // eslint-disable-line react-hooks/exhaustive-deps

  const onReread = () => {
    if (!summary || loading) return;
    fetchedRun.current = runId;
    fetchExplanation(lang);
  };

  /* ---------------- Download test results as PDF ---------------- */
  const filenameFromDisposition = (res) => {
    const cd = res.headers.get('content-disposition') || '';
    const m = /filename\*=UTF-8''([^;]+)/i.exec(cd) || /filename="?([^";]+)"?/i.exec(cd);
    try {
      return m ? decodeURIComponent(m[1]) : null;
    } catch {
      return m ? m[1] : null;
    }
  };

  const onDownloadPdf = async () => {
    if (pdfBusy || running) return;
    setPdfBusy(true);
    setPdfError(null);
    try {
      const res = await fetch('/api/report.pdf');
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `Export failed (HTTP ${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filenameFromDisposition(res) || 'AsaveGuard-Test-Report.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    } catch (e) {
      setPdfError(e && e.message ? e.message : 'PDF export failed');
    } finally {
      setPdfBusy(false);
    }
  };

  /* health badge + QA score are deterministic from the counts */
  const status = (stats.error || 0) > 0 ? 'critical' : (stats.warn || 0) > 0 ? 'minor' : 'ok';
  const badge = BADGE_META[status];

  const hasReport = Boolean(summary) || (stats.pages || 0) > 0;

  /* QA score is deterministic from the counts */
  const score = useMemo(() => {
    const pages = stats.pages || 0;
    if (!pages) return null;
    const s = 100 - (stats.error || 0) * 12 - (stats.warn || 0) * 4;
    return Math.max(0, Math.min(100, Math.round(s)));
  }, [stats]);

  /* section headings follow the language of the rendered summary content */
  const dataIsId = Boolean(data && data.language === 'id');

  /* the card button flips the GLOBAL app language — the header pill, the
     assistant header and this summary always stay in sync */
  const onToggleLang = () => {
    if (loading) return;
    setLang(lang === 'en' ? 'id' : 'en');
  };

  /* ---------------- Dev Mode: technical report ---------------- */
  const fetchDevReport = useCallback(async () => {
    setDevLoading(true);
    setDevError(null);
    try {
      const res = await fetch('/api/dev-report');
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Failed to load the technical report');
      setDevData(j);
    } catch (e) {
      setDevError(e && e.message ? e.message : 'Failed to load the technical report');
    } finally {
      setDevLoading(false);
    }
  }, []);

  /* refresh the technical report whenever a new run finishes while open */
  useEffect(() => {
    if (devMode && summary && !running) fetchDevReport();
  }, [devMode, summary, running, runId, fetchDevReport]);

  const onToggleDevMode = () => {
    const next = !devMode;
    setDevMode(next);
    if (next && hasReport && !running) fetchDevReport();
  };

  return (
    <section
      className="animate-slide-in rounded-2xl bg-gradient-to-br from-amber-500/40 via-sky-500/25 to-amber-500/40 p-[1.5px] dark:from-amber-500/30 dark:via-sky-500/20 dark:to-amber-500/30"
      style={{ animationDelay: '220ms' }}
      aria-label="AI summary"
    >
      <div className="rounded-2xl bg-white dark:bg-charcoal-850/95">
        {/* ---------- header ---------- */}
        <div className="px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-sky-500 text-white shadow-glow-sm">
              <SparklesIcon className="h-5 w-5" />
            </span>
            <div className="mr-auto min-w-0">
              <h2 className="truncate text-sm font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                {t('ai.title')} <span className="font-medium text-slate-500 dark:text-zinc-400">{t('ai.subtitle')}</span>
              </h2>
              <p className="truncate text-[10.5px] font-medium text-slate-500 dark:text-zinc-500">
                {t('ai.tagline')}
              </p>
            </div>
            {/* Score % */}
            <div className="shrink-0 text-right">
              <div className={`font-mono text-xl font-extrabold leading-none tabular-nums ${scoreTone(score)}`}>
                {score == null ? '—' : `${score}%`}
              </div>
              <div className="mt-1 font-mono text-[8.5px] font-bold uppercase tracking-[0.18em] text-slate-400 dark:text-zinc-500">
                {t('ai.qaScore')}
              </div>
            </div>
          </div>

          {/* health badge + re-read + PDF export */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1.5 text-[10.5px] font-bold ring-1 ${badge.cls}`}
            >
              {status === 'critical' ? (
                <OctagonIcon className="h-3 w-3" />
              ) : status === 'minor' ? (
                <WarnIcon className="h-3 w-3" />
              ) : (
                <CheckIcon className="h-3 w-3" />
              )}
              {t(badge.key)}
            </span>
            <button
              type="button"
              onClick={onToggleLang}
              disabled={loading || !hasReport}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-3.5 py-1.5 text-[11px] font-semibold text-violet-600 transition-all hover:bg-violet-500/20 active:scale-[0.97] disabled:opacity-40 dark:text-violet-400"
              title={lang === 'en' ? 'Terjemahkan ringkasan ke Bahasa Indonesia' : 'Switch the summary back to English'}
            >
              <GlobeIcon className="h-3.5 w-3.5" />
              {lang === 'en' ? t('ai.langBtn') : 'English'}
            </button>
            <button
              type="button"
              onClick={onToggleDevMode}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold transition-all active:scale-[0.97] ${
                devMode
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900'
                  : 'border-slate-300 bg-slate-100 text-slate-600 hover:border-zinc-500 hover:text-zinc-800 dark:border-white/15 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-white'
              }`}
              title="Switch between the plain-language summary and the technical logs for developers"
            >
              <TerminalIcon className="h-3.5 w-3.5" />
              {devMode ? t('ai.devModeOn') : t('ai.devMode')}
            </button>
            <button
              type="button"
              onClick={onReread}
              disabled={loading || !hasReport}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/10 px-3.5 py-1.5 text-[11px] font-semibold text-sky-600 transition-all hover:bg-sky-500/20 active:scale-[0.97] disabled:opacity-40 dark:text-sky-400"
              title="Ask the AI to rewrite the summary"
            >
              <RefreshIcon className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('ai.reread')}
            </button>
            <button
              type="button"
              onClick={() => setAiSettingsOpen((v) => !v)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold transition-all active:scale-[0.97] ${
                aiSettingsOpen
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900'
                  : 'border-slate-300 bg-slate-100 text-slate-600 hover:border-zinc-500 hover:text-zinc-800 dark:border-white/15 dark:bg-white/[0.04] dark:text-zinc-300 dark:hover:text-white'
              }`}
              title="Choose the AI provider (Gemini 2.5), model and API key"
            >
              <KeyIcon className="h-3.5 w-3.5" />
              {t('ai.settings')}
            </button>
            <button
              type="button"
              onClick={onDownloadPdf}
              disabled={pdfBusy || running || !hasReport}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[11px] font-semibold transition-all active:scale-[0.97] disabled:opacity-40 ${
                pdfBusy
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400'
              }`}
              title="Download the full test results as a PDF report"
            >
              <DownloadIcon className={`h-3.5 w-3.5 ${pdfBusy ? 'animate-bounce' : ''}`} />
              {pdfBusy ? t('bar.preparingPdf') : t('ai.downloadPdf')}
            </button>
          </div>
          {pdfError && (
            <p className="mt-2 text-[11px] font-medium text-rose-600 dark:text-rose-400">{t('ai.pdfError')} {pdfError}</p>
          )}

          {/* ---------- AI provider settings popover ---------- */}
          {aiSettingsOpen && (
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-white/[0.08] dark:bg-white/[0.03]">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                  {t('ai.engineSettings')}
                </h3>
                <button
                  type="button"
                  onClick={() => setAiSettingsOpen(false)}
                  className="text-[10px] font-semibold text-slate-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                >
                  {t('common.close')}
                </button>
              </div>
              <div className="mt-2.5 grid gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-zinc-400">{t('ai.provider')}</span>
                  <select
                    value={aiSettings.provider || 'auto'}
                    onChange={(e) => setAiSettings((s) => ({ ...s, provider: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[12px] font-medium text-zinc-800 outline-none focus:border-sky-500 dark:border-white/10 dark:bg-charcoal-800 dark:text-zinc-200"
                  >
                    {Object.entries(AI_PROVIDERS).map(([id, label]) => (
                      <option key={id} value={id}>{label}</option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-zinc-400">{t('ai.geminiModel')}</span>
                  <select
                    value={aiSettings.model || 'gemini-3.5-flash'}
                    disabled={aiSettings.provider === 'openai'}
                    onChange={(e) => setAiSettings((s) => ({ ...s, model: e.target.value }))}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-[12px] font-medium text-zinc-800 outline-none focus:border-sky-500 disabled:opacity-40 dark:border-white/10 dark:bg-charcoal-800 dark:text-zinc-200"
                  >
                    {AI_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                </label>
                <label className="block sm:col-span-2">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-slate-500 dark:text-zinc-400">
                    {t('ai.apiKey')}
                  </span>
                  <input
                    type="password"
                    value={aiSettings.apiKey || ''}
                    onChange={(e) => setAiSettings((s) => ({ ...s, apiKey: e.target.value }))}
                    placeholder={t('ai.apiKeyPh')}
                    autoComplete="off"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-[12px] text-zinc-800 outline-none placeholder:font-sans placeholder:text-slate-400 focus:border-sky-500 dark:border-white/10 dark:bg-charcoal-800 dark:text-zinc-200"
                  />
                </label>
              </div>
              <p className="mt-2 text-[10.5px] leading-relaxed text-slate-500 dark:text-zinc-500">
                {t('ai.settingsNote')}
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    try {
                      localStorage.setItem('qa-ai-settings', JSON.stringify(aiSettings));
                    } catch {}
                    setAiSettingsOpen(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/40 bg-sky-500/10 px-3.5 py-1.5 text-[11px] font-semibold text-sky-600 transition-all hover:bg-sky-500/20 active:scale-[0.97] dark:text-sky-400"
                >
                  <CheckIcon className="h-3.5 w-3.5" /> {t('common.save')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const cleared = { provider: 'auto', model: 'gemini-3.5-flash', apiKey: '', baseUrl: '' };
                    setAiSettings(cleared);
                    try {
                      localStorage.setItem('qa-ai-settings', JSON.stringify(cleared));
                    } catch {}
                  }}
                  className="text-[11px] font-semibold text-slate-400 hover:text-rose-500"
                >
                  {t('common.reset')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* ---------- body ---------- */}
        <div className="px-4 pb-4 sm:px-5">
          {/* analyzing skeleton — while the scan runs (fresh reset) or while the
             AI writes the summary; never together with the Dev Mode body */}
          {(loading || (running && !devMode)) && (
            <div className="space-y-4" aria-live="polite">
              <div className="flex items-center gap-2 text-[12.5px] font-medium text-sky-600 dark:text-sky-400">
                <TypingDots /> {loading ? t('ai.typing') : t('ai.analyzing')}
              </div>
              <div className="space-y-2.5">
                <SkeletonLine w="92%" delay={0} />
                <SkeletonLine w="78%" delay={120} />
                <SkeletonLine w="85%" delay={240} />
              </div>
              <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                <div className="space-y-2 rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.06]">
                  <SkeletonLine w="55%" delay={300} />
                  <SkeletonLine w="90%" delay={380} />
                  <SkeletonLine w="70%" delay={460} />
                </div>
                <div className="space-y-2 rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.06]">
                  <SkeletonLine w="55%" delay={320} />
                  <SkeletonLine w="85%" delay={400} />
                  <SkeletonLine w="75%" delay={480} />
                </div>
              </div>
            </div>
          )}

          {/* ---------- Dev Mode body (additive — technical logs for developers) ---------- */}
          {devMode && (
            <div className="animate-fade-up">
              {devLoading && (
                <div className="space-y-2.5" aria-live="polite">
                  <SkeletonLine w="40%" delay={0} />
                  <SkeletonLine w="90%" delay={120} />
                  <SkeletonLine w="70%" delay={240} />
                </div>
              )}
              {devError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5 text-center">
                  <p className="text-[12.5px] font-medium text-rose-600 dark:text-rose-400">{devError}</p>
                  <button
                    type="button"
                    onClick={fetchDevReport}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3.5 py-1.5 text-[11px] font-semibold text-rose-600 transition-all hover:bg-rose-500/20 dark:text-rose-400"
                  >
                    <RefreshIcon className="h-3.5 w-3.5" /> {t('common.tryAgain')}
                  </button>
                </div>
              )}
              {!devLoading && !devError && devData && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                    <span className="rounded-md bg-slate-200/70 px-2 py-1 font-mono text-[10px] dark:bg-charcoal-700">
                      {devData.targetType === 'native' ? t('vp.native') : 'Web'} · {devData.mode}
                    </span>
                    <span className="rounded-md bg-slate-200/70 px-2 py-1 font-mono text-[10px] dark:bg-charcoal-700">
                      {devData.stats.pages} {t('ai.pagesInteractions')}
                    </span>
                    <span className="rounded-md bg-rose-500/10 px-2 py-1 font-mono text-[10px] text-rose-600 dark:text-rose-300">
                      {devData.stats.error} {t('bug.critical').toLowerCase()} / {devData.stats.warn} {t('bug.warning').toLowerCase()}
                    </span>
                    <span className="tabular-nums text-[10px] text-slate-400">{t('ai.updated')} {fmtClock(devData.generatedAt)}</span>
                  </div>

                  {/* failing / slow endpoints */}
                  <div className="rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.08]">
                    <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                      <WarnIcon className="h-3.5 w-3.5 text-rose-500" /> {t('ai.devEndpoints')} ({devData.endpoints.length})
                    </h3>
                    {devData.endpoints.length ? (
                      <ul className="mt-2 space-y-1.5">
                        {devData.endpoints.slice(0, 12).map((e, i) => (
                          <li key={i} className="min-w-0 rounded-lg bg-slate-50 px-2.5 py-1.5 dark:bg-white/[0.03]">
                            <p className="flex items-center gap-2 font-mono text-[11px] text-zinc-700 dark:text-zinc-200">
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 font-bold ${
                                  e.severity === 'critical'
                                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                                }`}
                              >
                                {e.type}
                              </span>
                              <span className="min-w-0 flex-1 break-all">{e.title}</span>
                            </p>
                            <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400" title={e.url}>
                              {e.url}
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-[11.5px] text-slate-500 dark:text-zinc-500">{t('ai.devEndpointsEmpty')}</p>
                    )}
                  </div>

                  {/* console errors */}
                  <div className="rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.08]">
                    <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                      <TerminalIcon className="h-3.5 w-3.5 text-sky-500" /> {t('ai.devConsole')} ({devData.consoleLines.length})
                    </h3>
                    {devData.consoleLines.length ? (
                      <ul className="mt-2 space-y-1.5">
                        {devData.consoleLines.slice(0, 8).map((c, i) => (
                          <li key={i} className="min-w-0">
                            <p className="break-words font-mono text-[11px] text-zinc-700 dark:text-zinc-200">{c.title}</p>
                            {(c.tail || []).map((t, j) => (
                              <p key={j} className="ml-3 break-words font-mono text-[10px] text-slate-400">
                                › {t}
                              </p>
                            ))}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-[11.5px] text-slate-500 dark:text-zinc-500">{t('ai.devConsoleEmpty')}</p>
                    )}
                  </div>

                  {/* device logs (logcat / syslog) */}
                  <div className="rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.08]">
                    <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                      <DeviceIcon className="h-3.5 w-3.5 text-emerald-500" /> {t('ai.devDevice')} ({devData.deviceLogs.length})
                    </h3>
                    {devData.deviceLogs.length ? (
                      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                        {devData.deviceLogs.slice(-20).map((l) => (
                          <li key={l.id} className="break-words font-mono text-[10.5px] leading-snug">
                            <span
                              className={`mr-1.5 rounded px-1 font-bold ${
                                l.severity === 'critical'
                                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                  : 'bg-slate-200/70 text-slate-500 dark:bg-charcoal-700 dark:text-zinc-400'
                              }`}
                            >
                              {l.kind}
                            </span>
                            <span className="text-zinc-600 dark:text-zinc-300">{l.text}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-[11.5px] text-slate-500 dark:text-zinc-500">
                        {t('ai.devDeviceEmpty')}
                      </p>
                    )}
                  </div>

                  {/* canary + chaos trace */}
                  {(devData.canaryTrace.length > 0 || devData.chaosTrace.length > 0) && (
                    <div className="rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.08]">
                      <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                        <CheckIcon className="h-3.5 w-3.5 text-violet-500" /> {t('ai.devTrace')}
                      </h3>
                      <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                        {[...devData.chaosTrace, ...devData.canaryTrace].slice(-20).map((l) => (
                          <li key={l.id} className="break-words font-mono text-[10.5px] leading-snug text-zinc-600 dark:text-zinc-300">
                            <span
                              className={`mr-1.5 rounded px-1 font-bold ${
                                l.severity === 'critical'
                                  ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300'
                                  : 'bg-slate-200/70 text-slate-500 dark:bg-charcoal-700 dark:text-zinc-400'
                              }`}
                            >
                              {l.kind}
                            </span>
                            {l.text}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* repro steps */}
                  <div className="rounded-xl border border-slate-200/70 p-3 dark:border-white/[0.08]">
                    <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
                        <SparklesIcon className="h-3.5 w-3.5 text-amber-500" /> {t('ai.devRepro')}
                    </h3>
                    {devData.reproSteps.length ? (
                      <ol className="mt-2 space-y-2">
                        {devData.reproSteps.map((r) => (
                          <li key={r.n} className="min-w-0">
                            <p className="text-[12px] font-semibold text-zinc-700 dark:text-zinc-200">
                              {r.n}. {r.issue}
                            </p>
                            <ol className="ml-4 list-decimal space-y-0.5 text-[11px] text-slate-500 dark:text-zinc-400">
                              {r.steps.map((s, i) => (
                                <li key={i} className="min-w-0 break-words">
                                  {s}
                                </li>
                              ))}
                            </ol>
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p className="mt-2 text-[11.5px] text-slate-500 dark:text-zinc-500">{t('ai.devReproEmpty')}</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {!devMode && !loading && !running && error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-3.5 text-center">
              <p className="text-[12.5px] font-medium text-rose-600 dark:text-rose-400">{error}</p>
              <button
                type="button"
                onClick={onReread}
                disabled={!hasReport}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-rose-500/40 bg-rose-500/10 px-3.5 py-1.5 text-[11px] font-semibold text-rose-600 transition-all hover:bg-rose-500/20 active:scale-[0.97] disabled:opacity-40 dark:text-rose-400"
              >
                <RefreshIcon className="h-3.5 w-3.5" /> {t('common.tryAgain')}
              </button>
            </div>
          )}

          {!devMode && !loading && !running && !error && data && (
            <div className="animate-fade-up">
              <p className="text-[13.5px] font-medium leading-relaxed text-zinc-800 dark:text-zinc-100">
                {data.conclusion}
              </p>

              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3">
                  <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                    <WarnIcon className="h-3.5 w-3.5" /> {dataIsId ? t('ai.problemsId') : t('ai.problems')}
                  </h3>
                  <ul className="mt-2.5 space-y-2">
                    {(data.problems || []).map((p, i) => (
                      <li key={i} className="flex min-w-0 gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
                        <span className="min-w-0 break-words text-[12.5px] leading-relaxed text-slate-600 dark:text-zinc-300">
                          {p}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-3">
                  <h3 className="flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                    <CheckIcon className="h-3.5 w-3.5" /> {dataIsId ? t('ai.suggestionsId') : t('ai.suggestions')}
                  </h3>
                  <ul className="mt-2.5 space-y-2">
                    {(data.suggestions || []).map((s, i) => (
                      <li key={i} className="flex min-w-0 gap-2">
                        <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 font-mono text-[9px] font-bold text-emerald-600 dark:text-emerald-400">
                          {i + 1}
                        </span>
                        <span className="min-w-0 break-words text-[12.5px] leading-relaxed text-slate-600 dark:text-zinc-300">
                          {s}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="mt-3.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] font-medium text-slate-500 dark:text-zinc-500">
                <span className="rounded-md bg-slate-200/70 px-1.5 py-0.5 font-semibold text-slate-600 dark:bg-charcoal-700 dark:text-zinc-400">
                  {data.source === 'ai' ? `AI${data.model ? ` · ${data.model}` : ''}` : t('ai.source.local')}
                </span>
                <span>{t('ai.language')} {((data && data.language) || lang) === 'id' ? 'Indonesian' : 'English'}</span>
                <span className="tabular-nums">{fmtClock(data.generatedAt)}</span>
                {summary && (
                  <span className="tabular-nums">
                    {summary.durationSec}s · {summary.pages} pages · {summary.clicks} clicks
                  </span>
                )}
              </div>
            </div>
          )}

          {!devMode && !loading && !running && !error && !data && (
            <div className="flex flex-col items-center justify-center gap-1.5 py-5 text-center">
              <SparklesIcon className="h-7 w-7 text-sky-400/50" />
              {running ? (
                <p className="text-[12.5px] font-medium text-slate-600 dark:text-zinc-400">
                  {t('ai.idleRunning')}
                </p>
              ) : (
                <p className="text-[12.5px] font-medium text-slate-600 dark:text-zinc-400">
                  {t('ai.idle')}
                </p>
              )}
              <p className="text-[11px] text-slate-500 dark:text-zinc-600">
                {t('ai.idleNote')}
              </p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
