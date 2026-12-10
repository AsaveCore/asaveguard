import React, { useEffect, useRef, useState } from 'react';

/* ------------------------------------------------------------------ */
/*  Robo — the AsaveGuard AI assistant mascot.                         */
/*  A cute CSS-3D robot whose head and eyes follow the mouse cursor,   */
/*  blinks, floats, and reacts to the assistant state:                 */
/*    - busy   → scanning eyes + equalizer mouth                       */
/*    - answer → happy eyes + excited wobble                           */
/*    - idle   → gaze wanders around, speech bubble greets the user    */
/*  No external dependency — pure divs, gradients and transforms.      */
/* ------------------------------------------------------------------ */

const GREETINGS = {
  id: [
    'Hai! Ada yang mau ditanya?',
    'Klik aku — aku jelaskan semua fiturnya!',
    'Butuh panduan penggunaan? Tanya saya saja!',
    'Psst… coba Security Scan, lalu tanya hasilnya ke aku.'
  ],
  en: [
    'Hi! Got a question?',
    'Click me — I will explain every feature!',
    'Need the usage guide? Just ask!',
    'Psst… try a Security Scan, then ask me about the results.'
  ]
};

const CSS = `
.asv-zone{position:fixed;bottom:14px;right:14px;z-index:50;touch-action:manipulation}
.asv-bubble{
  position:absolute;bottom:calc(100% + 6px);right:2px;max-width:190px;
  background:#fff;border:1px solid rgba(148,163,184,.4);color:#334155;
  font-size:10.5px;font-weight:600;line-height:1.35;padding:6px 10px;
  border-radius:14px 14px 4px 14px;box-shadow:0 10px 28px -10px rgba(15,23,42,.35);
  animation:asv-pop .32s cubic-bezier(.34,1.56,.64,1) both;text-align:left;
}
.dark .asv-bubble{background:#1a1e29;border-color:rgba(255,255,255,.12);color:#e4e4e7;box-shadow:0 10px 28px -10px rgba(0,0,0,.7)}
.asv-bubble::after{content:'';position:absolute;bottom:-5px;right:16px;width:9px;height:9px;background:inherit;border-right:1px solid rgba(148,163,184,.4);border-bottom:1px solid rgba(148,163,184,.4);transform:rotate(45deg)}
.dark .asv-bubble::after{border-right-color:rgba(255,255,255,.12);border-bottom-color:rgba(255,255,255,.12)}
.asv-btn{display:block;background:none;border:0;padding:0;cursor:pointer;-webkit-tap-highlight-color:transparent;perspective:340px;transform-origin:50% 100%}
.asv-btn:focus-visible{outline:2px solid #8b5cf6;outline-offset:4px;border-radius:24px}
.asv-btn.asv-excited{animation:asv-wobble .6s ease-in-out}
.asv-scale{transform:scale(.72);transform-origin:50% 100%;transition:transform .22s ease}
.asv-btn:hover .asv-scale{transform:scale(.79)}
.asv-btn:active .asv-scale{transform:scale(.67)}
.asv-robot{position:relative;width:88px;height:106px;transform-style:preserve-3d;animation:asv-float 3.4s ease-in-out infinite}

/* ---- antenna ---- */
.asv-antenna{position:absolute;top:10px;left:50%;transform:translateX(-50%);width:3px;height:13px;border-radius:2px;background:linear-gradient(#cbd5e1,#94a3b8)}
.asv-antenna-ball{position:absolute;top:1px;left:50%;transform:translateX(-50%);width:11px;height:11px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fde68a,#f59e0b 60%,#d97706);box-shadow:0 0 10px 3px rgba(245,158,11,.5);animation:asv-ping 1.8s ease-in-out infinite}

/* ---- head ---- */
.asv-head-wrap{position:absolute;top:20px;left:50%;width:64px;height:52px;margin-left:-32px;perspective:230px}
.asv-head{position:absolute;inset:0;transform-style:preserve-3d;transition:transform .16s ease-out;will-change:transform}
.asv-skull{position:absolute;inset:0;border-radius:26px;background:linear-gradient(155deg,#f8fafc 0%,#e2e8f0 52%,#c3cddd 100%);box-shadow:inset 0 -7px 10px rgba(100,116,139,.28),inset 0 3px 5px #fff,0 12px 26px -10px rgba(15,23,42,.45)}
.dark .asv-skull{background:linear-gradient(155deg,#39404f 0%,#2a303c 55%,#20242f 100%);box-shadow:inset 0 -7px 10px rgba(0,0,0,.5),inset 0 2px 4px rgba(255,255,255,.16),0 12px 26px -10px rgba(0,0,0,.65)}
.asv-skull::before{content:'';position:absolute;top:3px;left:12px;right:26px;height:10px;border-radius:50%;background:linear-gradient(rgba(255,255,255,.85),rgba(255,255,255,0));filter:blur(1px)}
.dark .asv-skull::before{background:linear-gradient(rgba(255,255,255,.22),rgba(255,255,255,0))}
.asv-face{position:absolute;left:9px;right:9px;top:7px;bottom:7px;border-radius:18px;background:linear-gradient(160deg,#1e293b,#0b1120 78%);box-shadow:inset 0 2px 7px rgba(0,0,0,.6),0 0 0 2px rgba(148,163,184,.28);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;overflow:hidden;transform:translateZ(4px)}
.dark .asv-face{box-shadow:inset 0 2px 7px rgba(0,0,0,.75),0 0 0 2px rgba(148,163,184,.22),0 0 14px rgba(56,132,255,.14)}
.asv-cheek{position:absolute;top:25px;width:8px;height:5px;border-radius:50%;background:rgba(244,114,182,.8);filter:blur(1.2px)}
.asv-cheek-l{left:5px}.asv-cheek-r{right:5px}

/* ---- eyes ---- */
.asv-eyes{display:flex;gap:9px;align-items:center;height:13px}
.asv-eye{position:relative;width:13px;height:13px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff,#dbeafe 58%,#93c5fd);box-shadow:0 0 9px rgba(147,197,253,.7);display:flex;align-items:center;justify-content:center;transition:transform .09s ease}
.asv-eye.is-blink{transform:scaleY(.1)}
.asv-pupil{width:6px;height:6px;border-radius:50%;background:#0f172a;position:relative;transition:transform .1s ease-out;will-change:transform}
.asv-pupil::after{content:'';position:absolute;top:1px;left:1.5px;width:2px;height:2px;border-radius:50%;background:#fff}
.asv-eye-happy{width:12px;height:7px;border:2.4px solid #7dd3fc;border-bottom:0;border-radius:12px 12px 0 0;box-shadow:0 -1px 6px rgba(125,211,252,.5)}
/* busy: scanning bar */
.asv-scan{width:36px;height:5px;border-radius:3px;background:linear-gradient(90deg,transparent,#7dd3fc 45%,#7dd3fc 55%,transparent);box-shadow:0 0 8px rgba(125,211,252,.6);animation:asv-scanx 1.1s ease-in-out infinite}

/* ---- mouth ---- */
.asv-mouth{display:flex;align-items:center;justify-content:center;height:9px}
.asv-smile{width:15px;height:8px;border-bottom:2.4px solid rgba(125,211,252,.95);border-radius:0 0 12px 12px;box-shadow:0 2px 7px rgba(125,211,252,.35);transition:width .18s ease}
.asv-btn:hover .asv-smile,.asv-robot.asv-open .asv-smile{width:19px}
.asv-eq{display:flex;gap:2.5px;align-items:flex-end;height:9px}
.asv-eq i{display:block;width:3px;border-radius:2px;background:#7dd3fc;animation:asv-eq .7s ease-in-out infinite}
.asv-eq i:nth-child(1){height:5px}
.asv-eq i:nth-child(2){height:9px;animation-delay:.14s}
.asv-eq i:nth-child(3){height:6px;animation-delay:.28s}

/* ---- ears ---- */
.asv-ear{position:absolute;top:13px;width:8px;height:17px;border-radius:5px;background:linear-gradient(160deg,#a78bfa,#7c3aed);box-shadow:0 0 8px rgba(139,92,246,.5),inset 0 1px 2px rgba(255,255,255,.4)}
.asv-ear-l{left:-7px;transform:translateZ(-3px)}
.asv-ear-r{right:-7px;transform:translateZ(-3px)}

/* ---- torso ---- */
.asv-torso{position:absolute;left:0;right:0;bottom:0;height:42px;transform-style:preserve-3d;transition:transform .2s ease-out;will-change:transform}
.asv-body{position:absolute;left:50%;bottom:0;width:46px;height:34px;margin-left:-23px;border-radius:16px 16px 13px 13px;background:linear-gradient(160deg,#f1f5f9,#cbd5e1 68%,#b3c0d1);box-shadow:inset 0 -5px 8px rgba(100,116,139,.32),inset 0 2px 3px #fff,0 8px 18px -8px rgba(15,23,42,.4)}
.dark .asv-body{background:linear-gradient(160deg,#333a48,#262c37 65%,#1d222c);box-shadow:inset 0 -5px 8px rgba(0,0,0,.5),inset 0 2px 3px rgba(255,255,255,.14),0 8px 18px -8px rgba(0,0,0,.6)}
.asv-core{position:absolute;left:50%;top:15px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#ddd6fe,#8b5cf6 62%,#6d28d9);box-shadow:0 0 12px 3px rgba(139,92,246,.55);animation:asv-ping 2.1s ease-in-out infinite}
.asv-arm{position:absolute;top:9px;width:10px;height:19px;border-radius:7px;background:linear-gradient(#e2e8f0,#b3c0d1);box-shadow:inset 0 1px 2px rgba(255,255,255,.6)}
.dark .asv-arm{background:linear-gradient(#3a4150,#262c37)}
.asv-arm-l{left:-3px;transform:rotate(13deg);transform-origin:50% 8%}
.asv-arm-r{right:-3px;transform:rotate(-13deg);transform-origin:50% 8%}
.asv-btn.asv-excited .asv-arm-r{animation:asv-wave .32s ease-in-out 2}

/* ---- ground shadow ---- */
.asv-shadow{position:absolute;left:50%;bottom:-8px;width:56px;height:11px;margin-left:-28px;border-radius:50%;background:radial-gradient(ellipse,rgba(15,23,42,.3),transparent 68%);animation:asv-shadow 3.4s ease-in-out infinite}
.dark .asv-shadow{background:radial-gradient(ellipse,rgba(0,0,0,.55),transparent 68%)}

/* ---- mini avatar (chat header / bubbles) ---- */
.asv-mini{position:relative;display:inline-flex;align-items:center;justify-content:center;border-radius:10px;background:linear-gradient(135deg,#8b5cf6,#38bdf8);box-shadow:0 2px 8px rgba(139,92,246,.4);flex-shrink:0}
.asv-mini-face{position:absolute;inset:15%;border-radius:8px;background:linear-gradient(160deg,#1e293b,#0b1120);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12%}
.asv-mini-eyes{display:flex;gap:14%;width:56%;justify-content:center}
.asv-mini-eyes i{display:block;width:22%;padding-bottom:22%;border-radius:50%;background:#7dd3fc;box-shadow:0 0 4px rgba(125,211,252,.9)}
.asv-mini-smile{width:34%;height:18%;border-bottom:1.6px solid rgba(125,211,252,.95);border-radius:0 0 8px 8px}

@keyframes asv-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
@keyframes asv-shadow{0%,100%{transform:scale(1);opacity:.8}50%{transform:scale(.8);opacity:.42}}
@keyframes asv-ping{0%,100%{opacity:1}50%{opacity:.4}}
@keyframes asv-pop{from{opacity:0;transform:translateY(7px) scale(.88)}to{opacity:1;transform:none}}
@keyframes asv-wobble{0%,100%{transform:rotate(0)}25%{transform:rotate(-5deg)}70%{transform:rotate(5deg)}}
@keyframes asv-wave{0%,100%{transform:rotate(-13deg)}50%{transform:rotate(-62deg)}}
@keyframes asv-scanx{0%,100%{transform:translateX(-7px);opacity:.55}50%{transform:translateX(7px);opacity:1}}
@keyframes asv-eq{0%,100%{transform:scaleY(1)}50%{transform:scaleY(.32)}}
@media (prefers-reduced-motion:reduce){
  .asv-robot,.asv-shadow,.asv-antenna-ball,.asv-core,.asv-btn.asv-excited,.asv-eq i,.asv-scan{animation:none!important}
}
`;

export default function RobotMascot({ open = false, busy = false, lang = 'id', onToggle }) {
  const rootRef = useRef(null);
  const [gaze, setGaze] = useState({ hx: 0, hy: 0, px: 0, py: 0 });
  const [blink, setBlink] = useState(false);
  const [excited, setExcited] = useState(false);
  const [bubble, setBubble] = useState(null);
  const lastMoveRef = useRef(0);
  const stateRef = useRef({ open, busy });
  stateRef.current = { open, busy };

  /* --- head + pupils track the cursor anywhere on the page --- */
  useEffect(() => {
    const onMove = (x, y) => {
      lastMoveRef.current = Date.now();
      const el = rootRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      // head centre (zone bottom-left area → head sits ~72px above the bottom)
      const cx = r.left + r.width / 2;
      const cy = r.bottom - 72;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const k = Math.min(1, dist / 420); // near cursor → subtle, far → full turn
      const ang = Math.atan2(dy, dx);
      const px = Math.cos(ang) * k;
      const py = Math.sin(ang) * k;
      setGaze({ hx: px * 26, hy: -py * 17, px, py });
    };
    const onMouse = (e) => onMove(e.clientX, e.clientY);
    const onTouch = (e) => {
      const t = e.touches && e.touches[0];
      if (t) onMove(t.clientX, t.clientY);
    };
    window.addEventListener('mousemove', onMouse, { passive: true });
    window.addEventListener('touchmove', onTouch, { passive: true });
    return () => {
      window.removeEventListener('mousemove', onMouse);
      window.removeEventListener('touchmove', onTouch);
    };
  }, []);

  /* --- idle wander: when the cursor rests, look around (up at panel when open) --- */
  useEffect(() => {
    const t = setInterval(() => {
      if (Date.now() - lastMoveRef.current < 3200) return;
      const rx = Math.random() * 2 - 1;
      const ry = Math.random() * 2 - 1;
      const up = stateRef.current.open ? 8 : 0;
      setGaze({ hx: rx * 13, hy: ry * 9 - up, px: rx * 0.5, py: ry * 0.45 - (up ? 0.3 : 0) });
    }, 2300);
    return () => clearInterval(t);
  }, []);

  /* --- blinking --- */
  useEffect(() => {
    let alive = true;
    let t;
    const loop = () => {
      t = setTimeout(() => {
        if (!alive) return;
        setBlink(true);
        setTimeout(() => alive && setBlink(false), 150);
        loop();
      }, 2600 + Math.random() * 2800);
    };
    loop();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);

  /* --- celebrate when an answer arrives --- */
  const prevBusy = useRef(busy);
  useEffect(() => {
    const was = prevBusy.current;
    prevBusy.current = busy;
    if (was && !busy) {
      setExcited(true);
      const t = setTimeout(() => setExcited(false), 1000);
      return () => clearTimeout(t);
    }
  }, [busy]);

  /* --- greeting bubble cycle --- */
  const msgIdx = useRef(0);
  useEffect(() => {
    let alive = true;
    let showT;
    let hideT;
    const schedule = (delay) => {
      showT = setTimeout(() => {
        if (!alive) return;
        const { open: o, busy: b } = stateRef.current;
        if (o || b) {
          schedule(5000);
          return;
        }
        const list = GREETINGS[lang] || GREETINGS.id;
        setBubble(list[msgIdx.current % list.length]);
        msgIdx.current += 1;
        hideT = setTimeout(() => {
          if (!alive) return;
          setBubble(null);
          schedule(8500);
        }, 3800);
      }, delay);
    };
    schedule(1500);
    return () => {
      alive = false;
      clearTimeout(showT);
      clearTimeout(hideT);
    };
  }, [lang]);

  const handleClick = () => {
    setExcited(true);
    setTimeout(() => setExcited(false), 700);
    setBubble(null);
    if (onToggle) onToggle();
  };

  const happy = excited && !busy;
  const headTransform = `rotateY(${gaze.hx.toFixed(2)}deg) rotateX(${gaze.hy.toFixed(2)}deg)`;
  const pupilTransform = `translate(${(gaze.px * 3).toFixed(2)}px, ${(gaze.py * 2.6).toFixed(2)}px)`;

  return (
    <div ref={rootRef} className="asv-zone">
      <style>{CSS}</style>

      {bubble && !open && <div className="asv-bubble">{bubble}</div>}

      <button
        type="button"
        onClick={handleClick}
        className={`asv-btn ${excited ? 'asv-excited' : ''}`}
        aria-label={lang === 'id' ? 'Buka AI Asisten' : 'Open AI assistant'}
        title={lang === 'id' ? 'AI Asisten — tanya cara pakai aplikasi' : 'AI Assistant — ask how to use the app'}
      >
        <div className="asv-scale">
          <div className={`asv-robot ${open ? 'asv-open' : ''} ${busy ? 'asv-busy' : ''}`}>
            {/* antenna */}
            <span className="asv-antenna" />
            <span className="asv-antenna-ball" />

            {/* head — follows the cursor */}
            <div className="asv-head-wrap">
              <div className="asv-head" style={{ transform: headTransform }}>
                <span className="asv-ear asv-ear-l" />
                <span className="asv-ear asv-ear-r" />
                <div className="asv-skull" />
                <div className="asv-face">
                  <span className="asv-cheek asv-cheek-l" />
                  <span className="asv-cheek asv-cheek-r" />
                  <div className="asv-eyes">
                    {busy ? (
                      <span className="asv-scan" />
                    ) : happy ? (
                      <>
                        <span className="asv-eye-happy" />
                        <span className="asv-eye-happy" />
                      </>
                    ) : (
                      <>
                        <span className={`asv-eye ${blink ? 'is-blink' : ''}`}>
                          <span className="asv-pupil" style={{ transform: pupilTransform }} />
                        </span>
                        <span className={`asv-eye ${blink ? 'is-blink' : ''}`}>
                          <span className="asv-pupil" style={{ transform: pupilTransform }} />
                        </span>
                      </>
                    )}
                  </div>
                  <div className="asv-mouth">
                    {busy ? (
                      <span className="asv-eq">
                        <i />
                        <i />
                        <i />
                      </span>
                    ) : (
                      <span className="asv-smile" />
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* torso — leans slightly with the head */}
            <div className="asv-torso" style={{ transform: `rotateY(${(gaze.hx * 0.3).toFixed(2)}deg)` }}>
              <span className="asv-arm asv-arm-l" />
              <span className="asv-arm asv-arm-r" />
              <div className="asv-body">
                <span className="asv-core" />
              </div>
            </div>
          </div>
          <div className="asv-shadow" />
        </div>
      </button>
    </div>
  );
}

/* Small static robot face used as avatar inside the chat panel */
export function MiniRobotFace({ className = 'h-8 w-8' }) {
  return (
    <span className={`asv-mini ${className}`}>
      <span className="asv-mini-face">
        <span className="asv-mini-eyes">
          <i />
          <i />
        </span>
        <span className="asv-mini-smile" />
      </span>
    </span>
  );
}
