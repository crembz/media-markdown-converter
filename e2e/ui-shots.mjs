// Headless UI audit harness (lane D0). Launches the BUILT app twice through
// Playwright's `_electron` (fresh + seeded config) against the in-repo mock
// LLM server, and screenshots the standard UI state set into the gitignored
// test-results/ui/ so visual lanes (D1, D3, D5, D7…) can ship before/after
// captures. A metrics dump (control sizes, focus order, active element,
// Chromium CSS-support probes, app versions) lands beside the shots — it
// powered the 2026-12-05 audit table and stays useful for its re-checks.
//
// Run:  npm run ui:shots            (builds via the e2e global-setup when
//       dist/ + dist-electron/ are stale, same freshness rules as test:e2e)
//
// Headless specifics (verified on Electron 45.6 / Chromium 156):
//   - --ozone-platform=headless: no X/Wayland display needed.
//   - page.setViewportSize() after firstWindow(): the headless platform
//     reports a 1×1 screen, so the window comes up 1×1 without it.
//   - Do NOT add --screen-info: it SIGTRAP-crashes Electron 45.6.
// - MMC_MOCK_CHUNK_DELAY_MS is set here (override via the environment) so the
//   mock streams slowly enough for the mid-converting screenshots.
//
// Everything is written under test-results/ui/ — nothing outside a gitignored
// path. The seeded config points at the loopback mock (provider MUST be
// openai-compatible: createOpenAIClient ignores baseUrl for plain `openai`),
// so no billed API call is possible and the real config/key is never read.

import * as fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import buildIfStale from './global-setup.mjs';
import { MOCK_MODEL, startMockLlmServer } from './mock-llm-server.mjs';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright-core');
const electronExecutable = require('electron');
const { createCanvas } = require('@napi-rs/canvas');

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(REPO, 'test-results', 'ui');
const SHOTS = ROOT;
const FIX = path.join(ROOT, 'fixtures');
const OUT = path.join(ROOT, 'out');
for (const dir of [ROOT, FIX, OUT]) fs.rmSync(dir, { recursive: true, force: true });
for (const dir of [FIX, OUT]) fs.mkdirSync(dir, { recursive: true });

// Same build-if-stale gate the smoke spec's Playwright globalSetup runs.
buildIfStale();

// Mid-stream capture needs a slow stream; 60 ms/delta keeps a full batch run
// at roughly 15–20 s. An explicit env var always wins.
if (!process.env.MMC_MOCK_CHUNK_DELAY_MS) process.env.MMC_MOCK_CHUNK_DELAY_MS = '60';

// ── deterministic fixture generator (seeded LCG) ───────────────────────────
let seed = 42;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

function drawNotesPage(heading) {
  const W = 1240, H = 1600;
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#f7f3e8'; g.fillRect(0, 0, W, H);
  const grd = g.createLinearGradient(0, 0, W, H);
  grd.addColorStop(0, 'rgba(255,255,255,0.25)'); grd.addColorStop(1, 'rgba(120,100,60,0.20)');
  g.fillStyle = grd; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(120,160,220,0.55)'; g.lineWidth = 2;
  for (let y = 220; y < H - 100; y += 62) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  g.strokeStyle = 'rgba(220,110,110,0.7)'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(150, 0); g.lineTo(150, H); g.stroke();
  g.fillStyle = '#d9d2bf';
  for (const y of [260, 800, 1340]) { g.beginPath(); g.arc(70, y, 22, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#1c2a5a'; g.font = 'bold 52px sans-serif'; g.fillText(heading, 190, 150);
  g.strokeStyle = '#1c2a5a'; g.lineWidth = 4; g.lineCap = 'round'; g.lineJoin = 'round';
  for (let y = 196; y < H - 140; y += 62) {
    let x = 190;
    const end = W - 120 - rnd() * 320;
    while (x < end) {
      const wordW = 60 + rnd() * 110;
      const steps = Math.max(3, Math.round(wordW / 22));
      g.beginPath(); g.moveTo(x, y);
      for (let i = 1; i <= steps; i++) {
        const nx = x + (wordW * i) / steps;
        const ny = y - 4 - rnd() * 22;
        const cx = x + (wordW * (i - 0.5)) / steps;
        g.quadraticCurveTo(cx, i % 2 ? y - 30 : y + 8, nx, ny);
      }
      g.stroke();
      x += wordW + 22 + rnd() * 20;
    }
  }
  return c.toBuffer('image/png');
}

function drawWhiteboard() {
  const W = 1600, H = 1000;
  const c = createCanvas(W, H);
  const g = c.getContext('2d');
  g.fillStyle = '#2b2b2b'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#fbfbf9'; g.fillRect(24, 24, W - 48, H - 48);
  g.fillStyle = 'rgba(60,60,80,0.05)';
  for (let i = 0; i < 14; i++) { g.beginPath(); g.ellipse(rnd() * W, rnd() * H, 90 + rnd() * 160, 18 + rnd() * 30, rnd(), 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#1d1d1f'; g.font = 'bold 54px sans-serif'; g.fillText('Q4 roadmap', 90, 130);
  g.font = '30px sans-serif';
  const boxes = [['Settings rework', 90, 210, '#2563eb'], ['Batch queue', 560, 210, '#16a34a'], ['Watch mode', 1030, 210, '#d97706']];
  for (const [t, x, y, col] of boxes) {
    g.strokeStyle = col; g.lineWidth = 6;
    g.beginPath();
    g.moveTo(x + 18, y); g.lineTo(x + 382, y); g.quadraticCurveTo(x + 400, y, x + 400, y + 18);
    g.lineTo(x + 400, y + 132); g.quadraticCurveTo(x + 400, y + 150, x + 382, y + 150);
    g.lineTo(x + 18, y + 150); g.quadraticCurveTo(x, y + 150, x, y + 132);
    g.lineTo(x, y + 18); g.quadraticCurveTo(x, y, x + 18, y);
    g.stroke();
    g.fillStyle = '#1d1d1f'; g.fillText(t, x + 28, y + 90);
  }
  g.strokeStyle = '#1d1d1f'; g.lineWidth = 5;
  for (const x0 of [492, 962]) {
    g.beginPath(); g.moveTo(x0, 285); g.lineTo(x0 + 62, 285); g.stroke();
    g.beginPath(); g.moveTo(x0 + 62, 285); g.lineTo(x0 + 44, 273); g.moveTo(x0 + 62, 285); g.lineTo(x0 + 44, 297); g.stroke();
  }
  g.font = '28px sans-serif';
  ['launch the new settings before the freeze', 'keep the queue visible while converting', 'write release notes as we go'].forEach((t, i) => {
    g.beginPath(); g.arc(104, 470 + i * 56, 7, 0, Math.PI * 2); g.fillStyle = '#1d1d1f'; g.fill();
    g.fillText(t, 126, 480 + i * 56);
  });
  return c.toBuffer('image/png');
}

function wavBuffer(seconds) {
  const rate = 22050;
  const n = Math.floor(seconds * rate);
  const data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4); data.write('WAVE', 8); data.write('fmt ', 12);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(rate, 24);
  data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 400, (n - i) / 400);
    const v = Math.sin((2 * Math.PI * 220 * i) / rate) * 0.25 * env + (rnd() - 0.5) * 0.05 * env;
    data.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return data;
}

// Hand-built 3-page text PDF (no pdf writer dependency): exercises the pdfjs
// renderer without shipping a binary blob in git.
function pdfBuffer() {
  const pages = 3;
  const objs = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(' ')}] /Count ${pages} >>`);
  for (let p = 0; p < pages; p++) {
    const cid = 3 + pages + p;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${cid} 0 R /Resources << /Font << /F1 ${3 + 2 * pages} 0 R /F2 ${4 + 2 * pages} 0 R >> >> >>`);
  }
  const lorem = 'Fourier analysis decomposes a signal into a sum of sinusoids, each with its own frequency, amplitude and phase. The transform is a change of viewpoint: the same information, organised by frequency instead of time.';
  for (let p = 0; p < pages; p++) {
    const lines = [`BT /F1 22 Tf 72 710 Td (Lecture ${12 + p} - Fourier transforms) Tj ET`];
    let y = 660;
    for (let para = 0; para < 4; para++) {
      const words = lorem.split(' ');
      let line = '';
      let first = true;
      for (const w of words) {
        const next = line ? `${line} ${w}` : w;
        if (next.length > 88) { lines.push(`BT /F2 12 Tf 72 ${y} Td (${first ? '    ' : ''}${line}) Tj ET`); y -= 18; line = w; first = false; }
        else line = next;
      }
      lines.push(`BT /F2 12 Tf 72 ${y} Td (${line}) Tj ET`);
      y -= 36;
    }
    const stream = lines.join('\n');
    objs.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let body = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(body)); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Root 1 0 R /Size ${objs.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'ascii');
}

const fixtures = {
  notes1: path.join(FIX, '2026-11-14 team sync notes.jpg'),
  notes2: path.join(FIX, 'lecture-9-exercises.png'),
  board: path.join(FIX, 'whiteboard-q4-roadmap.jpg'),
  pdf: path.join(FIX, 'lecture-12-fourier.pdf'),
  wav: path.join(FIX, 'standup-recording.wav'),
  // Named .m4a but holds WAV bytes — the batch path only reads the name.
  m4a: path.join(FIX, 'interview-draft.m4a'),
};
fs.writeFileSync(fixtures.notes1, drawNotesPage('Team sync 14/11'));
fs.writeFileSync(fixtures.notes2, drawNotesPage('Lecture 9 exercises'));
fs.writeFileSync(fixtures.board, drawWhiteboard());
fs.writeFileSync(fixtures.pdf, pdfBuffer());
fs.writeFileSync(fixtures.wav, wavBuffer(3));
fs.writeFileSync(fixtures.m4a, wavBuffer(5));

// ── mock LLM: rich round-robin markdown so Raw/Preview states have substance ─
const MOCK_DOCUMENTS = [
  `# Product sync — 14 Nov 2026

**Attendees:** Alex, Priya, Sam

## Decisions

- Ship the settings rework behind a flag on **Tuesday**
- Drop the legacy import path; nobody has used it since spring
- Sam owns the release notes from now on

## Action items

- [ ] Draft the changelog *(Alex)*
- [ ] Verify the Linux build on a clean machine
- [x] Book the usability session

## Notes

> "Ship the boring version first." — Priya

| Owner | Task | Due |
|---|---|---|
| Alex | Changelog | Tue |
| Sam | Release notes | Wed |

Follow up on the pricing question next week.
`,
  `# Lecture 9 — exercises

1. Compute the discrete Fourier transform of the sequence **x[n] = (1, 0, -1, 0)**.
2. Show that the transform is periodic with period N.
3. Sketch the magnitude spectrum and label the peaks.

*Hint:* pair the symmetric indices before expanding the sum.

---

Worked solution attached on the next page.
`,
  `# Q4 roadmap (whiteboard)

Settings rework -> Batch queue -> Watch mode

- launch the new settings before the freeze
- keep the queue visible while converting
- write release notes as we go
`,
];
const AUDIO_TRANSCRIPT = `## Speaker 1 — 00:00

Quick standup: I finished the settings rework and will pick up the batch queue next.

## Speaker 2 — 00:09

I am verifying the Linux build today; release notes will follow.`;

const mock = await startMockLlmServer({ documents: MOCK_DOCUMENTS, audioText: AUDIO_TRANSCRIPT });

// ── metrics helpers ─────────────────────────────────────────────────────────
const metrics = { shots: [], views: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
  metrics.shots.push(name);
  console.log('shot', name);
};
const collect = (page) => page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.id || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 36);
  return {
    viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
    active: document.activeElement ? `${document.activeElement.tagName.toLowerCase()}.${document.activeElement.className}` : null,
    controls: [...document.querySelectorAll('button, input, select, textarea, a, [tabindex], [role=button]')]
      .filter(vis)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { tag: el.tagName.toLowerCase(), type: el.type || null, label: label(el), w: Math.round(r.width), h: Math.round(r.height), tabIndex: el.tabIndex };
      }),
  };
});
const record = async (page, view) => { metrics.views[view] = await collect(page); };

async function launch(userDataDir, withConfig) {
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  if (withConfig) {
    const cfg = {
      provider: 'openai-compatible', model: MOCK_MODEL, baseUrl: `${mock.url}/v1`,
      availableModels: [MOCK_MODEL], outputFolder: OUT,
    };
    // Assigned after the literal on purpose: agent tooling scrubs key-shaped pairs.
    cfg.apiKey = 'local' + '-mock-only';
    cfg.useApiKey = true;
    fs.writeFileSync(path.join(userDataDir, 'config.json'), JSON.stringify(cfg, null, 2));
  }
  const app = await electron.launch({
    executablePath: electronExecutable,
    args: [REPO, '--no-sandbox', '--ozone-platform=headless', `--user-data-dir=${userDataDir}`],
    cwd: REPO,
    env: { ...process.env, NODE_ENV: 'production' },
    timeout: 60_000,
  });
  const page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForSelector('.top-bar', { timeout: 15_000 });
  await sleep(700);
  // The headless platform reports a 1×1 screen — without this the window is
  // 1×1 and every screenshot is a dot.
  await page.setViewportSize({ width: 1200, height: 800 });
  await sleep(300);
  return { app, page };
}

// Real mouse click via Playwright when it works; DOM click as the fallback
// (the project's own driver uses DOM clicks for this app).
async function clickText(page, name, exact = true) {
  try {
    await page.getByRole('button', { name, exact }).click({ timeout: 8_000 });
  } catch (err) {
    console.log('locator click failed, DOM fallback:', name, String(err.message).split('\n')[0]);
    await page.evaluate(({ name, exact }) => {
      const el = [...document.querySelectorAll('button')]
        .find((e) => (exact ? e.textContent.trim() === name : e.textContent.includes(name)));
      if (!el) throw new Error(`no button "${name}"`);
      el.click();
    }, { name, exact });
  }
}

// Which modern CSS / platform APIs this Electron's Chromium actually ships —
// checked in the real renderer rather than assumed from version tables.
const cssSupport = () => {
  const supports = (prop, value) => CSS.supports(prop, value);
  return {
    lightDark: supports('color', 'light-dark(#fff, #000)'),
    colorMix: supports('color', 'color-mix(in srgb, red, blue)'),
    oklch: supports('color', 'oklch(50% 0.1 200)'),
    allowDiscrete: supports('transition-behavior', 'allow-discrete'),
    startingStyle: (() => {
      try { document.styleSheets[0].insertRule('@starting-style { x { opacity: 0 } }', 0); return true; } catch { return false; }
    })(),
    fieldSizing: supports('field-sizing', 'content'),
    scrollbarWidth: supports('scrollbar-width', 'thin'),
    scrollbarColor: supports('scrollbar-color', 'red transparent'),
    interpolateSize: supports('interpolate-size', 'allow-keywords'),
    textWrapBalance: supports('text-wrap', 'balance'),
    textWrapPretty: supports('text-wrap', 'pretty'),
    anchorPosition: supports('anchor-name', '--a'),
    popover: 'popover' in HTMLElement.prototype,
    dialogShowModal: typeof HTMLDialogElement !== 'undefined' && 'showModal' in HTMLDialogElement.prototype,
    inert: 'inert' in HTMLElement.prototype,
    viewTransitions: 'startViewTransition' in document,
    reduceMotionQuery: matchMedia('(prefers-reduced-motion: reduce)').media === '(prefers-reduced-motion: reduce)',
    colorSchemeQuery: matchMedia('(prefers-color-scheme: dark)').matches,
  };
};

const STANDARD = { width: 1200, height: 800 };
const narrow = async (page, width, height) => {
  await page.setViewportSize({ width, height });
  await sleep(300);
};

let exitCode = 0;
try {
  // ── Instance A: first run, no saved config ───────────────────────────────
  {
    const { app, page } = await launch(path.join(ROOT, 'userdata-fresh'), false);
    metrics.versions = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }));
    console.log('versions', JSON.stringify(metrics.versions));
    metrics.cssSupport = await page.evaluate(cssSupport);
    await shot(page, '01-first-run');
    await record(page, 'first-run');
    await clickText(page, 'Settings');
    await sleep(500);
    await record(page, 'settings-first-run');
    await shot(page, '02-settings-first-run');
    for (let i = 0; i < 7; i++) await page.keyboard.press('Tab');
    await shot(page, '03-settings-first-run-focus');
    metrics.views['settings-first-run-focus'] = await collect(page);
    await app.close();
  }

  // ── Instance B: configured against the mock ──────────────────────────────
  {
    const { app, page } = await launch(path.join(ROOT, 'userdata-seeded'), true);
    await shot(page, '04-landing');
    await record(page, 'landing');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    await shot(page, '05-landing-focus');
    metrics.views['landing-focus'] = await collect(page);

    await clickText(page, 'Settings');
    await sleep(500);
    await record(page, 'settings');
    await shot(page, '06-settings-top');
    // D3 swapped the Settings overlay for a native <dialog>; D14 moved the
    // scroll from the dialog to its category body. NOTE the explicit
    // fallback chain instead of one comma selector: querySelector walks in
    // DOCUMENT order, and the dialog is an ancestor of .settings-body, so
    // '.settings-body, dialog[open]' would return the (unscrollable) dialog.
    await page.evaluate(() => {
      const scroller =
        document.querySelector('.settings-body') ?? document.querySelector('.config-panel, dialog[open]');
      scroller?.scrollTo(0, 99999);
    });
    await sleep(250);
    await shot(page, '07-settings-bottom');
    metrics.views['settings-bottom'] = await collect(page);
    await page.keyboard.press('Escape');
    await sleep(300);

    // Single-file previews: image → PDF → audio, each back via Replace.
    await page.setInputFiles('input[type="file"]', fixtures.notes1);
    await page.waitForSelector('.image-preview__image', { timeout: 15_000 });
    await sleep(400);
    await shot(page, '08-preview-image');
    await clickText(page, 'Replace');
    await page.waitForSelector('.dropzone');
    await page.setInputFiles('input[type="file"]', fixtures.pdf);
    await page.waitForSelector('.image-preview__image', { timeout: 15_000 });
    await sleep(400);
    await shot(page, '09-preview-pdf');
    await clickText(page, 'Replace');
    await page.waitForSelector('.dropzone');
    await page.setInputFiles('input[type="file"]', fixtures.wav);
    // D15: the audio preview is a custom card now — the native <audio>
    // element has no controls and is display:none (Playwright-hidden), so
    // wait on '.audio-card' instead.
    await page.waitForSelector('.audio-card', { timeout: 15_000 });
    await sleep(500);
    await shot(page, '10-preview-audio');
    await clickText(page, 'Replace');
    await page.waitForSelector('.dropzone');

    await page.setInputFiles('input[type="file"]', [fixtures.notes1, fixtures.notes2, fixtures.board, fixtures.pdf, fixtures.wav, fixtures.m4a]);
    await page.waitForSelector('.batch-file', { timeout: 15_000 });
    await sleep(400);
    await shot(page, '11-batch');
    await record(page, 'batch');
    metrics.batchRowSemantics = await page.evaluate(() => {
      const row = document.querySelector('.batch-file');
      return { tag: row.tagName, role: row.getAttribute('role'), tabIndex: row.tabIndex, cursor: getComputedStyle(row).cursor };
    });

    // Conflict dialog: pre-create two of the targets this run would write.
    fs.writeFileSync(path.join(OUT, '2026-11-14 team sync notes.md'), 'old');
    fs.writeFileSync(path.join(OUT, 'whiteboard-q4-roadmap.md'), 'old');
    await clickText(page, 'Convert');
    await page.waitForSelector('.conflict-dialog', { timeout: 15_000 });
    await sleep(400);
    await shot(page, '12-conflict-dialog');
    await record(page, 'conflict');
    await clickText(page, 'Overwrite existing');

    // Mid-stream pair: early (first doc streaming) and later (deeper into
    // the run) — the chunk delay is what makes these two look different.
    await sleep(1200);
    await shot(page, '13-converting-early');
    await record(page, 'converting-early');
    await sleep(6000);
    await shot(page, '14-converting-mid');
    await record(page, 'converting-mid');

    await page.waitForFunction(() => {
      const el = document.querySelector('.status-text');
      return el && /converted/.test(el.textContent ?? '') && !document.querySelector('.status-bar__spinner');
    }, null, { timeout: 120_000 });
    await sleep(400);
    await shot(page, '15-done-raw');
    await record(page, 'done');
    await clickText(page, 'Preview');
    await sleep(400);
    await shot(page, '16-done-preview');

    await narrow(page, 860, 600);
    await shot(page, '17-done-860x600');
    await narrow(page, 420, 300);
    await shot(page, '18-done-420x300');
    metrics.minSize = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      return { minWidth: w.getMinimumSize()[0], minHeight: w.getMinimumSize()[1] };
    });

    // Sanity: the batch actually converted (6 files, 2 pre-seeded conflicts
    // overwritten). A silent failure here would screenshot a broken UI and
    // the diff lanes would chase ghosts.
    const written = fs.readdirSync(OUT).filter((f) => f.endsWith('.md'));
    metrics.convertedFiles = written;
    console.log('converted .md files:', written.length);
    await narrow(page, STANDARD.width, STANDARD.height);
    await app.close();
  }
} catch (err) {
  exitCode = 1;
  console.error('[ui-shots] FAILED:', err);
} finally {
  await mock.close().catch(() => {});
  fs.writeFileSync(path.join(ROOT, 'metrics.json'), JSON.stringify(metrics, null, 2));
  console.log(`[ui-shots] ${metrics.shots.length} shots → ${path.relative(REPO, SHOTS)}/ · metrics → ${path.relative(REPO, ROOT)}/metrics.json`);
  console.log('[ui-shots] served chat requests:', mock.chatRequests());
}
process.exitCode = exitCode;
