import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clothColor, readableText } from './ui/ringMath';

// WCAG 2.2 AAA (1.4.6): text needs 7:1. Checked against every surface text sits on.
const css = readFileSync(resolve(__dirname, 'style.css'), 'utf8');
const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(root);
  if (!m) throw new Error(`token --${name} not found`);
  return m[1];
};

const lum = (hex: string): number => {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Surfaces: page edges, page, cards/sheets, round buttons, and the lit centre of the lamp pool.
const surfaces = { 'bg-0': '#0f0d0a', 'bg-1': '#1b1712', card: '#241f18', button: '#2a241c', lamp: '#3b3226' };

describe('WCAG AAA text contrast (7:1)', () => {
  it.each(['ink', 'muted', 'dim', 'brass', 'warn'])('--%s passes 7:1 on every surface', (name) => {
    const fg = token(name);
    for (const [where, bg] of Object.entries(surfaces)) {
      expect(contrast(fg, bg), `--${name} on ${where}`).toBeGreaterThanOrEqual(7);
    }
  });

  it('dark text on brass buttons passes 7:1', () => {
    expect(contrast(token('brass-ink'), token('brass'))).toBeGreaterThanOrEqual(7);
  });

  it('titles on coloured fallback covers pass 7:1', () => {
    // Every colour a cover can be shown in: stored colours pass through clothColor first.
    for (const stored of ['#a4532f', '#2f4a3a', '#1e2a44', '#6b2430', '#a07a2a', '#3f4a52', '#4f3550', '#5b5a32', '#e6194b', '#ffe119', '#42d4f4']) {
      const c = clothColor(stored);
      expect(contrast(readableText(c), c), `title on ${c} (stored ${stored})`).toBeGreaterThanOrEqual(7);
    }
  });
});

describe('Readable sizes', () => {
  it('no text is set smaller than 13px', () => {
    const sizes = [...css.matchAll(/font(?:-size)?:[^;]*?(\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    const tooSmall = sizes.filter((px) => px < 13);
    expect(tooSmall).toEqual([]);
  });
});
