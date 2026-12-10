import React, { useCallback, useEffect, useRef, useState } from 'react';
import { loadLS } from '../lib/util.js';
import { useI18n } from '../lib/i18n.jsx';
import RobotMascot, { MiniRobotFace } from './RobotMascot.jsx';

/* ------------------------------------------------------------------ */
/*  Floating AI Assistant — answers questions about AsaveGuard         */
/*  (usage guide, test modes, security findings, troubleshooting).     */
/*  Backend: POST /api/assistant — AI chain with local KB fallback.    */
/*  The EN/ID button here flips the GLOBAL app language (i18n).        */
/* ------------------------------------------------------------------ */

const QUICK_KEYS = ['asst.q1', 'asst.q2', 'asst.q3', 'asst.q4', 'asst.q5', 'asst.q6'];

const WELCOME = {
  id:
    'Halo! Saya asisten AI AsaveGuard. Saya bisa menjelaskan cara pakai aplikasi ini, arti setiap temuan keamanan, dan tips pengujian. Pilih pertanyaan cepat di bawah atau ketik apa saja — ketik "panduan" untuk tata cara lengkap.',
  en:
    'Hi! I\u2019m the AsaveGuard AI assistant. I can explain how to use this app, what every security finding means, and testing tips. Pick a quick question below or type anything — type "guide" for the full step-by-step instructions.'
};

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
      <path d="M22 2 11 13" />
      <path d="M22 2 15 22l-4-9-9-4z" />
    </svg>
  );
}

export default function AssistantChat() {
  const [open, setOpen] = useState(false);
  const { lang, setLang, t } = useI18n(); // global EN/ID state
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const seqRef = useRef(0);

  /* keep the newest message in view */
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, busy, open]);

  const send = useCallback(
    async (raw) => {
      const question = String(raw || '').trim();
      if (!question || busy) return;
      const seq = ++seqRef.current;
      const history = messages.slice(-6).map((m) => ({ role: m.role, content: m.content }));
      setMessages((ms) => [...ms, { role: 'user', content: question }]);
      setInput('');
      setBusy(true);
      try {
        /* AI Settings saved in the AI Summary card popover (provider, model,
           API key) — optional; the Worker also supports server-side secrets,
           and without any key it falls back to the local knowledge base */
        const aiCfg = loadLS('qa-ai-settings', null) || {};
        const res = await fetch('/api/assistant', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question,
            language: lang,
            history,
            apiKey: aiCfg.apiKey || undefined,
            baseUrl: aiCfg.baseUrl || undefined,
            provider: aiCfg.provider || 'auto',
            model: aiCfg.model || undefined
          })
        });
        const json = await res.json().catch(() => ({}));
        if (seq !== seqRef.current) return;
        setMessages((ms) => [
          ...ms,
          {
            role: 'assistant',
            content: res.ok ? String(json.answer || '') : String(json.error || 'The assistant could not answer right now.'),
            source: json.source,
            model: json.model
          }
        ]);
      } catch {
        if (seq !== seqRef.current) return;
        setMessages((ms) => [
          ...ms,
          { role: 'assistant', content: lang === 'id' ? 'Koneksi ke asisten gagal — coba lagi.' : t('asst.offline'), source: 'local' }
        ]);
      } finally {
        if (seq === seqRef.current) setBusy(false);
      }
    },
    [busy, messages, lang]
  );

  const reset = () => setMessages([]);

  const chips = QUICK_KEYS.map((k) => t(k));
  const hasUserMsg = messages.some((m) => m.role === 'user');

  return (
    <>
      {/* floating 3D robot mascot — head & eyes follow the cursor */}
      <RobotMascot open={open} busy={busy} lang={lang} onToggle={() => setOpen((v) => !v)} />

      {/* chat panel */}
      {open && (
        <div className="fixed bottom-[118px] right-5 z-40 flex max-h-[min(66vh,540px)] w-[min(94vw,400px)] animate-fade-up flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white/95 shadow-2xl backdrop-blur dark:border-white/10 dark:bg-charcoal-800/95">
          {/* header */}
          <div className="flex items-center gap-2.5 border-b border-slate-200/80 px-3.5 py-3 dark:border-white/[0.06]">
            <MiniRobotFace className="h-8 w-8" />
            <div className="mr-auto min-w-0">
              <h3 className="truncate text-[13px] font-bold tracking-tight text-zinc-900 dark:text-zinc-100">
                {lang === 'id' ? 'Asisten AI' : 'AI Assistant'}
              </h3>
              <p className="truncate text-[10px] font-medium text-slate-500 dark:text-zinc-500">
                {lang === 'id' ? 'Info aplikasi & panduan penggunaan' : 'App info & usage guide'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setLang(lang === 'id' ? 'en' : 'id')}
              className="rounded-full border border-violet-500/40 bg-violet-500/10 px-2.5 py-1 text-[10px] font-bold text-violet-600 transition-all hover:bg-violet-500/20 dark:text-violet-400"
              title={lang === 'id' ? 'Switch to English' : 'Ganti ke Bahasa Indonesia'}
            >
              {lang === 'id' ? 'ID' : 'EN'}
            </button>
            {hasUserMsg && (
              <button
                type="button"
                onClick={reset}
                className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-1 text-[10px] font-bold text-slate-500 transition-all hover:text-zinc-800 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-400 dark:hover:text-white"
                title={lang === 'id' ? 'Hapus percakapan' : 'Clear conversation'}
              >
                {lang === 'id' ? 'Reset' : 'Clear'}
              </button>
            )}
          </div>

          {/* messages */}
          <div ref={listRef} className="min-h-[180px] flex-1 space-y-3 overflow-y-auto px-3.5 py-3">
            <div className="flex items-end justify-start gap-1.5">
              <MiniRobotFace className="h-6 w-6" />
              <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-bl-md bg-slate-100 px-3 py-2 text-[12px] leading-relaxed text-slate-700 dark:bg-white/[0.06] dark:text-zinc-200">
                {WELCOME[lang]}
              </div>
            </div>
            {messages.map((m, i) => (
              <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'items-end justify-start gap-1.5'}`}>
                {m.role === 'assistant' && <MiniRobotFace className="h-6 w-6" />}
                <div className="max-w-[88%]">
                  <div
                    className={`whitespace-pre-wrap rounded-2xl px-3 py-2 text-[12px] leading-relaxed ${
                      m.role === 'user'
                        ? 'rounded-br-md bg-gradient-to-br from-sky-500 to-violet-500 text-white'
                        : 'rounded-bl-md bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-zinc-200'
                    }`}
                  >
                    {m.content}
                  </div>
                  {m.role === 'assistant' && m.source && (
                    <p className="mt-1 px-1 text-[9.5px] font-semibold uppercase tracking-wide text-slate-400 dark:text-zinc-600">
                      {m.source === 'ai' ? `AI${m.model ? ` · ${m.model}` : ''}` : lang === 'id' ? 'Basis pengetahuan lokal' : 'Local knowledge base'}
                    </p>
                  )}
                </div>
              </div>
            ))}
            {busy && (
              <div className="flex items-end justify-start gap-1.5">
                <MiniRobotFace className="h-6 w-6" />
                <div className="rounded-2xl rounded-bl-md bg-slate-100 px-3.5 py-2.5 dark:bg-white/[0.06]">
                  <span className="inline-flex items-center gap-1" aria-hidden="true">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="h-1.5 w-1.5 animate-bounce rounded-full bg-sky-400"
                        style={{ animationDelay: `${i * 150}ms` }}
                      />
                    ))}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* quick questions */}
          {messages.length === 0 && (
            <div className="flex flex-wrap gap-1.5 border-t border-slate-200/70 px-3.5 py-2.5 dark:border-white/[0.06]">
              {chips.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => send(c)}
                  className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-[10.5px] font-semibold text-sky-600 transition-all hover:bg-sky-500/20 active:scale-[0.97] dark:text-sky-400"
                >
                  {c}
                </button>
              ))}
            </div>
          )}

          {/* input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-center gap-2 border-t border-slate-200/70 px-3 py-2.5 dark:border-white/[0.06]"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={lang === 'id' ? 'Tanya apa saja tentang aplikasi…' : 'Ask anything about the app…'}
              className="min-w-0 flex-1 rounded-full border border-slate-300 bg-slate-100/80 px-3.5 py-2 text-[12px] text-slate-900 outline-none transition-colors placeholder:text-slate-400 focus:border-sky-500 dark:border-white/10 dark:bg-white/[0.05] dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-sky-500 text-white transition-transform active:scale-95 disabled:opacity-40"
              aria-label="Send"
            >
              <SendIcon />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
