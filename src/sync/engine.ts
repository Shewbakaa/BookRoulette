import type { Book, Library } from '../types';
import { isBook, fillUpdatedAt, type Store } from '../store';
import { mergeLibraries, sameLibrary } from './merge';

/** Where a snapshot came from (mirrors Firestore's snapshot metadata). */
export interface SnapshotMeta {
  /** False when Firestore answered from its local cache only (it may not know the server's doc). */
  fromServer: boolean;
  /** True while this snapshot includes local writes the server has not acknowledged yet. */
  pendingWrites: boolean;
}

/** One person's library document, wherever it lives (Firestore in production, a fake in tests). */
export interface Remote {
  /** Calls onDoc with the raw document data (or null when it does not exist) plus snapshot metadata. */
  listen(onDoc: (lib: Library | null, meta: SnapshotMeta) => void, onError: (e: unknown) => void): () => void;
  /**
   * Hands the library to the backend. With Firestore offline persistence this promise only
   * settles on server acknowledgement (never while offline), so the engine does not wait for it.
   */
  write(lib: Library): Promise<void>;
}

/**
 * 'deleted': the remote document vanished after we had synced (account deleted here or on
 * another device). Syncing stops for good; the UI should sign the person out.
 */
export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error' | 'deleted';

const IGNORE = Symbol('ignore');

/** Turns untrusted remote data into a valid Library; IGNORE for documents that are not ours. */
export function sanitizeRemote(raw: unknown): Library | null | typeof IGNORE {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || (raw as { app?: unknown }).app !== 'bookroulette') return IGNORE;
  const d = raw as { books?: unknown; tombstones?: unknown };
  const books: Book[] = Array.isArray(d.books)
    ? d.books.filter(isBook).map(b => {
      const copy = { ...b };
      if (!Number.isFinite(copy.updatedAt)) delete (copy as Partial<Book>).updatedAt;
      return fillUpdatedAt(copy);
    })
    : [];
  const tombstones: Record<string, number> = {};
  if (d.tombstones && typeof d.tombstones === 'object' && !Array.isArray(d.tombstones)) {
    for (const [id, at] of Object.entries(d.tombstones as Record<string, unknown>)) {
      if (typeof at === 'number' && Number.isFinite(at)) tombstones[id] = at;
    }
  }
  return { books, tombstones };
}

const EMPTY: Library = { books: [], tombstones: {} };

/**
 * Keeps a Store and one Remote in step. Remote docs are always sanitised and merged
 * with local data (never applied raw); writes happen only when the merge differs from
 * what the remote already holds, so applying a remote change never echoes back.
 *
 * Writes happen only while the latest snapshot came from the server (and the device has not
 * gone offline since), so a cache-only "no doc" can never overwrite the cloud library and no
 * whole-doc write is queued offline to clobber newer cloud data when it replays later. Writes are handed off without waiting for the
 * server ack (Firestore queues them offline); status comes from snapshot metadata and
 * navigator.onLine.
 */
export class SyncEngine {
  private debounceMs: number;
  private state: SyncStatus = 'idle';
  private statusSubs = new Set<(s: SyncStatus) => void>();
  private running = false;
  private ready = false;       // the latest snapshot came from the server (and we're online); writes allowed
  private blip = false;        // only an 'offline' event paused writes; no snapshot has arrived since
  private lastRemote: Library | null = null; // what the remote holds (or will, once our write lands)
  private serverDoc: Library | null = null; // last doc the server confirmed (no pending writes)
  private serverHadDoc = false; // the server has confirmed an existing doc at least once
  private remotePending = false; // last snapshot still had unacknowledged writes (any tab/session)
  private inflight = 0;        // writes handed off but not yet acknowledged by the server
  private errored = false;     // last write was rejected or the listener failed
  private held = false;        // after a rejected write, wait for a local change or syncNow
  private deleted = false;
  private unsubs: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gen = 0; // bumps on stop(), so stale async work is dropped

  constructor(private store: Store, private remote: Remote, opts?: { debounceMs?: number }) {
    this.debounceMs = opts?.debounceMs ?? 1500;
  }

  start(): void {
    if (this.running || this.deleted) return;
    this.running = true;
    this.ready = this.blip = false;
    this.lastRemote = null;
    this.inflight = 0;
    this.serverDoc = null;
    this.serverHadDoc = this.remotePending = false;
    this.errored = this.held = false;
    const gen = this.gen;
    this.unsubs.push(this.store.subscribe(origin => {
      if (origin === 'local') this.schedule();
    }));
    if (typeof window !== 'undefined') {
      // Offline, Firestore would queue every write as a whole-doc overwrite and replay it later,
      // clobbering newer cloud data. So stop writing until the next server snapshot, which
      // merges with what the cloud has meanwhile and pushes through the usual path.
      // A brief blip (or a spurious event) may produce no snapshot at all: Firestore only emits
      // again if its view really went to cache. If none arrived, the listener is still current,
      // so 'online' re-arms writes itself and pushes what changed meanwhile.
      const net = (e: Event) => {
        if (gen !== this.gen) return;
        if (e.type === 'offline') {
          this.blip = this.blip || this.ready;
          this.ready = false;
        } else if (this.blip) {
          this.blip = false;
          this.ready = true;
          if (!this.held && this.inflight === 0) { this.clearTimer(); this.push(); }
        }
        this.refresh();
      };
      window.addEventListener('online', net);
      window.addEventListener('offline', net);
      this.unsubs.push(() => {
        window.removeEventListener('online', net);
        window.removeEventListener('offline', net);
      });
    }
    this.unsubs.push(this.remote.listen(
      (raw, meta) => { if (gen === this.gen) this.onRemote(raw, meta); },
      () => { if (gen === this.gen) { this.errored = true; this.refresh(); } },
    ));
    this.refresh();
  }

  stop(): void {
    if (!this.running) return;
    this.halt();
    this.set(this.deleted ? 'deleted' : 'idle');
  }

  /** Writes pending local changes now (also retries after a failure). Resolves promptly, even offline. */
  syncNow(): Promise<void> {
    this.clearTimer();
    this.held = false;
    this.push();
    return Promise.resolve();
  }

  status(): SyncStatus { return this.state; }

  onStatus(fn: (s: SyncStatus) => void): () => void {
    this.statusSubs.add(fn);
    return () => { this.statusSubs.delete(fn); };
  }

  private halt(): void {
    this.running = false;
    this.gen++;
    this.unsubs.forEach(fn => fn());
    this.unsubs = [];
    this.clearTimer();
  }

  private onRemote(raw: unknown, meta: SnapshotMeta): void {
    const remote = sanitizeRemote(raw);
    if (remote === IGNORE) {
      if (!this.ready) { this.errored = true; this.refresh(); }
      return;
    }
    // Writes are allowed only while the snapshot comes from the server. A cache-only snapshot
    // (offline) pauses them; local edits stay local until the server answers again.
    this.ready = meta.fromServer;
    this.blip = false; // Firestore noticed: a cache snapshot waits for the server, a server one re-arms
    if (remote === null) {
      if (!meta.fromServer) { this.refresh(); return; } // cache doesn't know; wait for the server
      // Only a doc the server itself had can be "deleted". A null after our own rejected
      // first upload is just Firestore reverting it (handled as an error by the write).
      if (this.serverHadDoc) {
        // The doc existed and is now gone: deleted on purpose. Never re-upload.
        this.deleted = true;
        this.halt();
        this.set('deleted');
        return;
      }
    }
    this.remotePending = meta.pendingWrites;
    if (meta.fromServer && !meta.pendingWrites) {
      this.serverDoc = remote;
      if (remote !== null) this.serverHadDoc = true;
    }
    // A rejected write stays an error until a local change or syncNow retries it.
    if (meta.fromServer && !meta.pendingWrites && !this.held) this.errored = false;
    if (this.ready) this.lastRemote = remote;
    const merged = mergeLibraries(this.store.snapshot(), remote ?? EMPTY);
    this.store.replaceFromSync(merged);
    // While a write is in flight its settle handler reconciles (avoids racing a rejection's revert).
    if (this.ready && !this.held && this.inflight === 0 && (remote === null || !sameLibrary(merged, remote))) {
      this.clearTimer();
      this.push();
    }
    this.refresh();
  }

  private schedule(): void {
    if (!this.running) return;
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.held = false;
      this.push();
    }, this.debounceMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Hands merge(local, lastRemote) to the remote if it differs. Does not wait for the server. */
  private push(): void {
    if (!this.running || !this.ready) return;
    const merged = mergeLibraries(this.store.snapshot(), this.lastRemote ?? EMPTY);
    this.store.replaceFromSync(merged);
    if (this.lastRemote && sameLibrary(merged, this.lastRemote)) { this.refresh(); return; }
    const gen = this.gen;
    this.lastRemote = merged;
    this.inflight++;
    this.errored = false;
    let p: Promise<void>;
    try { p = this.remote.write(merged); } catch (e) { p = Promise.reject(e); }
    p.then(
      () => {
        if (gen !== this.gen) return;
        this.inflight--;
        // Catch up with anything that arrived while this write was in flight.
        if (this.inflight === 0 && !this.held) this.push();
        this.refresh();
      },
      () => {
        if (gen !== this.gen) return;
        // Rejected (for example by the rules): keep local data, retry on the next change or syncNow.
        // Fall back to what the server last confirmed, so the retry compares against it.
        this.lastRemote = this.serverDoc;
        this.inflight--;
        this.errored = true;
        this.held = true;
        this.refresh();
      },
    );
    this.refresh();
  }

  private refresh(): void {
    if (!this.running) return;
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    let s: SyncStatus;
    if (this.deleted) s = 'deleted';
    else if (offline) s = 'offline';
    else if (this.errored) s = 'error';
    else if (!this.ready || this.inflight > 0 || this.remotePending) s = 'syncing';
    else s = 'synced';
    this.set(s);
  }

  private set(s: SyncStatus): void {
    if (s === this.state) return;
    this.state = s;
    this.statusSubs.forEach(fn => fn(s));
  }
}
