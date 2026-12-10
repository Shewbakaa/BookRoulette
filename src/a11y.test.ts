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

// Second pass, from the independent AAA review.
const rule = (selector: string): string => {
  const i = css.indexOf(`${selector} {`);
  if (i < 0) throw new Error(`rule ${selector} not found`);
  return css.slice(i, css.indexOf('}', i));
};

describe('AAA review fixes', () => {
  it('readable text is never faded with opacity (zero-count genres, cover author)', () => {
    expect(rule('.gf-option.zero:not(.on)')).not.toMatch(/opacity/);
    expect(rule('.bc-author')).not.toMatch(/opacity/);
  });

  it('the "breathing" status text never fades below 0.85 opacity', () => {
    const kf = css.slice(css.indexOf('@keyframes breathe'), css.indexOf('}', css.indexOf('@keyframes breathe')) + 1);
    const ops = [...kf.matchAll(/opacity:\s*([\d.]+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...ops)).toBeGreaterThanOrEqual(0.85);
  });

  it('readableText always picks the ink with 7:1 or better, even for colours outside the palette', () => {
    for (const c of ['#8a8a8a', '#777777', '#a07a2a', '#c0c0c0', '#e6194b', '#ffe119']) {
      const best = Math.max(contrast('#21170a', c), contrast('#efe4cf', c));
      expect(contrast(readableText(c), c), c).toBeCloseTo(best, 5);
    }
  });

  it('focus outlines are at least 2px and never drawn inside the target', () => {
    const outlines = [...css.matchAll(/:focus(?:-visible|-within)?[^{]*\{[^}]*outline:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect(outlines.length).toBeGreaterThan(5);
    expect(outlines.filter((px) => px < 2)).toEqual([]);
    expect(css).not.toMatch(/outline-offset:\s*-/);
  });

  it('text fields have a visible focus state and a ≥3:1 underline', () => {
    expect(rule('.bf-input:focus')).not.toMatch(/outline:\s*none/);
    for (const bg of [surfaces.card, surfaces['bg-1']]) {
      expect(contrast(token('field-line'), bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it('multi-line copy uses line-height ≥ 1.5', () => {
    for (const sel of ['.backup-note', '.acct-privacy', '.list-empty', '.add-note', '.prompt-msg']) {
      const lh = /line-height:\s*([\d.]+)/.exec(rule(sel));
      expect(lh && Number(lh[1]), sel).toBeGreaterThanOrEqual(1.5);
    }
  });
});

describe('layout scales with the cover', () => {
  it('floor shadow width follows --card-w (no fixed 240px)', () => {
    const rule = css.match(/\.car-floor\s*\{[^}]*\}/)![0];
    expect(rule).toMatch(/width:\s*calc\(var\(--card-w\)/);
    expect(rule).not.toMatch(/240px/);
  });
});

describe('scanner size', () => {
  it('caps the viewfinder height so the buttons under it stay on screen', () => {
    const rule = css.match(/\.scan-cam\s*\{[^}]*\}/)![0];
    expect(rule).toMatch(/height:\s*min\(/);
  });
});

describe('sheet backdrop', () => {
  it('is dark enough that the page behind does not compete with the sheet (>= 0.8 black)', () => {
    const rule = css.match(/\.sheet-back\s*\{[^}]*\}/)![0];
    const a = Number(rule.match(/rgba\(0,\s*0,\s*0,\s*([\d.]+)\)/)![1]);
    expect(a).toBeGreaterThanOrEqual(0.8);
  });
});
