/* ------------------------------------------------------------------ */
/*  TechLog — structured technical event collector (Dev Mode)          */
/* ------------------------------------------------------------------ */
/*  A tiny ring-buffer that every plugin module pushes structured,     */
/*  developer-oriented events into: faulted HTTP calls, canary trace   */
/*  steps, mobile logcat/syslog lines, offline toggles, hang timers.   */
/*  It is an ADDITIVE companion to the existing human-readable log     */
/*  stream — nothing existing reads or depends on it.                  */
/*                                                                     */
/*  Entry shape: { id, ts, kind, severity, text, meta }                */
/*    kind:     'http' | 'console' | 'logcat' | 'syslog' |             */
/*              'network-chaos' | 'canary' | 'mobile' | 'scenario'     */
/*    severity: 'info' | 'warning' | 'critical'                        */
/* ------------------------------------------------------------------ */

let seq = 0;

export class TechLog {
  constructor(limit = 400) {
    this.entries = [];
    this.limit = limit;
  }

  add(kind, severity, text, meta = null) {
    const entry = {
      id: ++seq,
      ts: Date.now(),
      kind,
      severity: severity === 'critical' || severity === 'warning' ? severity : 'info',
      text: String(text || '').slice(0, 500),
      meta: meta ? JSON.parse(JSON.stringify(meta)) : null
    };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    return entry;
  }

  /* convenience wrappers */
  info(kind, text, meta) {
    return this.add(kind, 'info', text, meta);
  }
  warn(kind, text, meta) {
    return this.add(kind, 'warning', text, meta);
  }
  crit(kind, text, meta) {
    return this.add(kind, 'critical', text, meta);
  }

  all() {
    return this.entries.slice();
  }

  clear() {
    this.entries = [];
  }
}
