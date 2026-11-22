# BookRoulette: Account & Sync (Firebase)

_Date: 2026-11-22. Extends `docs/design.md`._

## Why

Today a library lives only in one browser's storage. It is lost when Safari data is cleared or the home-screen app is deleted, and it can't be shared between devices (even Safari and the home-screen app on the same iPhone keep separate copies). The user chose Firebase. Other people use the site too, so every visitor gets their own private library.

## Goals

- **Optional** sign-in. Signed out, the app works exactly as today (books on this device only).
- Signed in: the library is saved to the cloud and syncs across every device signed into the same account, including live updates while two devices are open.
- First sign-in on a device **merges** that device's books into the account; nothing on the phone is lost.
- Works offline: the phone's copy stays usable, and changes upload when back online.
- Each person can read and write **only their own** library (enforced by Firestore security rules, not just the UI).
- A short privacy note, plus **Delete my account and data**.

## Non-goals

- Sharing libraries between people, social features, admin dashboards.
- Our own server. The site stays static on GitHub Pages.

## Anti-goals

- Losing books when signing in, signing out, or syncing two devices.
- A deleted book coming back because another device still had it.
- Slowing down the app for people who never sign in (Firebase code must not load for them).

## How it works

### Sign-in (my call)
- **Continue with Google** (popup) and **email + password**, both via Firebase Authentication.
- Email *link* (magic link) is deliberately not offered: on iPhone the link opens in Safari, not in the home-screen app, which keeps separate storage, so the person would be signed in in the wrong place.
- If the Google popup fails in the home-screen app, the app says so and points to email + password.
- Firebase keeps people signed in for months; no repeated sign-in prompts.

### Where it lives in the UI
- Menu gets an **Account** row: detail shows "Sign in to sync" or the signed-in email.
- Account sheet (Reading Lamp style):
  - signed out: one line on what sync does, **Continue with Google**, email/password form (sign in / create account / forgot password), the privacy note;
  - signed in: email, "Synced just now" status, **Sync now**, **Sign out**, **Delete my account and data** (with a confirm and, if Firebase requires it, a fresh sign-in).
- A quiet sync status (synced / syncing / offline / error) shows in the Account row; no banners on the main screen.

### Data model
- One Firestore document per person: `users/{uid}` =
  `{ app: 'bookroulette', version: 1, books: Book[], tombstones: { [bookId]: deletedAt }, updatedAt }`.
  One document keeps it to ~1 read per app open and ~1 write per change (well inside the free plan). The 1 MB document limit fits thousands of books.
- `Book` gains `updatedAt: number`, set on every change. Existing books get `updatedAt = finishedAt ?? addedAt` on load.
- Deletions leave a **tombstone** (`id → deletedAt`) so a deleted book can't be revived by another device's older copy. Tombstones older than 180 days are dropped.

### Merge rule (used on sign-in, on every remote change, and before upload)
- Union of both sides by book `id`; for the same `id`, the copy with the newer `updatedAt` wins.
- A tombstone removes a book if `deletedAt >= book.updatedAt`.
- Same ISBN under two different ids (added on two devices before syncing): keep one, the earlier `addedAt` id, with the newer fields.
- At most one book stays `reading`: if two, the one with the newer `updatedAt` stays reading, the other goes back to unread.
- Pure function, fully unit-tested.

### Sync engine
- The local store stays the source of truth for the UI (instant, offline).
- Signed in: listen to `users/{uid}` live; on change, merge into the local store.
- On local change: merge with the last known remote, then write the document (debounced ~1.5 s). Firestore's offline cache queues writes while offline.
- Sign out: stop syncing; the books stay on this device as a signed-out library.
- Firebase code is **lazy-loaded** only when someone opens Account or was signed in before.

### Security rules (`firestore.rules`, pasted into the Firebase console)
- `users/{uid}` readable/writable/deletable only when `request.auth.uid == uid`.
- Writes must have exactly the expected fields, `books` a list of at most 5,000.
- Everything else denied.

### Config
- The Firebase web config (apiKey, projectId, etc.) is a **public identifier**, not a secret; it goes in `src/firebaseConfig.ts` and is committed. Protection comes from the rules and the authorized-domain list.
- If no config is present the Account row is hidden, so the app still builds and runs.

## Owner setup (one time, in the Firebase console)
The owner creates the project, enables Google + Email/Password sign-in, adds `shewbakaa.github.io` as an authorized domain, creates the Firestore database, pastes the rules, and registers a web app to get the config. Step-by-step instructions are in the chat and will go in `README.md`.

## Left to the builder
Exact copy, sheet layout within the Reading Lamp style, debounce timing, retry/backoff, test structure.
