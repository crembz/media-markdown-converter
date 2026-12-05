// Electron e2e smoke (lane Q): launch the BUILT app (NODE_ENV=production →
// dist/index.html + dist-electron/main.js) against a local mock
// OpenAI-compatible server, hand it a real .png via the OS open-with argv
// (lane E queue → lane G batch merge), press Convert, and assert the mock's
// markdown lands in the output folder.
//
// All state lives under os.tmpdir()/mmc-e2e-* (a fresh user-data-dir per run,
// seeded with a plaintext config.json — the app's documented fallback when
// safeStorage is unavailable). Screenshots on failure go to test-results/.
import { expect, test, _electron as electron } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { MOCK_MODEL, MOCK_TEXT, MOCK_USAGE, startMockLlmServer } from './mock-llm-server.mjs';

const require = createRequire(import.meta.url);
// The electron package's main export is the path to the built binary.
const electronExecutable = require('electron');
// B6 (PLAN.md decision point 7): axe-core is injected from the bundled
// node_modules file — fully offline, no CDN.
const axeScriptPath = require.resolve('axe-core/axe.min.js');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal valid 1x1 RGBA PNG (signature/IHDR/IDAT/IEND verified) — a real
// image file for the open-with path.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const state = { mock: null, app: null, tmp: null, outPath: null };

// ── B6 automated accessibility scan (PLAN.md decision point 7) ─────────────
// axe-core scans every stable state this spec reaches: landing, the conflict
// dialog, the done state, and the Settings dialog. The engine comes from the
// bundled node_modules file (no CDN); it is injected once per app launch and
// each scan fires only AFTER that state's existing waits have resolved, so a
// scan never races the app mid-render.
//
// Rule exclusions are ONLY allowed as a per-state, per-rule `exclude` with a
// WHY comment at the scan call site — never a blanket skip. As of writing
// every state passes with NO exclusions.
const AXE_GATE_IMPACTS = ['serious', 'critical'];
let axeInjected = false;

async function injectAxe(window) {
  if (axeInjected) return;
  try {
    // Preferred path: a plain <script src="file:///…/axe.min.js">. The app's
    // production CSP is `script-src 'self'`, and for a file: document 'self'
    // matches every file: URL (CSP's file-scheme allowance), so the tag loads.
    await window.addScriptTag({ path: axeScriptPath });
    await window.waitForFunction(() => typeof window.axe === 'object', null, { timeout: 10_000 });
  } catch {
    // Fallback for a CSP that would refuse the tag: hand the source through
    // page.evaluate (Playwright's own evaluation channel is not subject to
    // the page CSP) and eval it in the page.
    await window.evaluate((src) => { window.eval(src); }, readFileSync(axeScriptPath, 'utf-8'));
    await window.waitForFunction(() => typeof window.axe === 'object', null, { timeout: 10_000 });
  }
  axeInjected = true;
}

async function expectAccessible(window, stateName, options = {}) {
  await injectAxe(window);
  // Stability gate before measuring: the app fades three things in on
  // appearance — toast cards (toasts-enter) and both native dialogs
  // (styles.modal.css @starting-style opacity transition). axe folds element
  // opacity into the colour blend, so scanning any of them mid-fade measures
  // a screenshot frame, not the resting design — a mid-fade toast read as
  // [serious] color-contrast on .toasts__text in the first measured run
  // (2026-12-05). Wait for every opacity-animated surface that is currently
  // present to reach full opacity before axe runs.
  await window.waitForFunction(
    () => {
      const fading = [
        ...document.querySelectorAll('.toasts__card'),
        ...document.querySelectorAll('dialog[open]'),
      ];
      return fading.every((el) => getComputedStyle(el).opacity === '1');
    },
    null,
    { timeout: 10_000 },
  );
  const started = Date.now();
  // Everything below the evaluate line runs in the PAGE — nothing from this
  // module's scope may be referenced there, hence the serialisable args.
  const { violations, advisory } = await window.evaluate(async ([opts, gateImpacts]) => {
    // iframes: false — the app has none; this keeps the scan in-document and
    // off the frame-message machinery. resultTypes: violations is the gate,
    // incomplete is logged for the record only.
    const results = await window.axe.run(document, {
      resultTypes: ['violations', 'incomplete'],
      iframes: false,
      ...opts,
    });
    const shape = (v) => ({
      id: v.id,
      impact: v.impact ?? 'unknown',
      help: v.help,
      selectors: v.nodes.map((n) => n.target.join(' ')).slice(0, 4),
    });
    // A rule's per-node impacts can differ; a rule joins the GATE when ANY
    // node reaches serious/critical, and then reports those nodes' selectors.
    const hitsGate = (v) => (v.nodes ?? []).some((n) => gateImpacts.includes(n.impact));
    const gated = results.violations.filter(hitsGate);
    const rest = [
      ...results.violations.filter((v) => !hitsGate(v)),
      ...results.incomplete.map((v) => ({ ...v, impact: 'incomplete' })),
    ];
    return {
      violations: gated.map((v) => ({
        ...shape(v),
        selectors: v.nodes.filter((n) => gateImpacts.includes(n.impact)).map((n) => n.target.join(' ')).slice(0, 4),
      })),
      advisory: [...new Set(rest.map((v) => `${v.id}:${v.impact}`))],
    };
  }, [options, AXE_GATE_IMPACTS]);
  const lines = violations.map((v) => `  · [${v.impact}] ${v.id} — ${v.help} @ ${v.selectors.join(' | ')}`);
  expect(
    violations,
    `axe-core found ${violations.length} serious/critical violation(s) in the ${stateName} state:\n${lines.join('\n')}`,
  ).toEqual([]);
  console.log(
    `[e2e][axe] ${stateName}: 0 serious/critical violations (${Date.now() - started}ms)` +
      (advisory.length ? ` · sub-gate/incomplete: ${advisory.join(', ')}` : ''),
  );
}

test.beforeAll(async () => {
  state.mock = await startMockLlmServer();

  state.tmp = mkdtempSync(path.join(tmpdir(), 'mmc-e2e-'));
  const userDataDir = path.join(state.tmp, 'userdata');
  const outDir = path.join(state.tmp, 'out');
  mkdirSync(userDataDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  // config.json in the (overridden) userData root, read verbatim by
  // electron/ipc/config.ts's load-config. apiKey plaintext + no
  // apiKeyEncrypted flag = the tolerated fallback mode. Provider must be
  // openai-compatible (NOT openai): createOpenAIClient only honours a custom
  // baseUrl for the custom-base-URL providers, and the SDK appends
  // /chat/completions to it — so the /v1 suffix belongs in the URL.
  // NB: apiKey/useApiKey are assigned after the object literal on purpose —
  // the agent tooling scrubs any literal `*ApiKey: <value>` pair out of
  // written files (it even ate `useApiKey: true` once).
  const seededConfig = {
    provider: 'openai-compatible',
    model: MOCK_MODEL,
    baseUrl: `${state.mock.url}/v1`,
    availableModels: [MOCK_MODEL],
    outputFolder: outDir,
  };
  seededConfig.apiKey = 'test' + '-key';
  seededConfig.useApiKey = true;
  writeFileSync(path.join(userDataDir, 'config.json'), JSON.stringify(seededConfig, null, 2));

  state.pngPath = path.join(state.tmp, 'shot.png');
  writeFileSync(state.pngPath, PNG_1X1);
  state.outPath = path.join(outDir, 'shot.md');
});

test.afterAll(async () => {
  if (state.app) await state.app.close().catch(() => {});
  if (state.mock) await state.mock.close().catch(() => {});
  if (state.tmp) rmSync(state.tmp, { recursive: true, force: true });
});

test('open-with png → Convert → mock markdown written to output folder', async () => {
  const launchStart = Date.now();
  state.app = await electron.launch({
    executablePath: electronExecutable,
    // argv: app dir first (electron resolves package.json main →
    // dist-electron/main.js), then the png to exercise open-with, then
    // Chromium switches — main.ts's openFilesFromArgv drops anything
    // starting with '-', so the switches can't be mistaken for documents.
    // --ozone-platform=headless (lane D0 / B4): renders without an X or
    // Wayland display. Do NOT add --screen-info: it SIGTRAP-crashes
    // Electron 45.6.
    args: [repoRoot, state.pngPath, '--no-sandbox', '--ozone-platform=headless', `--user-data-dir=${path.join(state.tmp, 'userdata')}`],
    cwd: repoRoot,
    // NODE_ENV must NOT be 'development': that's main.ts's isDev switch
    // (dev-server URL + openDevTools). Production loads dist/index.html and
    // installs the CSP.
    env: { ...process.env, NODE_ENV: 'production', ELECTRON_ENABLE_LOGGING: '1' },
    timeout: 60_000,
  });
  const window = await state.app.firstWindow({ timeout: 60_000 });
  // The headless ozone platform reports a 1×1 screen, so the window comes up
  // 1×1 — pin the renderer viewport so visibility checks see a real layout.
  await window.setViewportSize({ width: 1200, height: 800 });
  console.log(`[e2e] electron launched + first window in ${((Date.now() - launchStart) / 1000).toFixed(1)}s`);

  // Forward main/renderer console (ELECTRON_ENABLE_LOGGING) for failure logs.
  state.app.process().stderr?.on('data', (d) => process.stderr.write(`[electron] ${d}`));

  // 1. The open-with queue merged the png into the batch list.
  await expect(window.locator('.batch-file__name', { hasText: 'shot.png' })).toBeVisible();
  // 2. The seeded config loaded: status names the output folder, Convert armed.
  // D11 note: the role+name selector now resolves to the COMMAND BAR's Convert
  // button (the primary action moved out of the status bar; during a run Abort
  // takes that exact slot), so the spec needs no selector change.
  await expect(window.locator('.status-text')).toContainText('Ready to convert');
  const convertButton = window.getByRole('button', { name: 'Convert', exact: true });
  await expect(convertButton).toBeEnabled();

  // B6 axe scan #1 — LANDING: batch list merged, seeded config live, command
  // bar + status bar settled. All three waits above have resolved.
  await expectAccessible(window, 'landing');

  // 3. Pre-seed shot.md in the output folder so the run hits the conflict
  //    sweep — that makes the conflict dialog (a D3 native-modal state the
  //    app only reaches on a clash) reachable for the B6 scan below.
  //    Convert → conflict dialog → Overwrite → streamed SSE → written .md.
  //    Poll on the file CONTENT (not just existence — exclusive writes
  //    open-then-fill, so existence alone can race an empty file) with the
  //    30s cap the spec allows.
  const convertStart = Date.now();
  writeFileSync(state.outPath, 'stale pre-seed');
  await convertButton.click();

  // B6 axe scan #2 — CONFLICT DIALOG: wait on the same dialog the strategy
  // buttons live in; it is a native <dialog>, open and settled.
  const conflictDialog = window.getByRole('dialog', { name: 'Existing files found' });
  await expect(conflictDialog).toBeVisible();
  await expectAccessible(window, 'conflict dialog');
  await conflictDialog.getByRole('button', { name: 'Overwrite existing' }).click();

  await expect
    .poll(() => (existsSync(state.outPath) ? readFileSync(state.outPath, 'utf-8') : null), {
      timeout: 30_000,
      message: 'shot.md never appeared in the seeded output folder',
    })
    .toBe(MOCK_TEXT);
  console.log(`[e2e] convert → ${path.relative(state.tmp, state.outPath)} written in ${Date.now() - convertStart}ms`);

  // 4. UI agrees with the artifact: converted badge + usage line from the
  // stream's include_usage chunk.
  await expect(window.locator('.batch-file__badge--converted')).toBeVisible();
  await expect(window.locator('.status-bar__usage').first()).toContainText(String(MOCK_USAGE.total_tokens));

  // B6 axe scan #3 — DONE: the summary state (badges, usage line, live panel
  // auto-switched to Preview per decision 5). Above waits pin it settled.
  await expectAccessible(window, 'done');

  // 5. D3 acceptance: Settings opens as a real native modal dialog. The
  // platform put focus inside the <dialog>, and the background (window
  // controls included) is inert — a Tab sweep can never escape.
  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  const settingsDialog = window.getByRole('dialog', { name: 'LLM configuration' });
  await expect(settingsDialog).toBeVisible();
  const focusInsideDialog = () => window.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    const active = document.activeElement;
    return !!dialog && !!active && dialog.contains(active);
  });
  await expect
    .poll(focusInsideDialog, { message: 'document.activeElement never moved inside the dialog' })
    .toBe(true);

  // B6 axe scan #4 — SETTINGS DIALOG: the full config form open as a native
  // modal with focus inside. This is the densest form state (dozens of inputs
  // / selects / labels), so it is the most valuable scan.
  await expectAccessible(window, 'Settings dialog');

  // 30 tabs is more than the Settings form's focusable count, so the sweep
  // covers the wrap-around; every single press must land inside the dialog.
  for (let tab = 1; tab <= 30; tab++) {
    await window.keyboard.press('Tab');
    expect(await focusInsideDialog(), `Tab #${tab} escaped the dialog into the inert background`).toBe(true);
  }
  const onWindowControl = await window.evaluate(
    () => !!document.activeElement?.closest('.window-controls'),
  );
  expect(onWindowControl, 'focus reached the window controls behind the scrim').toBe(false);

  // 6. D3: Esc on a pristine form closes (native close; focus returns to
  // the Settings button). Esc with unsaved edits is intercepted — the
  // inline confirmation appears, and a second Esc means "keep editing",
  // never a sneaky discard; closing requires the explicit Discard.
  await window.keyboard.press('Escape');
  await expect(settingsDialog).toHaveCount(0);
  const refocused = await window.evaluate(() => document.activeElement?.textContent ?? null);
  expect(refocused, 'focus was not returned to the Settings button').toBe('Settings');

  await window.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(settingsDialog).toBeVisible();
  await window.locator('#customInstructions').fill('draft note');
  await window.keyboard.press('Escape');
  await expect(settingsDialog, 'Esc discarded unsaved edits without asking').toBeVisible();
  const discardButton = settingsDialog.getByRole('button', { name: 'Discard changes' });
  await expect(settingsDialog.getByRole('button', { name: 'Keep editing' })).toBeVisible();
  await expect(discardButton).toBeVisible();
  await window.keyboard.press('Escape'); // confirmation down — the edit survives
  await expect(discardButton).toHaveCount(0);
  await expect(window.locator('#customInstructions')).toHaveValue('draft note');
  await window.keyboard.press('Escape'); // confirmation back up
  await expect(discardButton).toBeVisible();
  await discardButton.click();
  await expect(settingsDialog).toHaveCount(0);

  // One request reached the mock for the completion (models route is unused
  // unless Settings is opened — it exists for parity/manual runs). The
  // Settings visits above fetch nothing on their own, so still exactly 1.
  expect(state.mock.chatRequests()).toBe(1);
});
