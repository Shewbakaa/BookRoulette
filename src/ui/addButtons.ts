import { pressSpring } from './fx';

export interface AddButtons {
  /** Dims the buttons and ignores taps (while the roulette spins or the celebration shows). */
  setDisabled(on: boolean): void;
}

const SCAN_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
  <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2M8 8v8M11 8v8M14 8v8M16.5 8v8"
    fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const SEARCH_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
  <circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.7"/>
  <path d="M15 15l5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;

/** Small round brass-outline buttons either side of Spin: Scan (left) and Search (right). */
export function createAddButtons(
  left: HTMLElement,
  right: HTMLElement,
  h: { onScan(): void; onSearch(): void },
): AddButtons {
  let disabled = false;
  const make = (host: HTMLElement, label: string, aria: string, icon: string, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'add-btn springy';
    b.setAttribute('aria-label', aria);
    b.setAttribute('aria-disabled', 'false');
    b.innerHTML = `<span class="add-btn-ring">${icon}</span><span class="add-btn-label"></span>`;
    b.querySelector('.add-btn-label')!.textContent = label;
    b.addEventListener('click', () => { if (!disabled) run(); });
    pressSpring(b.querySelector<HTMLElement>('.add-btn-ring')!);
    host.replaceChildren(b);
    return b;
  };
  const buttons = [
    make(left, 'Scan', 'Scan a book', SCAN_ICON, () => h.onScan()),
    make(right, 'Search', 'Search for a book', SEARCH_ICON, () => h.onSearch()),
  ];
  return {
    setDisabled(on) {
      disabled = on;
      for (const b of buttons) {
        b.setAttribute('aria-disabled', String(on));
        b.classList.toggle('disabled', on);
      }
    },
  };
}
