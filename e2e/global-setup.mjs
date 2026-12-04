// Playwright globalSetup: make sure the app is actually built before the
// smoke spec launches it. `npm run test:e2e` must work on a fresh checkout,
// so a missing OR stale dist/ + dist-electron/ triggers `npm run e2e:build`
// (tsc && vite build — deliberately NOT `npm run build`, which additionally
// runs electron-builder and is far too heavy for an e2e iteration loop).

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const OUTPUTS = [
  path.join(repoRoot, 'dist', 'index.html'),
  path.join(repoRoot, 'dist-electron', 'main.js'),
  path.join(repoRoot, 'dist-electron', 'preload.js'),
];

const INPUT_DIRS = ['src', 'electron'];
const INPUT_FILES = ['index.html', 'vite.config.ts', 'package.json', 'tsconfig.json'];

function newestMtime(target) {
  const st = statSync(target);
  if (st.isDirectory()) {
    let newest = st.mtimeMs;
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      newest = Math.max(newest, newestMtime(path.join(target, entry.name)));
    }
    return newest;
  }
  return st.mtimeMs;
}

function buildIsFresh() {
  if (!OUTPUTS.every((out) => existsSync(out))) return false;
  const oldestOutput = Math.min(...OUTPUTS.map((out) => statSync(out).mtimeMs));
  const inputs = [
    ...INPUT_DIRS.map((dir) => path.join(repoRoot, dir)),
    ...INPUT_FILES.map((file) => path.join(repoRoot, file)),
  ];
  const newestInput = Math.max(...inputs.map((input) => newestMtime(input)));
  return oldestOutput >= newestInput;
}

export default function globalSetup() {
  if (buildIsFresh()) {
    console.log('[e2e] dist/ and dist-electron/ are fresh — skipping build');
    return;
  }
  console.log('[e2e] build missing or stale — running: npm run e2e:build (tsc && vite build)');
  const started = Date.now();
  execFileSync('npm', ['run', 'e2e:build'], { cwd: repoRoot, stdio: 'inherit' });
  console.log(`[e2e] build finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}
