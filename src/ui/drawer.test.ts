import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./fx', () => ({
  revealList: () => {},
  sheetIn: () => Promise.resolve(),
  sheetOut: () => Promise.resolve(),
}));

import { openSheet } from './drawer';

class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
}

describe('openSheet and the on-screen keyboard', () => {
  let vv: FakeViewport;
  beforeEach(() => {
    document.body.replaceChildren();
    vv = new FakeViewport();
    vi.stubGlobal('visualViewport', vv);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shrinks the backdrop to the visible area when the keyboard opens, so the sheet sits above it', () => {
    const sheet = openSheet({ title: 'Find a book' });
    const back = document.querySelector<HTMLElement>('.sheet-back')!;
    vv.height = 420;
    vv.offsetTop = 30;
    vv.dispatchEvent(new Event('resize'));
    expect(back.style.height).toBe('420px');
    expect(back.style.top).toBe('30px');
    void sheet.close();
  });

  it('stops following the viewport once closed', async () => {
    const sheet = openSheet({ title: 'x' });
    const back = document.querySelector<HTMLElement>('.sheet-back')!;
    await sheet.close();
    vv.height = 300;
    vv.dispatchEvent(new Event('resize'));
    expect(back.style.height).not.toBe('300px');
  });
});
