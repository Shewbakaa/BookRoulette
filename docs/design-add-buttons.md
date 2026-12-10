# Scan & Search on the main screen

_Date: 2026-12-09. Mockup: `docs/mockups/add-book-placement.html` (option A)._

## Why
Adding books is the second most common action after spinning, but it is buried in the menu. The user wants Scan and Search on the main screen.

## Approaches considered
- **A · Beside Spin (chosen by the user):** two small round brass-outline buttons either side of Spin, Scan on the left, Search on the right, each with a small label underneath. Thumb reach on iPhone; keeps the ring full size.
- B · Header icons next to the menu: tidiest, but small and out of thumb reach.
- C · Search bar under the title: most obvious, but shrinks the ring and stacks with the Genre Filter line.

## Design
- **Scan** opens the Add book sheet on the camera view (same as the menu item today).
- **Search** opens the Add book sheet on a search view with the search box focused so the iPhone keyboard comes up straight away. The view also offers Take a photo, Scan instead and Add it manually.
- **Menu:** "Add a book" is removed. The menu keeps Library, Finished, Backup, Account, Sound.
- **Look:** 46px round buttons, dark fill, brass hairline border and brass icon (barcode for Scan, magnifier for Search), 10px muted label under each. Spin stays the biggest and only solid-brass control. Press spring like the other buttons.
- **States:** disabled (dimmed) while the roulette is spinning or the celebration is showing, like the Genre Filter. Always shown, including when the library is empty (that is when they matter most).

## My calls (please check)
- Labels under the icons ("Scan", "Search") rather than icons alone, so they're clear at a glance.
- Search opens with the keyboard up. If iOS refuses to raise the keyboard from a sheet that animates in, the box is still focused on the first tap.

## Left to the builder
Exact spacing, icon drawing, test structure.
