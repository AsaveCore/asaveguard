import { useEffect, useRef } from 'react';

/* "Matrix rain" background — strictly monochrome (black & white only).
   Falling code glyphs on a transparent canvas: white trails on the dark
   theme, black on the light theme (re-checked every frame so the theme
   toggle switches it live). The trail comes from erasing a bit of alpha
   each frame (destination-out), so the page background shows through.
   Throttled to ~20 fps, paused on hidden tabs, skipped entirely when
   the user prefers reduced motion. */
export default function MatrixRain({ className = 'opacity-[0.14] dark:opacity-[0.22]' }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    /* half-width katakana + digits + symbols — the classic rain alphabet */
    const GLYPHS = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉ0123456789<>[]{}/\\|=+*#@$%&;:';
    let w = 0;
    let h = 0;
    let cols = 0;
    let drops = [];
    let fontSize = 15;
    let raf = 0;
    let last = 0;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const resize = () => {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fontSize = w < 640 ? 13 : 15;
      cols = Math.ceil(w / fontSize);
      /* random start heights so the curtain doesn't drop in unison */
      drops = Array.from({ length: cols }, () => Math.floor((Math.random() * h) / fontSize));
      ctx.clearRect(0, 0, w, h);
    };

    const draw = (ts) => {
      raf = requestAnimationFrame(draw);
      if (ts - last < 50) return; /* ~20 fps — calm and cheap */
      last = ts;
      const dark = document.documentElement.classList.contains('dark');
      /* erase a little alpha instead of painting over: keeps the canvas
         transparent so the page background stays visible underneath */
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.075)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = `bold ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
      ctx.fillStyle = dark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.85)';
      for (let i = 0; i < cols; i++) {
        ctx.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0], i * fontSize, drops[i] * fontSize);
        if (drops[i] * fontSize > h && Math.random() > 0.975) drops[i] = 0;
        else drops[i] += 1;
      }
    };

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = 0;
        raf = requestAnimationFrame(draw);
      }
    };

    resize();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 h-full w-full ${className}`}
    />
  );
}
