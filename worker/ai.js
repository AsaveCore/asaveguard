/* ------------------------------------------------------------------ */
/*  Shared AI provider layer — Workers edition                         */
/*                                                                     */
/*  Gives /api/explain-report and /api/assistant the SAME real-AI      */
/*  chain the Node.js edition had (lib/explainer.js → askLLM):         */
/*                                                                     */
/*    1. Google Gemini (OpenAI-compatible endpoint)                    */
/*         key: wrangler secret GEMINI_API_KEY / GOOGLE_API_KEY        */
/*              or the per-request AI Settings key saved in the UI     */
/*    2. OpenAI-compatible API (api.openai.com or a custom baseUrl)    */
/*         key: wrangler secret OPENAI_API_KEY or the per-request key  */
/*                                                                     */
/*  Every failure degrades gracefully: the caller falls back to its    */
/*  rule-based reply, so the app never breaks without API keys.        */
/* ------------------------------------------------------------------ */

const LLM_TIMEOUT_MS = 30000;

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const GEMINI_MODELS = new Set([
  /* current generation — the only family Google still opens for new keys */
  'gemini-3.5-flash',       // fast, everyday analysis (default)
  'gemini-3.5-flash-lite',  // cheapest
  'gemini-3.8-flash',       // newest
  'gemini-flash-latest',    // always-current alias
  'gemini-pro-latest',      // always-current pro alias
  /* legacy — kept for older API keys (Google closed 2.5 to new keys) */
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
]);
export const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash';
const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';

/**
 * One chat-completions call with a hard timeout.
 * @returns {Promise<{text: string, model: string}>}
 */
async function chatCompletions(url, key, model, messages) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, temperature: 0.6, messages })
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}${t ? ` — ${t.slice(0, 140)}` : ''}`);
    }
    const data = await res.json();
    const content =
      data && data.choices && data.choices[0] && data.choices[0].message
        ? data.choices[0].message.content
        : null;
    if (!content || !String(content).trim()) throw new Error('Empty AI response');
    return { text: String(content), model };
  } finally {
    clearTimeout(timer);
  }
}

/** Only https:// base URLs are allowed (blocks plain-http / non-web targets). */
function safeBase(raw, fallback) {
  const s = String(raw || '').trim().replace(/\/$/, '');
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return fallback;
    return s;
  } catch {
    return fallback;
  }
}

/** Build the ordered provider list from wrangler secrets + per-request UI settings. */
function resolveProviders(env, aiCfg) {
  const cfg = aiCfg || {};
  const pref = cfg.provider === 'openai' || cfg.provider === 'gemini' ? cfg.provider : 'auto';
  const cfgKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim().slice(0, 400) : '';
  const cfgModel = typeof cfg.model === 'string' ? cfg.model.trim().slice(0, 80) : '';

  const geminiKey = (pref === 'openai' ? '' : cfgKey) ||
    (env && (env.GEMINI_API_KEY || env.GOOGLE_API_KEY)) || '';
  const geminiModel = (cfgModel && GEMINI_MODELS.has(cfgModel) && cfgModel) || GEMINI_DEFAULT_MODEL;

  /* the OpenAI-compatible slot uses the UI key when the user explicitly
     picked "openai" OR supplied a custom base URL (e.g. Groq/OpenRouter) */
  const openaiKey = ((pref === 'openai' || cfg.baseUrl) && cfgKey) ||
    (env && env.OPENAI_API_KEY) || '';
  const openaiBase = safeBase(cfg.baseUrl, 'https://api.openai.com/v1');
  const openaiModel = (pref === 'openai' && cfgModel) || (env && env.OPENAI_MODEL) || OPENAI_DEFAULT_MODEL;

  const gemini = geminiKey
    ? { kind: 'gemini', url: `${GEMINI_BASE}/chat/completions`, key: geminiKey, model: geminiModel }
    : null;
  const openai = openaiKey
    ? { kind: 'openai', url: `${openaiBase}/chat/completions`, key: openaiKey, model: openaiModel }
    : null;

  return pref === 'openai' ? [openai, gemini] : [gemini, openai];
}

/**
 * Send an arbitrary chat through the configured AI providers, in order.
 * Returns { text, model } or null when no provider is configured — callers
 * fall back to their rule-based reply in both cases.
 * @param {object|undefined} env   Worker env (wrangler secrets may be undefined)
 * @param {object|undefined} aiCfg { provider?, model?, apiKey?, baseUrl? } from the UI
 * @param {Array<{role: string, content: string}>} messages
 */
export async function aiChat(env, aiCfg, messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  let lastErr = null;
  for (const p of resolveProviders(env, aiCfg)) {
    if (!p) continue;
    try {
      const out = await chatCompletions(p.url, p.key, p.model, messages);
      return out;
    } catch (e) {
      lastErr = e;
      console.log(`[ai] ${p.kind} (${p.model}) failed: ${e && e.message ? e.message : e}`);
    }
  }
  if (lastErr) throw lastErr; /* providers were configured but all failed */
  return null; /* no provider/key configured at all */
}

/** Pull the first balanced JSON object out of a model reply (strips code fences). */
export function extractJson(text) {
  const s = String(text || '').trim();
  const unfenced = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const start = unfenced.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < unfenced.length; i++) {
    const c = unfenced[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(unfenced.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
