/* ------------------------------------------------------------------ */
/*  Device fingerprinting — one free quota per physical device.        */
/*                                                                     */
/*  Uses the open-source FingerprintJS agent to compute a stable       */
/*  device_id (visitorId) that works identically in desktop browsers   */
/*  and Android WebView. The id is cached in localStorage as a backup  */
/*  so the claim endpoint still receives a stable identifier if the    */
/*  agent fails (private mode, exotic browsers, blocked components).   */
/*                                                                     */
/*  After sign-in the dashboard calls claimFreeQuota() once, which     */
/*  POSTs { device_id, user_id, email } to /api/claim-free-quota.      */
/*  The Worker resolves the real account server-side from the session  */
/*  and returns { status: 'ok' | 'denied', ... } — 'denied' means the  */
/*  device was already used with another account (quota disabled).     */
/* ------------------------------------------------------------------ */
import FingerprintJS from '@fingerprintjs/fingerprintjs';

const LS_KEY = 'asvg_device_id';

let agentPromise = null;
let idPromise = null;

function lsGet() {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY)) || null;
  } catch {
    return null;
  }
}

function lsSet(v) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(v));
  } catch {
    /* private mode — backup not available */
  }
}

/* Last-resort id when FingerprintJS cannot run: reuse the backup, else
   mint a random one and persist it. */
function fallbackId() {
  let id = lsGet();
  if (!id || typeof id !== 'string') {
    try {
      id = crypto.randomUUID();
    } catch {
      id = `dev-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    }
    lsSet(id);
  }
  return id;
}

/* Stable device id — cached for the lifetime of the page. */
export function getDeviceId() {
  idPromise ||= (async () => {
    try {
      agentPromise ||= FingerprintJS.load();
      const agent = await agentPromise;
      const { visitorId } = await agent.get();
      if (visitorId) {
        lsSet(visitorId); // localStorage backup of the fingerprint
        return visitorId;
      }
    } catch {
      /* fall through to the backup below */
    }
    return fallbackId();
  })();
  return idPromise;
}

/* Ask the Worker to bind this device to the signed-in account and grant
   (or deny) the free quota. Never throws — returns a status object. */
export async function claimFreeQuota(extra = {}) {
  try {
    const device_id = await getDeviceId();
    const res = await fetch('/api/claim-free-quota', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id,
        user_id: extra.user_id || null,
        email: extra.email || null
      })
    });
    const j = await res.json().catch(() => null);
    if (!j) return { status: 'error', httpStatus: res.status };
    if (res.status === 401) return { status: 'unauthorized' };
    return j;
  } catch {
    return { status: 'error' };
  }
}
