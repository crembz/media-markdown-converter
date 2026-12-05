import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  APP_BACKGROUND,
  APP_BACKGROUND_LIGHT,
  TITLEBAR_COLOR,
  TITLEBAR_COLOR_LIGHT,
  TITLEBAR_SYMBOL_COLOR,
  TITLEBAR_SYMBOL_COLOR_LIGHT,
  appearanceToPatch,
  backgroundForScheme,
  resolveScheme,
  titleBarOverlayForScheme,
} from './theme';

/** Reads a `light-dark(light, dark)` token pair out of src/styles.css. */
function stylesheetTokenPair(tokenName: string): [string, string] {
  const css = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf-8');
  const match = css.match(
    new RegExp(`--${tokenName}:\\s*light-dark\\(\\s*(#[0-9a-fA-F]{6})\\s*,\\s*(#[0-9a-fA-F]{6})\\s*\\)`),
  );
  expect(match, `src/styles.css :root must declare a --${tokenName} light-dark() token pair`).not.toBeNull();
  return [match![1].toLowerCase(), match![2].toLowerCase()];
}

describe('APP_BACKGROUND', () => {
  it('are 6-digit hex colours (Electron accepts #RRGGBB)', () => {
    expect(APP_BACKGROUND).toMatch(/^#[0-9a-f]{6}$/);
    expect(APP_BACKGROUND_LIGHT).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('equal the --bg light-dark() pair in src/styles.css, dark slot last', () => {
    // Drift guard: main paints the window with these hexes before the
    // renderer's stylesheet exists; if :root changes and these constants do
    // not, launch flashes the wrong colour again. Since D7 the token is a
    // light-dark(light, dark) pair — the pin reads BOTH slots (the dark one
    // must stay the byte-identical pre-D7 Mocha base) and fails on any
    // regression to a single hex or a reordered pair.
    const css = readFileSync(join(process.cwd(), 'src', 'styles.css'), 'utf-8');
    const token = css.match(
      /--bg:\s*light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)/,
    );
    expect(token, 'src/styles.css :root must declare a --bg light-dark() token pair').not.toBeNull();
    expect(token![1].toLowerCase()).toBe(APP_BACKGROUND_LIGHT);
    expect(token![2].toLowerCase()).toBe(APP_BACKGROUND);
  });
});

describe('backgroundForScheme', () => {
  it('maps each scheme to its base token', () => {
    expect(backgroundForScheme('light')).toBe(APP_BACKGROUND_LIGHT);
    expect(backgroundForScheme('dark')).toBe(APP_BACKGROUND);
  });
});

describe('title bar overlay (PLAN.md D8)', () => {
  it('mirrors the --chrome light-dark() pair in src/styles.css', () => {
    const [light, dark] = stylesheetTokenPair('chrome');
    expect(TITLEBAR_COLOR_LIGHT).toBe(light);
    expect(TITLEBAR_COLOR).toBe(dark);
  });

  it('mirrors the --text light-dark() pair in src/styles.css', () => {
    const [light, dark] = stylesheetTokenPair('text');
    expect(TITLEBAR_SYMBOL_COLOR_LIGHT).toBe(light);
    expect(TITLEBAR_SYMBOL_COLOR).toBe(dark);
  });

  it('returns the full option set per scheme, colours and height together', () => {
    expect(titleBarOverlayForScheme('light')).toEqual({
      color: TITLEBAR_COLOR_LIGHT,
      symbolColor: TITLEBAR_SYMBOL_COLOR_LIGHT,
      height: expect.any(Number),
    });
    expect(titleBarOverlayForScheme('dark')).toEqual({
      color: TITLEBAR_COLOR,
      symbolColor: TITLEBAR_SYMBOL_COLOR,
      height: expect.any(Number),
    });
  });
});

describe('resolveScheme', () => {
  it('lets an explicit choice win over the system signal', () => {
    expect(resolveScheme('light', true)).toBe('light');
    expect(resolveScheme('light', false)).toBe('light');
    expect(resolveScheme('dark', true)).toBe('dark');
    expect(resolveScheme('dark', false)).toBe('dark');
  });

  it("follows the system signal for 'system' and for an absent field", () => {
    expect(resolveScheme('system', true)).toBe('dark');
    expect(resolveScheme('system', false)).toBe('light');
    expect(resolveScheme(undefined, true)).toBe('dark');
    expect(resolveScheme(undefined, false)).toBe('light');
  });
});

describe('appearanceToPatch', () => {
  it("omits the field entirely for 'system' (absent = today's behavior)", () => {
    const patch = appearanceToPatch('system');
    expect(patch).toEqual({});
    expect(Object.keys(patch)).not.toContain('appearance');
  });

  it('persists only an explicit choice', () => {
    expect(appearanceToPatch('light')).toEqual({ appearance: 'light' });
    expect(appearanceToPatch('dark')).toEqual({ appearance: 'dark' });
  });
});