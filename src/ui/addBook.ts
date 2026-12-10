import type { Book, BookInput } from '../types';
import { colorFor, store } from '../store';
import { lookupIsbn, searchBooks } from '../lookup';
import { MSG, classifyQuery, resolveScan } from '../addFlow';
import { cameraErrorMessage, readPhotoIsbn, startScanner } from '../scanner';
import { bookCard, miniCover } from './bookCard';
import { bookForm } from './bookForm';
import { openSheet, type Sheet } from './drawer';
import { pressSpring, reducedMotion } from './fx';
import { toast } from './toast';

interface Flow {
  sheet: Sheet;
  /** Runs a code exactly as if the camera had read it. */
  handle(raw: string): Promise<void>;
  /** Switches to the search view (search box focused, camera off). */
  showSearch(): void;
  /** Switches to the camera view, unless it is already showing. */
  showScan(): void;
}

let current: Flow | null = null;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const btn = (cls: string, text: string): HTMLButtonElement => {
  const b = el('button', `btn ${cls}`, text);
  b.type = 'button';
  if (cls.includes('btn-primary')) {
    b.classList.add('springy'); // Motion owns the press scale, not CSS :active
    pressSpring(b);
  }
  return b;
};

/** The new card flies from the form preview into the carousel. Skipped under reduced motion. */
function flyToRing(from: Element | null, book: Book): void {
  if (reducedMotion() || !from) return;
  const target = document.querySelector('#carousel .car-stage') ?? document.querySelector('#carousel');
  if (!target) return;
  const a = from.getBoundingClientRect();
  const b = target.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const card = bookCard(book);
  card.classList.add('fly-card');
  card.style.left = `${a.left}px`;
  card.style.top = `${a.top}px`;
  card.style.width = `${a.width}px`;
  card.style.height = `${a.height}px`;
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  card.style.setProperty('--dx', `${dx}px`);
  card.style.setProperty('--dy', `${dy}px`);
  document.body.append(card);
  card.addEventListener('animationend', () => card.remove(), { once: true });
  window.setTimeout(() => card.remove(), 1400);
}

/**
 * Opens the Add book sheet. With `isbn`, skips the camera and handles that code directly.
 * `start: 'search'` opens on the search box (keyboard up) instead of the camera.
 */
export function openAddBook(opts: { isbn?: string; start?: 'scan' | 'search' } = {}): Flow {
  if (current && !current.sheet.closed) {
    if (opts.isbn) void current.handle(opts.isbn);
    else if (opts.start === 'search') current.showSearch();
    else current.showScan();
    return current;
  }

  let stopCam: (() => Promise<void>) | null = null;
  let token = 0; // bumps on every view change, so stale async work is dropped
  let scanning = false; // the camera view is showing
  const release = (): void => {
    const s = stopCam;
    stopCam = null;
    if (s) void s();
  };

  const sheet = openSheet({
    title: MSG.manual,
    className: 'sheet-add',
    onClose: () => { token++; release(); if (current?.sheet === sheet) current = null; },
  });
  const view = el('div', 'add-view');
  sheet.body.append(view);

  const swap = (...nodes: Node[]): number => {
    token++;
    release();
    scanning = false;
    view.classList.remove('swap-in');
    void view.offsetWidth;
    view.classList.add('swap-in');
    view.replaceChildren(...nodes);
    return token;
  };

  const save = (input: BookInput, form: HTMLElement): void => {
    const r = store.add(input);
    if (!r.ok) {
      toast(MSG.duplicate, 'warn');
      return;
    }
    flyToRing(form.querySelector('.bf-card'), r.book);
    toast(`Added “${r.book.title}”`, 'ok');
    void sheet.close();
  };

  const showForm = (initial: Partial<BookInput>, heading: string, note?: { text: string; kind: 'ok' | 'warn' | 'info' }): void => {
    sheet.setTitle(heading);
    const nodes: Node[] = [];
    if (note) nodes.push(el('p', `add-note add-note-${note.kind}`, note.text));
    const form = bookForm(initial, (b) => save(b, form));
    nodes.push(form);
    const again = btn('btn-tertiary add-rescan', 'Scan or search instead');
    again.addEventListener('click', () => showScan());
    nodes.push(again);
    swap(...nodes);
    if (!initial.title) form.querySelector<HTMLInputElement>('input[name="title"]')?.focus({ preventScroll: true });
  };

  const showLookingUp = (isbn: string): void => {
    sheet.setTitle(MSG.manual);
    const wrap = el('div', 'add-looking');
    const cover = el('div', 'looking-cover');
    cover.setAttribute('aria-hidden', 'true');
    const p = el('p', 'looking-text', MSG.lookingUp);
    p.setAttribute('role', 'status');
    wrap.append(cover, p, el('p', 'looking-isbn', `ISBN ${isbn}`));
    swap(wrap, manualButton({ isbn }, 'Enter manually')); // swap() bumps token, so the late lookup result is dropped
  };

  /** ISBN lookup came back empty: offer a title search before the blank form. */
  const showNotFound = (isbn: string): void => {
    sheet.setTitle(MSG.manual);
    swap(
      el('p', 'add-note add-note-warn', `No book found for ISBN ${isbn}. Try the title or author:`),
      searchBox(),
      manualButton({ isbn }),
    );
  };

  const showDuplicate = (existing: Book): void => {
    sheet.setTitle(MSG.duplicate);
    const wrap = el('div', 'add-dupe');
    const meta = el('div', 'add-dupe-meta');
    meta.append(el('div', 'add-dupe-title', existing.title), el('div', 'add-dupe-author', existing.author));
    wrap.append(miniCover(existing), meta);
    const row = el('div', 'add-row');
    const scanMore = btn('btn-primary', 'Scan another');
    const done = btn('btn-secondary', 'Done');
    scanMore.addEventListener('click', () => showScan());
    done.addEventListener('click', () => void sheet.close());
    row.append(done, scanMore);
    swap(wrap, row);
  };

  const handle = async (raw: string): Promise<void> => {
    if (sheet.closed) return;
    let lookupTok = -1;
    const outcome = await resolveScan(raw, {
      books: () => store.books(),
      lookup: async (isbn) => {
        showLookingUp(isbn);
        lookupTok = token;
        return lookupIsbn(isbn);
      },
    });
    if (sheet.closed) return;
    if (lookupTok !== -1 && lookupTok !== token) return; // user left the looking-up view (e.g. Enter manually)
    switch (outcome.kind) {
      case 'invalid':
        return; // not an ISBN: ignore, keep whatever is on screen
      case 'duplicate':
        toast(MSG.duplicate, 'warn');
        showDuplicate(outcome.existing);
        return;
      case 'found':
        showForm(outcome.input, MSG.found);
        return;
      case 'notFound':
        showNotFound(outcome.isbn);
        return;
    }
  };

  /** A book already on the shelf: same ISBN, or same title and author. */
  const onShelf = (b: BookInput): Book | undefined => {
    const key = (x: { title: string; author: string }): string => `${x.title}|${x.author}`.toLowerCase().trim();
    return store.books().find((x) => (b.isbn && x.isbn === b.isbn) || key(x) === key(b));
  };

  /** "ISBN, title or author" box. An ISBN is looked up like a scan; words search by title/author. */
  const searchBox = (value = ''): HTMLFormElement => {
    const form = el('form', 'add-search');
    form.setAttribute('role', 'search');
    const input = el('input', 'add-search-input bf-input');
    input.type = 'search';
    input.name = 'q';
    input.value = value;
    input.placeholder = MSG.searchHint;
    input.setAttribute('aria-label', 'Search by ISBN, title or author');
    input.setAttribute('enterkeyhint', 'search');
    input.autocomplete = 'off';
    const go = btn('btn-primary add-search-go', 'Search');
    go.type = 'submit';
    form.append(input, go);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = classifyQuery(input.value);
      if (q.kind === 'empty') { input.focus(); return; }
      input.blur(); // drop the iPhone keyboard so results are visible
      if (q.kind === 'isbn') void handle(q.isbn);
      else void showResults(q.text);
    });
    return form;
  };

  const manualButton = (initial: Partial<BookInput>, label = 'Can’t find it? Add it manually'): HTMLButtonElement => {
    const b = btn('btn-secondary add-manual', label);
    b.addEventListener('click', () => showForm(initial, MSG.manual));
    return b;
  };

  const resultRow = (r: BookInput, i: number): HTMLButtonElement => {
    const row = el('button', 'add-result');
    row.type = 'button';
    const preview: Book = { ...r, id: `result-${i}`, color: colorFor(r.title), status: 'unread', addedAt: 0, updatedAt: 0 };
    const meta = el('div', 'add-result-meta');
    meta.append(el('div', 'add-result-title', r.title), el('div', 'add-result-author', r.author || 'Unknown author'));
    const owned = onShelf(r);
    if (owned) meta.append(el('div', 'add-result-owned', 'On your shelf'));
    row.append(miniCover(preview), meta);
    row.addEventListener('click', () => {
      const dupe = onShelf(r);
      if (dupe) { toast(MSG.duplicate, 'warn'); showDuplicate(dupe); return; }
      showForm(r, MSG.found);
    });
    return row;
  };

  const showResults = async (query: string): Promise<void> => {
    sheet.setTitle('Find a book');
    const status = el('p', 'add-searching', MSG.searching);
    status.setAttribute('role', 'status');
    const list = el('div', 'add-results');
    const my = swap(searchBox(query), status, list, manualButton({ title: query }));
    const { books: found, googleOk } = await searchBooks(query);
    if (my !== token || sheet.closed) return; // user moved on
    if (!found.length) {
      status.className = 'add-note add-note-warn';
      status.textContent = googleOk ? MSG.noResults : MSG.searchUnavailable;
      return;
    }
    status.remove();
    list.append(...found.map(resultRow));
  };

  /**
   * Opens the iPhone Camera app, which can focus close up (the live camera in Safari can't),
   * then reads the barcode from the photo.
   */
  const photoButton = (label = 'Take a photo of the barcode'): HTMLLabelElement => {
    const lab = el('label', 'btn btn-secondary add-photo', label);
    const input = el('input', 'add-photo-input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    lab.append(input);
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) void readPhoto(file);
    });
    return lab;
  };

  const readPhoto = async (file: File): Promise<void> => {
    sheet.setTitle(MSG.manual);
    const status = el('p', 'add-searching', 'Reading the barcode…');
    status.setAttribute('role', 'status');
    const my = swap(status); // also releases the live camera
    const isbn = await readPhotoIsbn(file);
    if (my !== token || sheet.closed) return;
    if (isbn) { void handle(isbn); return; }
    swap(
      el('p', 'add-note add-note-warn', 'Couldn’t read a barcode in that photo. Fill the frame with the barcode and keep it sharp, or search below.'),
      photoButton('Try another photo'),
      searchBox(),
      manualButton({}),
    );
  };

  /** Search-first view: focused box, plus photo, scan and manual fallbacks. Camera stays off. */
  const showSearch = (): void => {
    sheet.setTitle('Find a book');
    const box = searchBox();
    const scan = btn('btn-tertiary add-rescan', 'Scan instead');
    scan.addEventListener('click', () => showScan());
    swap(box, photoButton(), scan, manualButton({}, 'Add it manually'));
    // Synchronously, inside the tap that opened the sheet, so iOS raises the keyboard.
    box.querySelector<HTMLInputElement>('input[name="q"]')?.focus({ preventScroll: true });
  };

  const showScan = (): void => {
    sheet.setTitle('Scan a book');
    const cam = el('div', 'scan-cam');
    const viewport = el('div', 'scan-viewport');
    // Four thin brass corner brackets and a slow 1px scan line (drawn over the camera feed).
    const frame = el('div', 'scan-frame');
    frame.setAttribute('aria-hidden', 'true');
    for (const c of ['tl', 'tr', 'bl', 'br']) frame.append(el('span', `scan-corner ${c}`));
    const line = el('div', 'scan-line');
    frame.append(line);
    const starting = el('div', 'scan-starting', 'Starting camera…');
    cam.append(viewport, frame, starting);
    const hint = el('p', 'add-hint', 'Hold about a hand’s length from the barcode');
    const or = el('p', 'add-or', 'Won’t scan? Search instead');
    const my = swap(cam, hint, photoButton(), or, searchBox(), manualButton({}, 'Add it manually'));
    scanning = true;

    startScanner(viewport, (isbn) => { void handle(isbn); })
      .then((stop) => {
        if (my !== token || sheet.closed) { void stop(); return; } // view changed while starting
        stopCam = stop;
        cam.classList.add('live');
      })
      .catch((err: unknown) => {
        if (my !== token || sheet.closed) return;
        // No camera: keep the search box, explain in place of the viewfinder.
        sheet.setTitle(MSG.manual);
        cam.replaceWith(el('p', 'add-note add-note-info', cameraErrorMessage(err)));
        hint.remove();
        or.textContent = 'Search for your book';
      });
  };

  current = { sheet, handle, showSearch, showScan: () => { if (!scanning) showScan(); } };
  if (opts.isbn) void handle(opts.isbn).then(() => {
    // An invalid test code leaves an empty view: fall back to manual entry.
    if (!view.hasChildNodes() && !sheet.closed) showForm({}, MSG.manual);
  });
  else if (opts.start === 'search') showSearch();
  else showScan();
  return current;
}
