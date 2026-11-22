import type { Book, Library } from '../types';
import { isBook, fillUpdatedAt, type Store } from '../store';
import { mergeLibraries, sameLibrary } from './merge';

/** One person's library document, wherever it lives (Firestore in production, a fake in tests). */
export interface Remote {
  /** Calls onDoc with the raw document data (or null when it does not exist yet). */
  listen(onDoc: (lib: Library | null) => void, onError: (e: unknown) => void): () => void;
  write(lib: Library): Promise<void>;
}

export type SyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error';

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

/**
 * Keeps a Store and one Remote in step. Remote docs are always sanitised and merged
 * with local data (never applied raw); writes happen only when the merge differs from
 * what the remote already holds, so applying a remote change never echoes back.
 */
export class SyncEngine {
  private debounceMs: number;
  private state: SyncStatus = 'idle';
  private statusSubs = new Set<(s: SyncStatus) => void>();
  private running = false;
  private ready = false; // first remote doc (or null) seen
  private lastRemote: Library | null = null;
  private unsubs: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private gen = 0; // bumps on stop(), so stale async work is dropped

  constructor(private store: Store, private remote: Remote, opts?: { debounceMs?: number }) {
    this.debounceMs = opts?.debounceMs ?? 1500;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.ready = false;
    this.lastRemote = null;
    this.set('syncing');
    const gen = this.gen;
    this.unsubs.push(this.store.subscribe(origin => {
      if (origin === 'local') this.schedule();
    }));
    this.unsubs.push(this.remote.listen(
      raw => { if (gen === this.gen) this.onRemote(raw); },
      e => { if (gen === this.gen) this.fail(e); },
    ));
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.gen++;
    this.unsubs.forEach(fn => fn());
    this.unsubs = [];
    this.clearTimer();
    this.set('idle');
  }

  /** Writes pending local changes now (also retries after a failure). */
  syncNow(): Promise<void> {
    this.clearTimer();
    return this.enqueue();
  }

  status(): SyncStatus { return this.state; }

  onStatus(fn: (s: SyncStatus) => void): () => void {
    this.statusSubs.add(fn);
    return () => { this.statusSubs.delete(fn); };
  }

  private onRemote(raw: unknown): void {
    const remote = sanitizeRemote(raw);
    if (remote === IGNORE) {
      if (!this.ready) this.set('error');
      return;
    }
    this.ready = true;
    this.lastRemote = remote;
    const merged = mergeLibraries(this.store.snapshot(), remote ?? { books: [], tombstones: {} });
    this.store.replaceFromSync(merged);
    if (remote === null || !sameLibrary(merged, remote)) {
      this.clearTimer();
      void this.enqueue();
    } else if (this.timer === null) {
      this.set('synced');
    }
  }

  private schedule(): void {
    if (!this.running) return;
    this.clearTimer();
    this.timer = setTimeout(() => { this.timer = null; void this.enqueue(); }, this.debounceMs);
  }

  private clearTimer(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
  }

  private enqueue(): Promise<void> {
    const gen = this.gen;
    this.queue = this.queue.then(() => this.push(gen));
    return this.queue;
  }

  /** Uploads merge(local, lastRemote) if it differs from the remote. Never throws. */
  private async push(gen: number): Promise<void> {
    if (gen !== this.gen || !this.running || !this.ready) return;
    const merged = mergeLibraries(this.store.snapshot(), this.lastRemote ?? { books: [], tombstones: {} });
    this.store.replaceFromSync(merged);
    if (this.lastRemote && sameLibrary(merged, this.lastRemote)) {
      this.set('synced');
      return;
    }
    this.set('syncing');
    try {
      await this.remote.write(merged);
    } catch (e) {
      if (gen === this.gen) this.fail(e);
      return;
    }
    if (gen !== this.gen) return;
    this.lastRemote = merged;
    if (this.timer === null) this.set('synced');
  }

  private fail(_e: unknown): void {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.set(offline ? 'offline' : 'error');
  }

  private set(s: SyncStatus): void {
    if (s === this.state) return;
    this.state = s;
    this.statusSubs.forEach(fn => fn(s));
  }
}
