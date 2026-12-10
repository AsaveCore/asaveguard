import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

/* ------------------------------------------------------------------ */
/*  PDF Test Report generator                                          */
/*  Builds a print-ready HTML report from the last run state and       */
/*  renders it to A4 PDF with the bundled headless Chromium.           */
/*  English-only output (matches the rest of the app).                 */
/* ------------------------------------------------------------------ */

const TYPE_LABEL = {
  unreachable: 'Target unreachable',
  pageerror: 'JS crash',
  crash: 'Browser crash',
  console: 'Console error',
  'network-5xx': 'Server 5xx',
  'network-4xx': 'HTTP 4xx',
  'network-fail': 'Network fail',
  slow: 'Slow response',
  overflow: 'Layout overflow',
  'no-validation': 'No validation',
  'sec-db-error': 'Database error leaked',
  'sec-sqli': 'SQL Injection',
  'sec-xss': 'Cross-site scripting (XSS)',
  'sec-file-exposed': 'Sensitive file exposed',
  'sec-db-admin': 'DB admin panel exposed',
  'sec-debug': 'Debug endpoint exposed',
  'sec-listing': 'Directory listing',
  'sec-cors': 'CORS misconfiguration',
  'sec-graphql': 'GraphQL introspection',
  'sec-header': 'Missing security header',
  'sec-cookie': 'Insecure cookie flags',
  'sec-secret': 'Secret/credential exposed',
  'sec-transport': 'No TLS (plain HTTP)',
  'sec-autocomplete': 'Password autocomplete',
  'sec-info': 'Security info'
};

const MODE_LABEL = { smoke: 'Smoke Test', chaos: 'Chaos Stress Test', security: 'Security Scan' };
const VIEWPORT_LABEL = {
  both: 'Desktop (1440px) + Mobile (390px)',
  desktop: 'Desktop only (1440px)',
  mobile: 'Mobile only (390px)'
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} at ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}:${pad(d.getSeconds())}`;
}

function fmtDuration(ms) {
  if (!ms || ms < 0) ms = 0;
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}m ${pad(s % 60)}s`;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function scoreOf(stats) {
  const pages = (stats && stats.pages) || 0;
  if (!pages) return null;
  const s = 100 - (stats.error || 0) * 12 - (stats.warn || 0) * 4;
  return Math.max(0, Math.min(100, Math.round(s)));
}

function healthOf(stats) {
  if ((stats.error || 0) > 0) return 'critical';
  if ((stats.warn || 0) > 0) return 'minor';
  return 'ok';
}

const HEALTH_TEXT = { ok: 'Ready to Use', minor: 'Minor Fixes Needed', critical: 'Critical Errors' };

function buildFileName(target, finishedAt) {
  let host = 'report';
  try {
    host = new URL(target).host.replace(/[^a-z0-9.-]+/gi, '-');
  } catch {
    /* keep default */
  }
  const d = new Date(finishedAt || Date.now());
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
  return `AsaveGuard-Report-${host}-${stamp}.pdf`;
}

/* Screenshot files are embedded as base64 data URIs so the temp HTML
   can live anywhere and the images always render. */
function collectEvidence(issues, shotsDir, max = 12, maxBytes = 2.5 * 1024 * 1024) {
  const out = [];
  for (const issue of issues) {
    if (out.length >= max) break;
    if (!issue.screenshot || !shotsDir) continue;
    try {
      const p = path.join(shotsDir, issue.screenshot);
      const st = fs.statSync(p);
      if (!st.isFile() || st.size === 0 || st.size > maxBytes) continue;
      const b64 = fs.readFileSync(p).toString('base64');
      out.push({ issue, dataUri: `data:image/png;base64,${b64}` });
    } catch {
      /* missing file → skip silently */
    }
  }
  return out;
}

function kpiTile(num, label, cls) {
  return `
    <div class="kpi">
      <div class="kpi-num ${cls}">${esc(num)}</div>
      <div class="kpi-label">${esc(label)}</div>
    </div>`;
}

function findingBlock(issue, index) {
  const critical = issue.severity === 'critical';
  return `
    <div class="finding ${critical ? 'sev-critical' : 'sev-warning'}">
      <div class="f-head">
        <span class="f-sev ${critical ? 's-critical' : 's-warning'}">${critical ? 'Critical' : 'Warning'}</span>
        <span class="f-type">${esc(TYPE_LABEL[issue.type] || issue.type)}</span>
        <span class="f-view">${esc(issue.viewport || '—')}</span>
        <span class="f-time">${esc(fmtClockOnly(issue.ts))}</span>
        <span class="f-idx">#${index + 1}</span>
      </div>
      <div class="f-title">${esc(issue.title)}</div>
      ${issue.url ? `<div class="f-url">${esc(issue.url)}</div>` : ''}
      ${issue.detail ? `<div class="f-detail">${esc(issue.detail)}</div>` : ''}
    </div>`;
}

function fmtClockOnly(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildHtml(data) {
  const { target, mode, viewportMode, startedAt, finishedAt, stats, issues, explanation, engine } = data;
  const score = scoreOf(stats);
  const health = healthOf(stats);
  const evidence = collectEvidence(issues, data.shotsDir);
  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const warningCount = issues.length - criticalCount;

  /* ----- AI summary section (optional) ----- */
  let aiSection = '';
  if (explanation && (explanation.conclusion || (explanation.problems || []).length)) {
    const problems = (explanation.problems || [])
      .map((p) => `<li><span class="dot dot-amber"></span><span>${esc(p)}</span></li>`)
      .join('');
    const suggestions = (explanation.suggestions || [])
      .map(
        (s, i) =>
          `<li><span class="f-num">${i + 1}</span><span>${esc(s)}</span></li>`
      )
      .join('');
    aiSection = `
      <section class="block">
        <h2><span class="h-ico ico-spark">✦</span> AI Summary — Plain Language</h2>
        ${explanation.conclusion ? `<p class="ai-conclusion">${esc(explanation.conclusion)}</p>` : ''}
        ${
          problems
            ? `<div class="ai-cols"><div class="ai-box ai-box-amber"><h3>Top Issues Found</h3><ul>${problems}</ul></div>
               ${suggestions ? `<div class="ai-box ai-box-green"><h3>Practical Fix Suggestions</h3><ol>${suggestions}</ol></div>` : ''}</div>`
            : ''
        }
        <p class="ai-src">${esc(explanation.source === 'ai' ? `Generated by AI${explanation.model ? ` (${explanation.model})` : ''}` : 'Local rule-based summary')}</p>
      </section>`;
  }

  /* ----- findings list ----- */
  const findingsHtml = issues.length
    ? issues.map((issue, i) => findingBlock(issue, i)).join('')
    : `<div class="clean">No issues were detected during this run — the app passed the audit.</div>`;

  /* ----- screenshot evidence ----- */
  const evidenceHtml = evidence.length
    ? `<section class="block">
        <h2><span class="h-ico ico-cam">◉</span> Screenshot Evidence (${evidence.length})</h2>
        <p class="muted-note">Full-size PNG captures are stored in the app's <code>screenshots/</code> folder; the first ${evidence.length} are embedded below.</p>
        ${evidence
          .map(
            (e) => `<figure class="shot">
              <img src="${e.dataUri}" alt="Screenshot: ${esc(e.issue.title)}" />
              <figcaption>#${e.issue.id} · ${esc(e.issue.title)}</figcaption>
            </figure>`
          )
          .join('')}
      </section>`
    : '';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { font-family: 'Segoe UI', 'Liberation Sans', 'DejaVu Sans', Arial, sans-serif; color: #0f172a; font-size: 12px; line-height: 1.45; }
  code { font-family: 'DejaVu Sans Mono', 'Liberation Mono', monospace; font-size: 10.5px; }

  /* brand strip */
  .strip { height: 6px; background: linear-gradient(90deg, #578ce1, #f8b586); }

  header { padding: 20px 0 14px; border-bottom: 2px solid #0f172a; display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; }
  .brand { display: flex; align-items: center; gap: 8px; font-weight: 800; letter-spacing: 0.12em; font-size: 11px; color: #0f172a; }
  .brand .logo { width: 26px; height: 26px; border-radius: 7px; background: linear-gradient(135deg, #578ce1, #f8b586); color: #fff; display: flex; align-items: center; justify-content: center; font-size: 14px; }
  .brand small { font-weight: 600; color: #64748b; letter-spacing: 0.02em; }
  h1 { font-size: 21px; font-weight: 800; letter-spacing: -0.01em; margin-top: 8px; }
  .gen { text-align: right; color: #64748b; font-size: 10.5px; line-height: 1.6; }
  .gen b { color: #0f172a; }

  section.block { margin-top: 16px; }
  h2 { font-size: 13px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.08em; color: #0f172a; margin-bottom: 8px; }
  h2 .h-ico { color: #0284c7; margin-right: 2px; }
  h3 { font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; margin-bottom: 6px; }

  /* config grid */
  .config { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px; margin-top: 14px; }
  .cfg { border: 1px solid #e2e8f0; border-radius: 8px; padding: 7px 9px; }
  .cfg .k { font-size: 8.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.09em; color: #64748b; }
  .cfg .v { margin-top: 2px; font-size: 11.5px; font-weight: 600; word-break: break-all; }

  /* overview */
  .overview { display: grid; grid-template-columns: 2fr 1fr; gap: 8px; }
  .kpis { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
  .kpi { border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 6px; text-align: center; }
  .kpi-num { font-size: 21px; font-weight: 800; font-family: 'DejaVu Sans Mono', monospace; }
  .kpi-label { margin-top: 3px; font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: #64748b; }
  .c-sky { color: #0284c7; } .c-green { color: #059669; } .c-amber { color: #d97706; } .c-rose { color: #e11d48; }
  .scorebox { border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 10px; text-align: center; display: flex; flex-direction: column; justify-content: center; }
  .score { font-size: 26px; font-weight: 800; font-family: 'DejaVu Sans Mono', monospace; }
  .score-label { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; color: #64748b; margin-top: 2px; }
  .badge { margin-top: 6px; display: inline-block; margin-left: auto; margin-right: auto; padding: 3px 9px; border-radius: 999px; font-size: 9px; font-weight: 800; }
  .badge-ok { background: #d1fae5; color: #047857; }
  .badge-minor { background: #fef3c7; color: #b45309; }
  .badge-critical { background: #ffe4e6; color: #be123c; }

  /* AI summary */
  .ai-conclusion { font-size: 12px; font-weight: 600; color: #1e293b; }
  .ai-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
  .ai-box { border-radius: 8px; padding: 9px 11px; }
  .ai-box-amber { background: #fffbeb; border: 1px solid #fde68a; }
  .ai-box-amber h3 { color: #b45309; }
  .ai-box-green { background: #ecfdf5; border: 1px solid #a7f3d0; }
  .ai-box-green h3 { color: #047857; }
  .ai-box ul, .ai-box ol { margin-left: 14px; }
  .ai-box li { margin-bottom: 4px; color: #334155; }
  .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: 2px; }
  .dot-amber { background: #f59e0b; }
  .f-num { display: inline-flex; width: 14px; height: 14px; border-radius: 50%; background: #d1fae5; color: #047857; font-size: 8px; font-weight: 800; align-items: center; justify-content: center; margin-right: 5px; }
  .ai-src { margin-top: 7px; font-size: 9px; color: #94a3b8; }

  /* findings */
  .finding { border: 1px solid #e2e8f0; border-left: 4px solid #f59e0b; border-radius: 7px; padding: 8px 10px; margin-bottom: 7px; break-inside: avoid; page-break-inside: avoid; }
  .finding.sev-critical { border-left-color: #e11d48; }
  .f-head { display: flex; align-items: center; gap: 7px; font-size: 9px; color: #64748b; }
  .f-sev { padding: 1.5px 7px; border-radius: 999px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; font-size: 8.5px; }
  .s-critical { background: #ffe4e6; color: #be123c; }
  .s-warning { background: #fef3c7; color: #b45309; }
  .f-type { font-weight: 700; color: #475569; }
  .f-view { background: #e0f2fe; color: #0369a1; border-radius: 4px; padding: 1px 5px; font-weight: 600; }
  .f-time { margin-left: auto; font-family: 'DejaVu Sans Mono', monospace; }
  .f-idx { font-family: 'DejaVu Sans Mono', monospace; font-weight: 700; }
  .f-title { margin-top: 4px; font-size: 12px; font-weight: 700; color: #0f172a; }
  .f-url { margin-top: 2px; font-family: 'DejaVu Sans Mono', monospace; font-size: 9.5px; color: #0369a1; word-break: break-all; }
  .f-detail { margin-top: 3px; font-size: 10.5px; color: #475569; }
  .clean { border: 1px dashed #a7f3d0; background: #ecfdf5; color: #047857; border-radius: 8px; padding: 14px; text-align: center; font-weight: 600; }

  /* evidence */
  .muted-note { font-size: 9.5px; color: #94a3b8; margin-bottom: 8px; }
  figure.shot { break-inside: avoid; page-break-inside: avoid; margin-bottom: 10px; }
  figure.shot img { width: 100%; border: 1px solid #e2e8f0; border-radius: 6px; }
  figure.shot figcaption { margin-top: 3px; font-size: 9.5px; color: #64748b; }

  /* footer note */
  .scope { margin-top: 14px; border-top: 1px solid #e2e8f0; padding-top: 8px; font-size: 9px; color: #94a3b8; line-height: 1.6; }

  .counts-line { margin-top: 6px; font-size: 10px; color: #64748b; }
</style>
</head>
<body>
  <div class="strip"></div>
  <header>
    <div>
      <div class="brand"><span class="logo">A</span> ASAVEGUARD <small>· QA TESTER</small></div>
      <h1>Web QA Test Report</h1>
    </div>
    <div class="gen">
      Generated <b>${esc(fmtDateTime(Date.now()))}</b><br/>
      Engine: ${esc(engine)}<br/>
      AsaveGuard — personal web testing &amp; QA automation
    </div>
  </header>

  <div class="config">
    <div class="cfg"><div class="k">Target URL</div><div class="v">${esc(target || '—')}</div></div>
    <div class="cfg"><div class="k">Test Mode</div><div class="v">${esc(MODE_LABEL[mode] || mode || '—')}</div></div>
    <div class="cfg"><div class="k">Test Viewport</div><div class="v">${esc(VIEWPORT_LABEL[viewportMode] || viewportMode || '—')}</div></div>
    <div class="cfg"><div class="k">Started</div><div class="v">${esc(fmtDateTime(startedAt))}</div></div>
    <div class="cfg"><div class="k">Finished</div><div class="v">${esc(fmtDateTime(finishedAt))}</div></div>
    <div class="cfg"><div class="k">Duration</div><div class="v">${esc(fmtDuration((finishedAt || Date.now()) - (startedAt || finishedAt || Date.now())))}</div></div>
  </div>

  <section class="block">
    <h2><span class="h-ico">■</span> Results Overview</h2>
    <div class="overview">
      <div class="kpis">
        ${kpiTile(stats.pages || 0, 'Pages Checked', 'c-sky')}
        ${kpiTile(stats.clicks || 0, 'Interactions', 'c-sky')}
        ${kpiTile(stats.pass || 0, 'Passed', 'c-green')}
        ${kpiTile(stats.warn || 0, 'Warnings', 'c-amber')}
        ${kpiTile(stats.error || 0, 'Critical Errors', 'c-rose')}
      </div>
      <div class="scorebox">
        <div class="score ${score == null ? '' : score >= 90 ? 'c-green' : score >= 70 ? 'c-amber' : 'c-rose'}">${score == null ? '—' : score + '%'}</div>
        <div class="score-label">QA Score</div>
        <span class="badge badge-${health}">${HEALTH_TEXT[health]}</span>
      </div>
    </div>
    <p class="counts-line">${criticalCount} critical · ${warningCount} warnings across ${stats.pages || 0} page${(stats.pages || 0) === 1 ? '' : 's'} (${stats.clicks || 0} interactions).</p>
  </section>

  ${aiSection}

  <section class="block">
    <h2><span class="h-ico">▲</span> Findings &amp; Quick Fixes (${issues.length})</h2>
    ${findingsHtml}
  </section>

  ${evidenceHtml}

  <div class="scope">
    <b>Detection scope:</b> JS runtime crashes · browser tab crashes · failed network requests (HTTP ≥ 400) ·
    slow responses (&gt; 3s) · console errors · horizontal layout overflow at 1440px &amp; 390px · forms that accept
    empty submits without validation${mode === 'chaos' ? ' · chaos edge cases (empty submit, negative numbers, 5000-char strings, XSS-ish payloads)' : ''}.
    Built-in smart filters suppress known false positives (guest session probes, dev-server HMR chatter, marquee/ticker elements, button-only forms).
    Every finding ships with a ready-to-paste AI Fix Prompt in the AsaveGuard app.
  </div>
</body>
</html>`;
}

/**
 * Generate the PDF report.
 * @param {object} data  { target, mode, viewportMode, startedAt, finishedAt, stats, issues, explanation, engine, shotsDir }
 * @returns {{ filePath: string, fileName: string }}
 */
export async function generateReportPdf(data) {
  const html = buildHtml(data);
  const stamp = Date.now();
  const tmpHtml = path.join(os.tmpdir(), `asaveguard-report-${stamp}.html`);
  const tmpPdf = path.join(os.tmpdir(), `asaveguard-report-${stamp}.pdf`);
  fs.writeFileSync(tmpHtml, html, 'utf8');

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 860 } });
    await page.goto(`file://${tmpHtml}`, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(300); // settle fonts/images
    await page.pdf({
      path: tmpPdf,
      format: 'A4',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `
        <div style="width:100%;font-size:8px;color:#94a3b8;padding:0 13mm;display:flex;justify-content:space-between;font-family:Arial,sans-serif;">
          <span>AsaveGuard (QA Tester) — Web QA Test Report</span>
          <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
        </div>`,
      margin: { top: '13mm', bottom: '15mm', left: '13mm', right: '13mm' }
    });
  } finally {
    await browser.close().catch(() => {});
    try {
      fs.unlinkSync(tmpHtml);
    } catch {
      /* noop */
    }
  }

  if (!fs.existsSync(tmpPdf) || fs.statSync(tmpPdf).size === 0) {
    throw new Error('PDF renderer produced an empty file');
  }
  return { filePath: tmpPdf, fileName: buildFileName(data.target, data.finishedAt) };
}
