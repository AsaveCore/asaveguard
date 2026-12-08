import React from 'react';
import { GlobeIcon, MonitorIcon, PhoneIcon, ZapIcon, ScanIcon, NativeAppIcon } from './icons.jsx';
import { fmtClock } from '../lib/util.js';

/* ------------------------------------------------------------------ */
/*  "Live Browser CCTV" — framed Playwright viewport feed              */
/*  macOS dots + address bar pill + LIVE SCANNING badge + cyan laser   */
/*  scanline + bottom status pills (Chromium mode & latency)           */
/* ------------------------------------------------------------------ */

function LiveBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-red-500/10 px-2.5 py-1 font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-red-600 ring-1 ring-red-500/30 dark:text-red-400">
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-70" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" />
      </span>
      Live Scanning
    </span>
  );
}

function IdleBadge({ status }) {
  const label = status === 'done' ? 'Done' : status === 'error' ? 'Error' : 'Ready';
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-slate-500/10 px-2.5 py-1 font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-slate-500 ring-1 ring-slate-400/30 dark:text-zinc-400">
      {label}
    </span>
  );
}

export default function CctvCard({ frame, activity, running, status, target, headed, latency }) {
  /* native mobile frames arrive as PNG (Appium screenshots); web frames are JPEG */
  const src = frame ? `data:image/${frame.format || 'jpeg'};base64,${frame.jpeg}` : null;
  const isNativeFeed = frame && frame.source === 'native';
  const displayUrl = (frame && frame.url) || target || '';
  const viewport = (frame && frame.viewport) || '';
  const isMobileVp = String(viewport).toLowerCase().includes('mobile');
  const progress = Math.max(0, Math.min(100, (activity && activity.progress) || 0));
  const stepLabel = (activity && activity.label) || 'Scanning…';

  return (
    <section className="card animate-slide-in overflow-hidden" aria-label="Live Browser CCTV">
      {/* window chrome */}
      <div className="flex items-center gap-2.5 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="h-2.5 w-2.5 rounded-full bg-red-500/90" />
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400/90" />
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/90" />
        </span>
        <span className="ml-1 truncate font-mono text-[10.5px] font-bold uppercase tracking-[0.14em] text-zinc-600 dark:text-zinc-400">
          Live Browser CCTV
        </span>
        <span className="ml-auto shrink-0">{running ? <LiveBadge /> : <IdleBadge status={status} />}</span>
      </div>

      {/* browser address bar pill */}
      <div className="px-4 pt-3">
        <div className="flex min-w-0 items-center gap-2 rounded-full border border-slate-200 bg-slate-100/70 px-3 py-1.5 dark:border-white/10 dark:bg-white/[0.04]">
          <GlobeIcon className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
          <span
            className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-600 dark:text-zinc-300"
            title={displayUrl}
          >
            {displayUrl || 'waiting for target…'}
          </span>
          {viewport && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-slate-500/10 px-2 py-0.5 font-mono text-[9.5px] font-bold text-slate-500 dark:text-zinc-400">
              {isMobileVp ? <PhoneIcon className="h-3 w-3" /> : <MonitorIcon className="h-3 w-3" />}
              {viewport}
            </span>
          )}
        </div>
      </div>

      {/* streamed Playwright viewport */}
      <div className="relative mx-4 mt-3 aspect-[16/10] overflow-hidden rounded-xl border border-slate-200/70 bg-charcoal-950 dark:border-white/10">
        {src ? (
          <img
            key={frame.ts}
            src={src}
            alt={`Bot browser preview — ${displayUrl}`}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <ScanIcon className="h-9 w-9 text-zinc-700" />
            <p className="text-[12.5px] font-medium text-zinc-400">
              {running ? 'Connecting to the bot browser…' : 'Live preview will appear here'}
            </p>
            <p className="text-[11px] text-zinc-600">
              {running ? 'Fetching the first frame…' : 'Press Start Test to see what the bot sees.'}
            </p>
          </div>
        )}

        {/* cyan laser scanline beam while running */}
        {running && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <div className="animate-laser absolute inset-x-0 h-[3px] bg-gradient-to-r from-transparent via-cyan-400/90 to-transparent shadow-[0_0_16px_rgba(34,211,238,0.75)]" />
          </div>
        )}

        {/* REC overlay */}
        {frame && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-charcoal-950/90 to-transparent px-3 pb-1.5 pt-6">
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold text-zinc-400">
              {running && <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-red-500" />}
              REC {fmtClock(frame.ts)}
            </span>
          </div>
        )}
      </div>

      {/* scanning progress strip */}
      {running && (
        <div className="mx-4 mt-3 rounded-xl border border-sky-500/25 bg-sky-500/[0.06] px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-60" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sky-500" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[12px] font-bold text-sky-600 dark:text-sky-300" title={stepLabel}>
              {stepLabel}
            </span>
            <span className="shrink-0 font-mono text-[10px] font-bold tabular-nums text-sky-600 dark:text-sky-300">
              {progress}%
            </span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-sky-400 to-cyan-400 transition-[width] duration-700 ease-out"
              style={{ width: `${Math.max(4, progress)}%` }}
            />
          </div>
          {activity && activity.url && (
            <p className="mt-1.5 truncate font-mono text-[10px] text-slate-500 dark:text-zinc-500" title={activity.url}>
              {activity.url}
            </p>
          )}
        </div>
      )}

      {/* bottom status pills */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        {isNativeFeed ? (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10px] font-semibold text-emerald-600 dark:text-emerald-300">
            <NativeAppIcon className="h-3.5 w-3.5" />
            {frame.device || 'Native device'} (Appium)
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[10px] font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
            <MonitorIcon className="h-3.5 w-3.5 text-sky-500 dark:text-sky-400" />
            {headed ? 'Headed Chromium' : 'Headless Chromium'}
          </span>
        )}
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[10px] font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-zinc-300">
          <ZapIcon className="h-3.5 w-3.5 text-amber-500 dark:text-amber-400" />
          Latency: {latency == null ? '—' : `${latency}ms`}
        </span>
      </div>
    </section>
  );
}
