/* Minimal inline SVG icon set (stroke style, no external deps) */

const base = (props) => ({
  xmlns: 'http://www.w3.org/2000/svg',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  ...props
});

export const BugIcon = (p) => (
  <svg {...base(p)}>
    <path d="M8 2l1.5 2.5M16 2l-1.5 2.5" />
    <rect x="7" y="6" width="10" height="12" rx="5" />
    <path d="M2 13h5M17 13h5M4 19l3.5-2M20 19l-3.5-2M4 7l3.5 2M20 7l-3.5 2" />
  </svg>
);

export const GlobeIcon = (p) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9S14.5 18.3 12 21c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z" />
  </svg>
);

export const RadarIcon = (p) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="12" r="4.5" />
    <path d="M12 12l5.5-5.5" />
    <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const DatabaseIcon = (p) => (
  <svg {...base(p)}>
    <ellipse cx="12" cy="5.5" rx="8" ry="3" />
    <path d="M4 5.5V12c0 1.7 3.6 3 8 3s8-1.3 8-3V5.5" />
    <path d="M4 12v6.5c0 1.7 3.6 3 8 3s8-1.3 8-3V12" />
  </svg>
);


export const ShieldIcon = (p) => (
  <svg {...base(p)}>
    <path d="M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3z" />
    <path d="M9 12l2 2 4-4" />
  </svg>
);

export const CursorIcon = (p) => (
  <svg {...base(p)}>
    <path d="M4 4l6.5 16 2.3-6.8L19.6 11 4 4z" />
    <path d="M13.5 13.5L20 20" />
  </svg>
);

export const WarnIcon = (p) => (
  <svg {...base(p)}>
    <path d="M10.3 4.2L2.9 17a2 2 0 001.7 3h14.8a2 2 0 001.7-3L13.7 4.2a2 2 0 00-3.4 0z" />
    <path d="M12 9v4M12 17h.01" />
  </svg>
);

export const OctagonIcon = (p) => (
  <svg {...base(p)}>
    <path d="M7.9 2h8.2L22 7.9v8.2L16.1 22H7.9L2 16.1V7.9L7.9 2z" />
    <path d="M15 9l-6 6M9 9l6 6" />
  </svg>
);

export const PlayIcon = (p) => (
  <svg {...base(p)} fill="currentColor" stroke="none">
    <path d="M7 4.8c0-1 1.1-1.6 2-1.1l10 6.3c.8.5.8 1.6 0 2.1l-10 6.3c-.9.5-2-.1-2-1.1V4.8z" />
  </svg>
);

export const StopIcon = (p) => (
  <svg {...base(p)} fill="currentColor" stroke="none">
    <rect x="5.5" y="5.5" width="13" height="13" rx="2.5" />
  </svg>
);

export const SunIcon = (p) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="4.5" />
    <path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
  </svg>
);

export const MoonIcon = (p) => (
  <svg {...base(p)}>
    <path d="M20.5 14.5A8.5 8.5 0 1110 3.6a7 7 0 1010.5 10.9z" />
  </svg>
);

export const ChevronIcon = (p) => (
  <svg {...base(p)}>
    <path d="M6 9l6 6 6-6" />
  </svg>
);

export const CopyIcon = (p) => (
  <svg {...base(p)}>
    <rect x="9" y="9" width="12" height="12" rx="2.5" />
    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
  </svg>
);

export const CheckIcon = (p) => (
  <svg {...base(p)}>
    <path d="M20 6L9 17l-5-5" />
  </svg>
);

export const XIcon = (p) => (
  <svg {...base(p)}>
    <path d="M18 6L6 18M6 6l12 12" />
  </svg>
);

export const LockIcon = (p) => (
  <svg {...base(p)}>
    <rect x="4" y="10" width="16" height="10" rx="2.5" />
    <path d="M8 10V7a4 4 0 018 0v3" />
  </svg>
);

export const MonitorIcon = (p) => (
  <svg {...base(p)}>
    <rect x="2.5" y="4" width="19" height="13" rx="2" />
    <path d="M8 21h8M12 17v4" />
  </svg>
);

export const PhoneIcon = (p) => (
  <svg {...base(p)}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
    <path d="M11 18.5h2" />
  </svg>
);

export const ZapIcon = (p) => (
  <svg {...base(p)}>
    <path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" />
  </svg>
);

export const KeyIcon = (p) => (
  <svg {...base(p)}>
    <circle cx="8" cy="15" r="4.5" />
    <path d="M11.2 11.8L20 3M17 6l3 3M14.5 8.5l2.5 2.5" />
  </svg>
);

export const EyeIcon = (p) => (
  <svg {...base(p)}>
    <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const EyeOffIcon = (p) => (
  <svg {...base(p)}>
    <path d="M10.6 5.8A9.8 9.8 0 0112 5.5c6.5 0 10 6.5 10 6.5a17.6 17.6 0 01-2.4 3.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 6.5 10 6.5c1.6 0 3-.3 4.2-.9" />
    <path d="M9.9 9.9a3 3 0 004.2 4.2" />
    <path d="M2 2l20 20" />
  </svg>
);

export const TrashIcon = (p) => (
  <svg {...base(p)}>
    <path d="M3 6h18M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6" />
  </svg>
);

export const SparklesIcon = (p) => (
  <svg {...base(p)}>
    <path d="M12 4l1.7 4.3L18 10l-4.3 1.7L12 16l-1.7-4.3L6 10l4.3-1.7L12 4z" />
    <path d="M18.5 15l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8.8-1.9z" />
    <path d="M5 16l.6 1.4L7 18l-1.4.6L5 20l-.6-1.4L3 18l1.4-.6L5 16z" />
  </svg>
);

export const RefreshIcon = (p) => (
  <svg {...base(p)}>
    <path d="M21 12a9 9 0 11-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);

export const DownloadIcon = (p) => (
  <svg {...base(p)}>
    <path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4" />
    <path d="M7 10l5 5 5-5" />
    <path d="M12 15V3" />
  </svg>
);

/* ---- Live Monitor & Data Inspector ---- */

export const VideoIcon = (p) => (
  <svg {...base(p)}>
    <rect x="2.5" y="6" width="13" height="12" rx="2.5" />
    <path d="M15.5 10.5l5-3v9l-5-3" />
  </svg>
);

export const LinkIcon = (p) => (
  <svg {...base(p)}>
    <path d="M10 13a5 5 0 007.5.5l2.5-2.5a5 5 0 00-7-7l-1.4 1.4" />
    <path d="M14 11a5 5 0 00-7.5-.5L4 13a5 5 0 007 7l1.4-1.4" />
  </svg>
);

export const InputIcon = (p) => (
  <svg {...base(p)}>
    <rect x="2.5" y="6.5" width="19" height="11" rx="2.5" />
    <path d="M6 12h4M16.5 12h1.5" />
  </svg>
);

export const TableIcon = (p) => (
  <svg {...base(p)}>
    <rect x="3" y="4.5" width="18" height="15" rx="2" />
    <path d="M3 9.5h18M3 14.5h18M9.5 9.5v10" />
  </svg>
);

export const BracesIcon = (p) => (
  <svg {...base(p)}>
    <path d="M8 3H7a2 2 0 00-2 2v4a2 2 0 01-2 2 2 2 0 012 2v4a2 2 0 002 2h1" />
    <path d="M16 3h1a2 2 0 012 2v4a2 2 0 002 2 2 2 0 00-2 2v4a2 2 0 01-2 2h-1" />
  </svg>
);

export const ScanIcon = (p) => (
  <svg {...base(p)}>
    <path d="M3 8V5.5A2.5 2.5 0 015.5 3H8M16 3h2.5A2.5 2.5 0 0121 5.5V8M21 16v2.5a2.5 2.5 0 01-2.5 2.5H16M8 21H5.5A2.5 2.5 0 013 18.5V16" />
    <circle cx="12" cy="12" r="3" />
    <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
  </svg>
);

export const ExternalWindowIcon = (p) => (
  <svg {...base(p)}>
    <rect x="2.5" y="4" width="15" height="12" rx="2" />
    <path d="M6 20h9" />
    <path d="M17 8h4.5v8" />
    <path d="M21.5 8L14 15.5" />
  </svg>
);

/* ---- icons added by the plugin modules (native app / dev mode / chaos) ---- */

export const NativeAppIcon = (p) => (
  <svg {...base(p)}>
    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
    <path d="M10.5 18.5h3" />
    <path d="M9.5 6.5l1.5 2.2-1.5 2.2M13 8.7h2" />
  </svg>
);

export const UploadIcon = (p) => (
  <svg {...base(p)}>
    <path d="M12 15V4M12 4l-4 4M12 4l4 4" />
    <path d="M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3" />
  </svg>
);

export const TerminalIcon = (p) => (
  <svg {...base(p)}>
    <rect x="2.5" y="4" width="19" height="16" rx="2" />
    <path d="M6.5 9l2.5 3-2.5 3M12 15h5.5" />
  </svg>
);

export const DeviceIcon = (p) => (
  <svg {...base(p)}>
    <rect x="5" y="5" width="14" height="14" rx="2" />
    <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
    <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" />
  </svg>
);

export const WifiIcon = (p) => (
  <svg {...base(p)}>
    <path d="M2.5 9a15 15 0 0119 0M5.5 12.5a10.5 10.5 0 0113 0M8.5 16a6 6 0 017 0" />
    <path d="M12 19.2h.01" />
  </svg>
);

export const FlaskIcon = (p) => (
  <svg {...base(p)}>
    <path d="M9.5 3h5M10.5 3v6l-5.5 9a2 2 0 001.7 3h10.6a2 2 0 001.7-3L13.5 9V3" />
    <path d="M7.5 15h9" />
  </svg>
);

export const LogoutIcon = (p) => (
  <svg {...base(p)}>
    <path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4" />
    <path d="M16 17l5-5-5-5" />
    <path d="M21 12H9" />
  </svg>
);

export const GearIcon = (p) => (
  <svg {...base(p)}>
    <circle cx="12" cy="12" r="3.2" />
    <path d="M19.4 15a1.7 1.7 0 00.34 1.87l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1 1.55V21a2 2 0 11-4 0v-.09a1.7 1.7 0 00-1-1.55 1.7 1.7 0 00-1.87.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.7 1.7 0 00.34-1.87 1.7 1.7 0 00-1.55-1H3a2 2 0 110-4h.09a1.7 1.7 0 001.55-1 1.7 1.7 0 00-.34-1.87l-.06-.06a2 2 0 112.83-2.83l.06.06a1.7 1.7 0 001.87.34h.01a1.7 1.7 0 001-1.55V3a2 2 0 114 0v.09a1.7 1.7 0 001 1.55 1.7 1.7 0 001.87-.34l.06-.06a2 2 0 112.83 2.83l-.06.06a1.7 1.7 0 00-.34 1.87v.01a1.7 1.7 0 001.55 1H21a2 2 0 110 4h-.09a1.7 1.7 0 00-1.55 1z" />
  </svg>
);
