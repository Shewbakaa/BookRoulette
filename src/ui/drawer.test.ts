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

  it('pads the panel by the keyboard height and leaves the backdrop full-screen (no undimmed gap)', () => {
    const sheet = openSheet({ title: 'Find a book' });
    const back = document.querySelector<HTMLElement>('.sheet-back')!;
    vv.height = 420;
    vv.offsetTop = 30;
    vv.dispatchEvent(new Event('resize'));
    expect(sheet.panel.style.getPropertyValue('--kb')).toBe(`${window.innerHeight - 450}px`);
    expect(back.style.height).toBe('');
    expect(back.style.top).toBe('');
    void sheet.close();
  });

  it('clears the keyboard padding when the keyboard closes', () => {
    const sheet = openSheet({ title: 'x' });
    vv.height = 300;
    vv.dispatchEvent(new Event('resize'));
    vv.height = window.innerHeight;
    vv.dispatchEvent(new Event('resize'));
    expect(sheet.panel.style.getPropertyValue('--kb')).toBe('0px');
    void sheet.close();
  });

  it('stops following the viewport once closed', async () => {
    const sheet = openSheet({ title: 'x' });
    const back = document.querySelector<HTMLElement>('.sheet-back')!;
    await sheet.close();
    vv.height = 300;
    vv.dispatchEvent(new Event('resize'));
    expect(back.querySelector<HTMLElement>('.sheet')!.style.getPropertyValue('--kb')).not.toBe(`${window.innerHeight - 300}px`);
  });
});
