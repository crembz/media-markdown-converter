import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { APP_BACKGROUND } from './theme';

describe('APP_BACKGROUND', () => {
  it('is a 6-digit hex colour (Electron accepts #RRGGBB)', () => {
    expect(APP_BACKGROUND).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('equals the --bg base-surface token in src/styles.css', () => {
    // Drift guard: main paints the window with this hex before the renderer's
    // stylesheet exists; if :root changes and this constant does not, launch
    // flashes the wrong colour again. Pinned against the real stylesheet.
    const css = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf-8');
    const token = css.match(/--bg:\s*(#[0-9a-fA-F]{6})\b/);
    expect(token, 'src/styles.css :root must declare a --bg hex token').not.toBeNull();
    expect(token![1].toLowerCase()).toBe(APP_BACKGROUND);
  });
});
