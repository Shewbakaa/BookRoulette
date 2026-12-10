import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./fx', () => ({
  reducedMotion: () => true,
  pressSpring: () => () => {},
  afterAnim: () => Promise.resolve(),
  play: () => Promise.resolve(),
  revealList: () => {},
  sheetIn: () => Promise.resolve(),
  sheetOut: () => Promise.resolve(),
}));

const startScanner = vi.fn(() => new Promise<never>(() => {}));
vi.mock('../scanner', () => ({
  startScanner: (...a: unknown[]) => startScanner(...(a as [])),
  readPhotoIsbn: vi.fn(async () => null),
  cameraErrorMessage: () => 'no camera',
}));

import { openAddBook } from './addBook';

describe('openAddBook({ start: "search" })', () => {
  let flows: { sheet: { close(): Promise<void> } }[] = [];
  const open = (opts?: Parameters<typeof openAddBook>[0]) => { const f = openAddBook(opts); flows.push(f); return f; };
  beforeEach(() => {
    document.body.replaceChildren();
    startScanner.mockClear();
  });
  afterEach(async () => {
    for (const f of flows) await f.sheet.close();
    flows = [];
  });

  it('opens on "Find a book" with the search box focused and the camera off', () => {
    open({ start: 'search' });
    const input = document.querySelector<HTMLInputElement>('.sheet-add input[name="q"]');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(startScanner).not.toHaveBeenCalled();
    expect(document.querySelector('.sheet-add')!.textContent).toContain('Find a book');
  });

  it('reuses the open sheet instead of stacking another', () => {
    open({ start: 'search' });
    open({ start: 'search' });
    expect(document.querySelectorAll('.sheet-add').length).toBe(1);
  });

  it('still opens on the camera by default', () => {
    open();
    expect(startScanner).toHaveBeenCalledTimes(1);
  });

  it('Scan switches an open search sheet back to the camera', () => {
    open({ start: 'search' });
    open();
    expect(document.querySelectorAll('.sheet-add').length).toBe(1);
    expect(document.querySelector('.sheet-add')!.textContent).toContain('Scan a book');
    expect(startScanner).toHaveBeenCalledTimes(1);
  });

  it('Scan on an already-scanning sheet does not restart the camera', () => {
    open();
    open();
    expect(startScanner).toHaveBeenCalledTimes(1);
  });

  it('the search sheet shows only the search box and Add manually (no photo, no Scan instead)', () => {
    open({ start: 'search' });
    const t = document.querySelector('.sheet-add')!.textContent!;
    expect(t).not.toContain('Take a photo');
    expect(t).not.toContain('Scan instead');
    expect(t).toContain('Add it manually');
  });

  it('the scan sheet has no search box', () => {
    open();
    expect(document.querySelector('.sheet-add input[name="q"]')).toBeNull();
    expect(document.querySelector('.sheet-add')!.textContent).toContain('Take a photo');
  });
});
