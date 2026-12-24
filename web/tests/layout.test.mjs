// Layout in a real browser: at common laptop sizes the Ask bar, the play controls and the timeline toolbar must all
// be inside the window (the preview shrinks to fit, it never pushes them off screen).
// Uses Chrome or Edge from this computer through puppeteer-core; skips when there is none.
// Run: node --test tests/layout.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { browserPath, launch } from './browser.mjs';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const PAGES = { '/app/editor': 'editor.html' };

let server; let base; let browser;
const skip = !browserPath() && 'no Chrome or Edge found (set CHROME_PATH)';

before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x').pathname;
    if (url.startsWith('/api/')) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}'); return; }
    const file = path.join(web, PAGES[url] || decodeURIComponent(url));
    if (!file.startsWith(web)) { res.writeHead(403); res.end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await launch();
});
after(async () => { await browser?.close(); await new Promise((r) => (server ? server.close(r) : r())); });

const inside = (b, w, h) => b && b.top >= 0 && b.left >= 0 && b.bottom <= h + 0.5 && b.right <= w + 0.5 && b.width > 0 && b.height > 0;

for (const [w, h] of [[1366, 768], [1536, 864], [1920, 1080], [1366, 600], [1280, 620]]) {
  test(`editor at ${w}x${h}: Ask bar, play controls and track buttons stay on screen`, { skip }, async (t) => {
    if (!browser) return t.skip('browser could not start');
    const page = await browser.newPage();
    await page.setViewport({ width: w, height: h });
    await page.goto(`${base}/app/editor`, { waitUntil: 'networkidle0' });
    await page.waitForSelector('#ask-form');
    const m = await page.evaluate(() => {
      const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, left: b.left, bottom: b.bottom, right: b.right, width: b.width, height: b.height }; };
      return { ask: r('#ask-form'), play: r('#btn-play'), time: r('#time-now'), record: r('#btn-record'), vtrack: r('#btn-add-video-track'), atrack: r('#btn-add-audio-track'),
        import: r('#btn-import'), preview: r('#preview'), area: r('.preview-area'), scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
        headName: (document.querySelector('.tl-head-name') || {}).scrollWidth, headBox: (document.querySelector('.tl-head-name') || {}).clientWidth };
    });
    await page.close();
    assert.ok(inside(m.ask, w, h), `Ask bar is on screen: ${JSON.stringify(m.ask)}`);
    assert.ok(inside(m.play, w, h), 'play button is on screen');
    assert.ok(inside(m.time, w, h), 'timecode is on screen');
    assert.ok(inside(m.record, w, h), 'record button is on screen');
    assert.ok(inside(m.vtrack, w, h), `+ Video track is on screen: ${JSON.stringify(m.vtrack)}`);
    assert.ok(inside(m.atrack, w, h), '+ Audio track is on screen');
    assert.ok(inside(m.import, w, h), 'Import button is on screen');
    assert.ok(m.scrollW <= w && m.scrollH <= h, `the page itself does not scroll (${m.scrollW}x${m.scrollH})`);
    // the preview fits inside its area and keeps its 16:9 shape
    assert.ok(m.preview.bottom <= m.area.bottom + 0.5 && m.preview.right <= m.area.right + 0.5, 'preview fits its area');
    assert.ok(Math.abs(m.preview.width / m.preview.height - 16 / 9) < 0.02, `aspect ratio kept (${(m.preview.width / m.preview.height).toFixed(3)})`);
    assert.ok(m.headName <= m.headBox, 'track names are not cut off');
  });
}

test('below 1280 px wide the editor shows a polite message instead', { skip }, async (t) => {
  if (!browser) return t.skip('browser could not start');
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 800 });
  await page.goto(`${base}/app/editor`, { waitUntil: 'networkidle0' });
  const shown = await page.evaluate(() => { const e = document.querySelector('#small-screen'); return getComputedStyle(e).display !== 'none' && /bigger screen/.test(e.textContent); });
  await page.close();
  assert.ok(shown);
});
