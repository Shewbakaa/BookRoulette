# Scan & Search Buttons Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Put Scan and Search buttons either side of Spin, and remove "Add a book" from the menu.

**Architecture:** The Add book sheet gets a search-first start mode. A small `addButtons` module renders the two buttons in the controls footer, and `main.ts` wires them up and disables them with the spin lock.

**Tech Stack:** Vite 5, vanilla TS, Vitest + jsdom, Motion via `src/ui/fx.ts`.

**Spec:** `docs/design-add-buttons.md` (mockup `docs/mockups/add-book-placement.html`, option A)

## Global Constraints
- Buttons: 46px round, dark fill `#2a241c`, 1px brass-tinted border `#5a4b35`, brass icon (`--brass`), muted 10px label underneath. Labels "Scan" and "Search". Spin stays the only solid-brass control.
- Scan is left of Spin, Search is right.
- Both buttons are disabled (dimmed, `aria-disabled`, clicks ignored) whenever Spin's lock applies: `spinning || celebrating`. They are not disabled for an empty library.
- The menu keeps Library, Finished, Backup, Account (when configured), Sound, in that order.
- No em dashes in copy. Use the `pressSpring` button press.

## Review Focus
1. **Tapping Search on iPhone should raise the keyboard:** focus the input synchronously inside the tap's call stack. → Task 1 test: the input is `document.activeElement` right after `openAddBook({ start: 'search' })` returns.
2. **The Search view must not start the camera.** → Task 1 test: `startScanner` is never called.
3. **A tap during a spin must not open the sheet.** → Task 2 test: `setDisabled(true)` blocks the handlers.
4. **Opening Scan or Search while the sheet is already open reuses it** instead of stacking a second sheet. (The existing `current` guard already handles this; keep it.)

---

### Task 1: Search-first Add book sheet

**Files:** Modify `src/ui/addBook.ts`. Test (new): `src/ui/addBook.test.ts`.

**Interfaces:**
- Produces `openAddBook(opts: { isbn?: string; start?: 'scan' | 'search' } = {})`. The default is `'scan'`, which is today's behaviour.
- With `start: 'search'` it shows a new `showSearch()` view, titled "Find a book", containing:
  - the existing `searchBox()`, with its input focused synchronously;
  - `photoButton()`;
  - a tertiary "Scan instead" button that calls `showScan()`;
  - `manualButton({}, 'Add it manually')`.

- [ ] **Step 1:** Write a failing test. Mock `../scanner` (`startScanner: vi.fn()`, `readPhotoIsbn`, `cameraErrorMessage`) and `./fx`. Call `openAddBook({ start: 'search' })`, then assert:
  - `document.activeElement` is `input[name="q"]`;
  - `startScanner` was not called;
  - the sheet title is "Find a book".

  Then call `openAddBook({ start: 'search' })` again and assert there is still only one `.sheet-add`.
- [ ] **Step 2:** Run `npx vitest run src/ui/addBook.test.ts` and expect it to FAIL.
- [ ] **Step 3:** Implement. If the sheet is already open and `start` is `'search'`, switch it to the search view.
- [ ] **Step 4:** Run `npx vitest run` and expect PASS.
- [ ] **Step 5:** Commit: `feat: add book sheet can open straight to search`.

### Task 2: Buttons beside Spin; menu item removed

**Files:** Create `src/ui/addButtons.ts`. Modify `src/main.ts` (controls markup, wiring, menu list, `updateButton`) and `src/style.css`. Test (new): `src/ui/addButtons.test.ts`.

**Interfaces:**
- Produces `createAddButtons(left: HTMLElement, right: HTMLElement, h: { onScan(): void; onSearch(): void }): { setDisabled(on: boolean): void }`. It renders a `button.add-btn` into each host:
  - Scan has `aria-label="Scan a book"`, an inline barcode SVG and the label "Scan".
  - Search has `aria-label="Search for a book"`, a magnifier SVG and the label "Search".
- Controls markup becomes: `<div class="controls-row"><div id="scan-slot"></div><button id="spin">…</button><div id="search-slot"></div></div>`, then `#pool-note`.
- `updateButton()` calls `addButtons.setDisabled(spinning || celebrating)`.

- [ ] **Step 1:** Write a failing test:
  - clicking each button calls its handler once;
  - after `setDisabled(true)`, clicks call nothing and `aria-disabled="true"` is set;
  - after `setDisabled(false)` clicks work again.
- [ ] **Step 2:** Run it and expect FAIL.
- [ ] **Step 3:** Implement the module, CSS (Global Constraints values; `.controls-row` is a flex row with about a 26px gap, centred) and the `main.ts` wiring. Remove the "Add a book" menu entry.
- [ ] **Step 4:** Run `npx vitest run`, `npx tsc --noEmit` and `npm run build`, and expect all to pass.
- [ ] **Step 5:** Browser check at 390×664 on `/BookRoulette/?demo`:
  - the buttons sit either side of Spin, matching mockup A;
  - Scan opens the camera view;
  - Search opens "Find a book" with the box focused;
  - both buttons are dimmed during a spin;
  - the menu has no "Add a book".
- [ ] **Step 6:** Commit: `feat: Scan and Search buttons beside Spin`.

### Task 3: Bigger covers, front cover larger and overlapping (added at the user's request)

**Files:** Modify `src/style.css` (card size tokens), `src/ui/ringMath.ts` (radius), `src/ui/carousel.ts` (front emphasis). Test: `src/ui/ringMath.test.ts`.

**Interfaces:** `ringRadius(n, cardW, gap)` keeps its signature. Carousel callers pass a negative gap so neighbours tuck behind the front cover.

- [ ] **Step 1: Failing test.** `ringRadius(8, 180, -45)` is less than `ringRadius(8, 180, 18)`. With that gap, the chord between neighbours (`2r·sin(π/n)`) is less than the card width, meaning they overlap.
- [ ] **Step 2: Implement.**
  - Raise `--card-w` to `min(56vw, 44svh, 270px)`.
  - The carousel uses `gap = -0.25·cardW`.
  - The front cover is drawn about 12% larger than its neighbours. Scale each card by `1 + 0.12·(1 − facing)²` in the existing per-frame shade loop, with transform-only updates, so whichever card is at the front is the biggest during a spin too.
  - Keep the pointer measured from the front cover.
- [ ] **Step 3: Check.** Run `npx vitest run`. Then check in the browser at 390×664 and 375×812: there's less empty space between the filter and Spin, the front cover overlaps its neighbours, and the pointer tip is still 2px above the cover.
- [ ] **Step 4: Commit** `feat: bigger covers, front cover larger and overlapping`.
