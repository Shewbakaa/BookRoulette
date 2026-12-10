import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./fx', () => ({ pressSpring: () => () => {} }));

import { createAddButtons } from './addButtons';

describe('createAddButtons', () => {
  let left: HTMLElement, right: HTMLElement, onScan: ReturnType<typeof vi.fn>, onSearch: ReturnType<typeof vi.fn>;
  const scan = () => left.querySelector<HTMLButtonElement>('button.add-btn')!;
  const search = () => right.querySelector<HTMLButtonElement>('button.add-btn')!;

  beforeEach(() => {
    document.body.replaceChildren();
    left = document.createElement('div');
    right = document.createElement('div');
    document.body.append(left, right);
    onScan = vi.fn();
    onSearch = vi.fn();
  });

  it('renders labelled Scan (left) and Search (right) buttons that call their handlers', () => {
    createAddButtons(left, right, { onScan, onSearch });
    expect(scan().getAttribute('aria-label')).toBe('Scan a book');
    expect(scan().textContent).toContain('Scan');
    expect(search().getAttribute('aria-label')).toBe('Search for a book');
    expect(search().textContent).toContain('Search');
    scan().click();
    search().click();
    expect(onScan).toHaveBeenCalledTimes(1);
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it('ignores taps while disabled (during a spin) and works again after', () => {
    const b = createAddButtons(left, right, { onScan, onSearch });
    b.setDisabled(true);
    expect(scan().getAttribute('aria-disabled')).toBe('true');
    scan().click();
    search().click();
    expect(onScan).not.toHaveBeenCalled();
    expect(onSearch).not.toHaveBeenCalled();
    b.setDisabled(false);
    expect(scan().getAttribute('aria-disabled')).toBe('false');
    search().click();
    expect(onSearch).toHaveBeenCalledTimes(1);
  });
});
