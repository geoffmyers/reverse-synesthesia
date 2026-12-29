// Browser smoke test: drives the page with the built-in test pattern, steps
// through every mode and the arpeggiator, and fails on any page error or a mode
// that produces no notes.
//
//   npm run smoke                        # serve this folder, start Chromium
//   npm run smoke -- --url <site-url>    # test a deployed copy instead
//   npm run smoke -- --cdp <cdp-url>     # use a browser that is already running
//   npm run smoke -- --shots <dir>       # save a screenshot of every step
//
// The folder is served with the headers in `_headers`, so the test also proves
// that the Content-Security-Policy allows what the page needs. A Chromium
// started here has a fake camera, so "Start with camera" is tested too.

import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({
  options: { url: { type: 'string' }, cdp: { type: 'string' }, shots: { type: 'string' } },
});
const shotDir = opts.shots;
if (shotDir) mkdirSync(shotDir, { recursive: true });

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };

async function serve() {
  const headers = Object.fromEntries(readFileSync(join(ROOT, '_headers'), 'utf8').split('\n')
    .filter((l) => /^\s+[\w-]+:/.test(l))
    .map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
  const server = createServer(async (req, res) => {
    const path = normalize(new URL(req.url, 'http://localhost').pathname).replace(/\/$/, '/index.html');
    try {
      const body = await readFile(join(ROOT, path));
      res.writeHead(200, { ...headers, 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return server;
}

const server = opts.url ? null : await serve();
const siteUrl = opts.url ?? `http://localhost:${server.address().port}/`;
const browser = opts.cdp
  ? await chromium.connectOverCDP(opts.cdp)
  : await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
// On the live site Cloudflare injects its Web Analytics beacon, and the page's CSP
// (script-src 'self') blocks it on purpose: no third-party script on a camera page.
const EXPECTED = /static\.cloudflareinsights\.com\/beacon/;
page.on('console', (m) => { if (m.type() === 'error' && !EXPECTED.test(m.text())) errors.push(m.text()); });

const failures = [];
const wait = (ms) => page.waitForTimeout(ms);

async function sample(label, ms = 2500) {
  const seen = new Set();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const t = await page.textContent('#notes');
    for (const n of t.split(/\s+/)) if (n && n !== '·') seen.add(n);
    await wait(100);
  }
  const meters = await page.textContent('#meters');
  console.log(`${label.padEnd(28)} notes: ${[...seen].join(' ') || '(none)'}  | ${meters}`);
  if (!seen.size) failures.push(`${label}: no notes`);
  if (shotDir) await page.screenshot({ path: `${shotDir}/${label.replace(/\W+/g, '-')}.png` });
}

try {
  await page.goto(siteUrl, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('#startPattern');
  await wait(800);

  // The test pattern drifts slowly, so its frame-to-frame motion sits well under
  // the default threshold that suits a hand in front of a camera.
  const setThreshold = (v) => page.$eval('[data-key=threshold]', (el, val) => {
    el.value = val;
    el.dispatchEvent(new Event('input'));
  }, String(v));

  for (const mode of ['color', 'motion', 'centroid', 'scanner']) {
    await page.selectOption('#modeSelect', mode);
    await setThreshold(mode === 'motion' ? 0.05 : 0.18);
    await sample(`mode ${mode}`);
  }

  // The pattern's center is often bare background, so sample a wide patch.
  await page.selectOption('#modeSelect', 'center');
  await page.$eval('[data-key=sampleSize]', (el) => { el.value = '0.6'; el.dispatchEvent(new Event('input')); });
  await setThreshold(0.06);
  await sample('mode center (60% sample)', 4000);
  const voices = await page.evaluate(() => document.querySelector('#notes').textContent.trim().split(/\s+/).filter((n) => n !== '·').length);
  if (voices > 1) failures.push(`center sample: ${voices} notes at once, expected one`);
  await setThreshold(0.18);

  // Re-routed: the scanner plays each band's hue, octave from saturation.
  await page.selectOption('#modeSelect', 'scanner');
  await page.selectOption('#mapPitchSelect', 'hue');
  await page.selectOption('#mapOctaveSelect', 'saturation');
  await page.selectOption('#mapVelocitySelect', 'brightness');
  await sample('scanner routed H/S/B');
  for (const id of ['#mapPitchSelect', '#mapOctaveSelect', '#mapVelocitySelect']) await page.selectOption(id, 'auto');

  await page.selectOption('#modeSelect', 'color');
  await page.check('#arpOn');
  await sample('color + arpeggiator');
  await page.uncheck('#arpOn');

  await page.selectOption('[data-key=polyphony]', 'mono');
  await page.selectOption('#quantizeSelect', 'off');
  await page.selectOption('#modeSelect', 'centroid');
  await sample('theremin mono continuous');

  await page.click('#panic');

  if (!opts.cdp) {
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('#startCamera');
    await wait(1000);
    const status = await page.textContent('#status');
    console.log(`camera                       status: ${status}`);
    if (status !== 'camera live') failures.push(`camera: status is "${status}"`);
  }

  if (shotDir) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'networkidle' });
    await page.click('#startPattern');
    await sample('phone', 3000);
  }
} finally {
  await context.close();
  await browser.close();
  server?.close();
}

if (errors.length) failures.push(...errors.map((e) => `page error: ${e}`));
if (failures.length) {
  console.error(`FAIL\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('PASS');
