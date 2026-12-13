// Builds files/home-snap/phone.json and desk.json: the ready-made copy of the homepage that
// slarchive.org shows at once while the full site loads behind it (see "INSTANT HOMEPAGE" in files/index.html).
//
// How: it opens the real homepage in Chrome, here on this machine, at a phone size and a desktop size,
// waits for it to finish drawing, and saves what the page ended up as (its HTML and the styles it used).
// So the copy can never drift from the real page's design: it IS the real page, photographed as HTML.
//
// Run:  node tools/home-snapshot/build.mjs            (writes the files if anything changed)
//       node tools/home-snapshot/build.mjs --check    (builds but writes nothing; says whether they are up to date)
// Needs: Node 18+, Chrome, and the playwright-core package (npm i --no-save playwright-core).
// It runs by itself on GitHub (.github/workflows/home-snapshot.yml) whenever the results or the page change.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(HERE, '../../files');
const OUT = path.join(SITE, 'home-snap');
const V = 1;                       // must match V in snap-boot (files/index.html)
const CHECK = process.argv.includes('--check');
// Two copies: phones (under 768px wide, the page's own phone/desktop break) and everything wider.
// Within each, the browser re-flows the copy to the visitor's own width, and snap-show (files/index.html) re-does the two
// things the real page measures for itself: full club names or codes in phone tables, and the crop of the season photo.
// The 768px limit must match __slSnapSize in snap-boot.
const SIZES = {
  phone: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  desk: { width: 1280, height: 900 },
};

// ---- a tiny web server for the files/ folder (page addresses fall back to index.html, like the live site) ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.xml': 'application/xml', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.join(SITE, p);
  if (!file.startsWith(SITE)) { res.writeHead(403).end(); return; }
  if (p.endsWith('/') || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(p) && !p.endsWith('/')) { res.writeHead(404).end(); return; }
    file = path.join(SITE, 'index.html');
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

// ---- fixtures still to come: the copy stands aside on those days (results arrive minute by minute then) ----
function holdDates() {
  const j = JSON.parse(fs.readFileSync(path.join(SITE, 'data.json'), 'utf8'));
  const s = Object.keys(j.seasonsData || {}).sort().pop();
  const ms = ((j.seasonsData || {})[s] || {}).matches || [];
  return ms.filter(m => /^\d{4}-\d\d-\d\d$/.test(m.date || '') && !(j.races || []).some(r => r.season === s && r.match === m.num && (r.results || []).length))
    .map(m => m.date).sort();
}

// ---- open the homepage and save what it becomes ----
// styles written into the page file itself (the copy doesn't need to carry those: they are already there)
const STATIC_STYLE_IDS = [...fs.readFileSync(path.join(SITE, 'index.html'), 'utf8').matchAll(/<style[^>]*\sid="([^"]+)"/g)].map(m => m[1]);
const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e) { try { ({ chromium } = require('playwright')); } catch (e2) { console.error('Missing the playwright-core package. Run: npm i --no-save playwright-core'); process.exit(2); } }
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
const browser = await chromium.launch({ channel: 'chrome', ...(proxy ? { proxy: { server: proxy, bypass: '127.0.0.1,localhost' } } : {}) });

async function capture(kind) {
  const ctx = await browser.newContext({ viewport: { width: SIZES[kind].width, height: SIZES[kind].height }, ...SIZES[kind],
    timezoneId: 'Europe/London', locale: 'en-GB', reducedMotion: 'reduce' });   // reduced motion: everything is drawn in its finished state
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__slNoSnap = true; });               // build from the real page, not from the last copy
  await page.route(/cloudflareinsights\.com|\/count\//, r => r.abort());       // don't count this as a visit
  const problems = [];
  page.on('pageerror', e => problems.push(String(e)));
  await page.goto(ORIGIN + '/', { waitUntil: 'load', timeout: 120000 });
  await page.waitForFunction(() => window.__slLoaded === true, null, { timeout: 120000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle', { timeout: 60000 }).catch(() => {});
  // wait until the page stops changing (two identical readings a second apart)
  let last = '', same = 0;
  for (let i = 0; i < 20 && same < 2; i++) {
    await page.waitForTimeout(1000);
    const now = await page.evaluate(() => document.getElementById('root').innerHTML.length + '|' + document.documentElement.scrollHeight);
    same = now === last ? same + 1 : 0; last = now;
  }
  const got = await page.evaluate(async inSource => {
    const live = document.getElementById('root'), root = live.cloneNode(true);
    // photos that the page crops to fit: note each photo's true size, so the copy can do the same crop before the photo has even arrived
    const liveFit = live.querySelectorAll('img[data-pos]');
    root.querySelectorAll('img[data-pos]').forEach((im, i) => { const o = liveFit[i]; if (o && o.naturalWidth) { im.setAttribute('data-nw', o.naturalWidth); im.setAttribute('data-nh', o.naturalHeight); } });
    // The small portraits are made on the fly and have temporary addresses that only work in this browser: write each drawing into the copy itself.
    for (const im of root.querySelectorAll('img[src^="blob:"]')) {
      const svg = await (await fetch(im.getAttribute('src'))).text();
      im.setAttribute('src', 'data:image/svg+xml;utf8,' + encodeURIComponent(svg));
    }
    // The sliding highlight on toggles is measured in pixels by the page; leave it out, so each toggle shows its plain
    // chosen state (which looks the same) at any screen width. The real page puts the slider back when it takes over.
    root.querySelectorAll('[data-seg]').forEach(el => { el.removeAttribute('data-seg'); [...el.style].filter(p => p.startsWith('--seg-')).forEach(p => el.style.removeProperty(p)); });
    // Charts and bars animate the first time they are seen (the "motion-charts" script, whose selectors these are). The copy shows them
    // finished and still; the real page plays them when you first scroll to them, as usual.
    root.querySelectorAll('svg[data-chart],.m-bar,.pred .bt i').forEach(el => el.setAttribute('data-mseen', ''));
    root.querySelectorAll('table[data-cn]').forEach(el => el.removeAttribute('data-cn'));   // re-measured on the visitor's own screen
    root.querySelectorAll('[style=""]').forEach(el => el.removeAttribute('style'));
    root.querySelectorAll('[data-a11y]').forEach(el => el.removeAttribute('data-a11y'));
    // The styles the page made for itself as it started up, which the copy needs before the page has started:
    // the ones Tailwind generated, and any the site's own code added (such as the little chart-film buttons').
    const tw = [...document.querySelectorAll('style')].filter(s => !s.id && /--tw-/.test(s.textContent));
    const made = [...document.querySelectorAll('style')].filter(s => tw.includes(s) || (s.id && !inSource.includes(s.id)));
    return { html: root.innerHTML, css: made.map(s => s.textContent).join('\n'), tw: tw.length, extra: made.filter(s => s.id).map(s => s.id) };
  }, STATIC_STYLE_IDS);
  await ctx.close();
  // the page gives some drawings a random name each time; number them instead so the file only changes when the page does
  const ids = new Map();
  got.html = got.html.replace(/\b(v-[^"#)\s]*?-)([a-z0-9]{5})(?=["#)])/g, (m, a, r) => { const k = a + r; if (!ids.has(k)) ids.set(k, a + 's' + ids.size); return ids.get(k); });
  // ---- checks: never publish a broken copy ----
  const fail = why => { throw new Error(`${kind}: ${why}`); };
  if (problems.length) fail('the page reported errors: ' + problems.slice(0, 3).join(' / '));
  if (got.tw !== 1 || got.css.length < 5000) fail('could not find the page styles where expected');
  if (got.html.length < 40000) fail('the page looks too small (' + got.html.length + ' characters)');
  if (/blob:/.test(got.html)) fail('the page contains temporary image addresses');
  if (!/<table/.test(got.html) || !/<nav|role="navigation"|nav-tabs/.test(got.html)) fail('the tables or the navigation are missing');
  if (/class="loading/.test(got.html)) fail('the page was still loading');
  return { v: V, hold: holdDates(), css: got.css, html: got.html };
}

let changed = 0, failed = false;
try {
  for (const kind of Object.keys(SIZES)) {
    const text = JSON.stringify(await capture(kind));
    const file = path.join(OUT, kind + '.json');
    const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (old === text) { console.log(`${kind}: up to date (${Math.round(text.length / 1024)} KB)`); continue; }
    changed++;
    if (CHECK) { console.log(`${kind}: out of date`); continue; }
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(file, text);
    console.log(`${kind}: written (${Math.round(text.length / 1024)} KB)`);
  }
} catch (e) { console.error('Not built: ' + e.message); failed = true; }
await browser.close();
server.close();
process.exit(failed ? 1 : CHECK && changed ? 3 : 0);
