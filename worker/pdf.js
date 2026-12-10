/* ==================================================================== */
/*  AsaveGuard — minimal PDF report builder (no external dependencies)  */
/*                                                                      */
/*  GET /api/report.pdf renders the last scan report (the Durable       */
/*  Object's st.lastReport) as a clean multi-page A4 document built     */
/*  from base-14 PDF fonts only (Helvetica / Helvetica-Bold). All text  */
/*  is sanitized to ASCII so the output is byte-stable and renders      */
/*  identically in every PDF viewer.                                    */
/*                                                                      */
/*  Exports:                                                            */
/*    buildPdfReport(report) -> Uint8Array (application/pdf body)       */
/*    pdfFilename(report)    -> "AsaveGuard-Report-<host>-<ts>.pdf"     */
/* ==================================================================== */

const PAGE_W = 595;
const PAGE_H = 842;
const M_LEFT = 48;
const M_RIGHT = 48;
const M_TOP = 60;
const M_BOTTOM = 54;
const MAX_W = PAGE_W - M_LEFT - M_RIGHT;

/* Unicode used by the UI copy → closest ASCII (keeps the PDF byte-safe) */
const CHAR_MAP = {
  '–': '-', '—': '-', '−': '-',
  '\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"',
  '…': '...', '·': '*', '→': '->', '←': '<-',
  '≥': '>=', '≤': '<=', '×': 'x', '÷': '/',
  '✓': 'OK', '✗': 'X', '⚠': '[!]',
  '\u00A0': ' ', '\u200B': '', '\uFE0F': ''
};

function sanitize(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    if (CHAR_MAP[ch] !== undefined) {
      out += CHAR_MAP[ch];
      continue;
    }
    const c = ch.codePointAt(0);
    if (c === 10 || c === 13) out += ' ';
    else if (c >= 32 && c <= 126) out += ch;
    else out += '?';
  }
  return out;
}

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/* Approximate Helvetica advance width (em units) — accurate enough for
   wrapping; never lets a line overflow the printable width.            */
function textWidth(str, size, bold) {
  let w = 0;
  for (const ch of str) {
    let em = 0.5;
    if ('iljI.,:;\'|!'.includes(ch)) em = 0.28;
    else if ('mwMW'.includes(ch)) em = 0.85;
    else if (ch === ' ') em = 0.28;
    else if (/[A-HK-NOR-Z]/.test(ch)) em = bold ? 0.72 : 0.67;
    else if (/[a-z]/.test(ch)) em = bold ? 0.6 : 0.53;
    else if (/[0-9]/.test(ch)) em = 0.56;
    else if ('()-_[]/°"'.includes(ch)) em = 0.36;
    w += em;
  }
  return w * size;
}

function wrapText(str, size, bold, maxW) {
  const words = String(str ?? '').split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    if (textWidth(cand, size, bold) <= maxW || !cur) cur = cand;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [''];
}

/* The report JSON produced by runScan / runLiteScan (worker/scan-do.js):
   { target, mode, viewport, stats:{pages,pass,warn,error,clicks},
     issues:[{id,severity,title,detail,url,ts,…}], durationSec,
     engine:'lite-http'|…, liteReason, generatedAt }                  */
export function buildPdfReport(report) {
  const stats = report && report.stats ? report.stats : {};
  const issues = Array.isArray(report && report.issues) ? report.issues : [];
  const generatedAt = (report && report.generatedAt) || Date.now();
  const dateStr = `${new Date(generatedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const engine = report && report.engine === 'lite-http' ? 'Lite HTTP (no browser)' : 'Browser Rendering';
  const dur = report && report.durationSec != null ? `${report.durationSec}s` : '-';

  const pages = [];
  let cur = null;
  let y = 0;

  const newPage = () => {
    cur = [];
    pages.push(cur);
    y = PAGE_H - M_TOP;
  };
  const ensure = (h) => {
    if (y - h < M_BOTTOM + 8) newPage();
  };
  const gap = (h = 6) => {
    y -= h;
    if (y < M_BOTTOM + 8) newPage();
  };

  const draw = (str, opt = {}) => {
    const { size = 10, bold = false, color = [0, 0, 0], x = M_LEFT, gapAfter = 4, maxW = MAX_W, wrap = false } = opt;
    /* sanitize FIRST so wrapped lines are ASCII-only too (esc() alone does
       not remove Unicode — it only escapes ( ) \ )                     */
    const clean = sanitize(str);
    const lines = wrap ? wrapText(clean, size, bold, maxW) : [clean];
    for (const ln of lines) {
      ensure(size + gapAfter);
      const font = bold ? '/F2' : '/F1';
      const yy = Math.round(y * 100) / 100;
      cur.push(`BT ${font} ${size} Tf ${color.map((c) => Math.round(c * 1000) / 1000).join(' ')} rg 1 0 0 1 ${x} ${yy} Tm (${esc(ln)}) Tj ET`);
      y -= size + gapAfter;
    }
  };

  /* ---- page 1: header + summary ---- */
  newPage();
  draw('AsaveGuard', { size: 20, bold: true, color: [0.06, 0.13, 0.3], gapAfter: 2 });
  draw('QA Security & UX Test Report', { size: 13, bold: true, color: [0.25, 0.3, 0.4] });
  gap(10);
  draw(`Target: ${(report && report.target) || '-'}`, { size: 10.5, wrap: true });
  draw(`Generated: ${dateStr}`, { size: 9, color: [0.45, 0.45, 0.5] });
  draw(`Engine: ${engine}${report && report.liteReason ? ` — ${report.liteReason}` : ''}`, { size: 9, color: [0.45, 0.45, 0.5], wrap: true });
  draw(`Mode: ${(report && report.mode) || '-'}   |   Viewport: ${(report && report.viewport) || '-'}   |   Duration: ${dur}`, { size: 9, color: [0.45, 0.45, 0.5] });
  gap(8);

  const crit = issues.filter((i) => i && i.severity === 'critical').length;
  const warn = issues.filter((i) => i && i.severity === 'warning').length;
  draw('Summary', { size: 12, bold: true, color: [0.06, 0.13, 0.3] });
  draw(
    `Pages scanned: ${stats.pages ?? 0}    Passed: ${stats.pass ?? 0}    Warnings: ${warn}    Critical: ${crit}${stats.clicks != null ? `    Clicks: ${stats.clicks}` : ''}`,
    { size: 10 }
  );
  const health =
    crit > 0
      ? ['NEEDS ATTENTION — critical findings present', [0.72, 0.05, 0.05]]
      : warn > 0
        ? ['IMPROVE — warnings present, no criticals', [0.72, 0.45, 0.02]]
        : ['HEALTHY — no issues found', [0.05, 0.42, 0.2]];
  draw(`Status: ${health[0]}`, { size: 11, bold: true, color: health[1] });
  gap(10);

  /* ---- findings ---- */
  draw(`Findings (${issues.length})`, { size: 12, bold: true, color: [0.06, 0.13, 0.3] });
  if (!issues.length) {
    draw('No issues found — every check passed for this run.', { size: 10, color: [0.05, 0.42, 0.2] });
  } else {
    const sevOrder = { critical: 0, warning: 1 };
    const sorted = [...issues].sort(
      (a, b) => (sevOrder[a && a.severity] ?? 9) - (sevOrder[b && b.severity] ?? 9) || (a && a.id ? a.id : 0) - (b && b.id ? b.id : 0)
    );
    for (const it of sorted) {
      const isCrit = it && it.severity === 'critical';
      gap(4);
      draw(`[${isCrit ? 'CRITICAL' : 'WARNING'}] ${(it && it.title) || 'Issue'}`, {
        size: 10.5,
        bold: true,
        color: isCrit ? [0.72, 0.05, 0.05] : [0.72, 0.45, 0.02],
        wrap: true
      });
      if (it && it.url) draw(`URL: ${it.url}`, { size: 8.5, color: [0.45, 0.45, 0.5], wrap: true });
      if (it && it.detail) {
        draw(String(it.detail).slice(0, 700), { size: 9.5, color: [0.15, 0.15, 0.18], wrap: true, x: M_LEFT + 8 });
      }
    }
  }
  gap(10);
  draw('Generated automatically by the AsaveGuard Workers edition — asaveguard.pundify.tech', {
    size: 8.5,
    color: [0.45, 0.45, 0.5],
    wrap: true
  });

  /* ---- footers (page numbers known only after all pages exist) ---- */
  const nPages = pages.length;
  pages.forEach((ops, i) => {
    ops.push(`BT /F1 8 Tf 0.55 0.55 0.6 rg 1 0 0 1 ${M_LEFT} 30 Tm (${esc(`AsaveGuard Workers Edition - ${dateStr}`)}) Tj ET`);
    const label = `Page ${i + 1} of ${nPages}`;
    const x = Math.round(PAGE_W - M_RIGHT - textWidth(label, 8, false));
    ops.push(`BT /F1 8 Tf 0.55 0.55 0.6 rg 1 0 0 1 ${x} 30 Tm (${esc(label)}) Tj ET`);
  });

  /* ---- assemble the PDF objects ---- */
  const objs = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>'); // 1
  objs.push(null); // 2 — Pages (filled once kids are known)
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'); // 4
  const kids = [];
  pages.forEach((ops) => {
    const stream = ops.join('\n');
    const cNum = objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`) ;
    const pNum = objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cNum} 0 R >>`
    );
    kids.push(`${pNum} 0 R`);
  });
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, idx) => {
    offsets.push(out.length);
    out += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefPos = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  /* every byte is ASCII (sanitize guarantees it) → length === byte count */
  return new TextEncoder().encode(out);
}

export function pdfFilename(report) {
  let host = 'target';
  try {
    host = new URL(report && report.target).hostname.replace(/[^a-zA-Z0-9.-]+/g, '-') || 'target';
  } catch {
    host = String((report && report.target) || 'target').slice(0, 40).replace(/[^a-zA-Z0-9.-]+/g, '-') || 'target';
  }
  const d = new Date((report && report.generatedAt) || Date.now());
  const p = (n) => String(n).padStart(2, '0');
  return `AsaveGuard-Report-${host}-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}.pdf`;
}
