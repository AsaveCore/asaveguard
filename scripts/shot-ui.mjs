/* UI self-check: screenshot My QA Bot at mobile & desktop, both themes,
   and report horizontal overflow. */
import { chromium } from 'playwright';

const BASE = 'http://localhost:3000';
const OUT = '/tmp/ui-shots';
import fs from 'node:fs';
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

async function shoot(width, height, theme, name, actions = null) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1
  });
  const page = await ctx.newPage();
  /* sandbox may have no internet — never hang on Google Fonts */
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1200);  if (theme === 'light') {
    await page
      .locator('button[aria-label*="terang" i], button[title="Light mode"]')
      .locator('visible=true')
      .first()
      .click({ timeout: 5000 })
      .catch(() => console.log(`[${name}] theme toggle tidak ditemukan`));
  }
  if (actions) await actions(page);
  await page.waitForTimeout(700);
  const overflow = await page.evaluate(() => {
    const de = document.documentElement;
    return { scrollW: de.scrollWidth, clientW: de.clientWidth };
  });
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(
    `${name}: scrollW=${overflow.scrollW} clientW=${overflow.clientW} ${
      overflow.scrollW > overflow.clientW + 1 ? '<< OVERFLOW!' : '(no overflow)'
    }`
  );
  await ctx.close();
}

await shoot(375, 700, 'dark', 'mobile-dark');
await shoot(375, 700, 'light', 'mobile-light');
await shoot(1440, 900, 'dark', 'desktop-dark');
await shoot(1440, 900, 'light', 'desktop-light');
await shoot(1440, 900, 'dark', 'desktop-lightbox', async (page) => {
  const thumb = page.locator('article button img').first();
  if (await thumb.count()) {
    await thumb.click();
    await page.waitForTimeout(900);
  } else {
    console.log('lightbox: no screenshot thumbnail found');
  }
});
await shoot(375, 700, 'dark', 'mobile-lightbox', async (page) => {
  const thumb = page.locator('article button img').first();
  if (await thumb.count()) {
    await thumb.click();
    await page.waitForTimeout(900);
  }
});

await browser.close();
console.log('done →', OUT);
