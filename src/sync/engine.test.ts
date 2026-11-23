import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Store } from '../store';
import type { Book, Library } from '../types';
import { SyncEngine, type Remote, type SnapshotMeta } from './engine';

class FakeStorage implements Storage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(k: string) { return this.data.has(k) ? this.data.get(k)! : null; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
}

/**
 * Models Firestore with offline persistence: write() fires a latency-compensated snapshot
 * (pendingWrites) and only settles on server ack; offline it never settles until goOnline().
 * A rejected write is followed by a server snapshot that reverts the local view.
 */
class FakeRemote implements Remote {
  writes: Library[] = [];
  server: unknown = null;
  online = true;
  fail: unknown = null;
  listening = false;
  private queued: { doc: unknown; resolve: () => void }[] = [];
  private onDoc: ((lib: Library | null, meta: SnapshotMeta) => void) | null = null;
  private onErr: ((e: unknown) => void) | null = null;
  listen(onDoc: (lib: Library | null, meta: SnapshotMeta) => void, onError: (e: unknown) => void): () => void {
    this.onDoc = onDoc; this.onErr = onError; this.listening = true;
    return () => { this.onDoc = null; this.onErr = null; this.listening = false; };
  }
  write(lib: Library): Promise<void> {
    const copy: Library = JSON.parse(JSON.stringify(lib));
    this.writes.push(copy);
    const d = doc(copy.books, copy.tombstones);
    queueMicrotask(() => this.emit(d, { fromServer: this.online, pendingWrites: true }));
    if (this.fail) {
      const err = this.fail;
      return new Promise((_, reject) => queueMicrotask(() => {
        reject(err);
        this.emit(this.server, { fromServer: true, pendingWrites: false });
      }));
    }
    return new Promise(resolve => {
      this.queued.push({ doc: d, resolve });
      if (this.online) queueMicrotask(() => this.ack());
    });
  }
  goOnline(): void { this.online = true; this.ack(); }
  private ack(): void {
    if (!this.queued.length) return;
    const q = this.queued; this.queued = [];
    this.server = q[q.length - 1].doc;
    q.forEach(w => w.resolve());
    this.emit(this.server, { fromServer: true, pendingWrites: false });
  }
  private emit(d: unknown, meta: SnapshotMeta): void {
    this.onDoc?.(d === null ? null : JSON.parse(JSON.stringify(d)), meta);
  }
  /** Another device (or the console) changes the server doc. */
  push(d: unknown): void { this.server = d; this.emit(d, { fromServer: true, pendingWrites: false }); }
  /** A snapshot answered from the local cache only. */
  pushCache(d: unknown): void { this.emit(d, { fromServer: false, pendingWrites: false }); }
  error(e: unknown): void { this.onErr?.(e); }
}

const T = Date.now();
const book = (id: string, title: string, extra: Partial<Book> = {}): Book => ({
  id, title, author: 'A', genre: 'Fiction', color: '#a4532f', status: 'unread',
  addedAt: T - 1000, updatedAt: T - 1000, ...extra,
});
const doc = (books: Book[], tombstones: Record<string, number> = {}) =>
  ({ app: 'bookroulette', version: 1, books, tombstones, updatedAt: T });
const titles = (l: { books: Book[] }) => l.books.map(b => b.title).sort();
const flush = () => new Promise<void>(r => setTimeout(r, 0));

let store: Store;
let remote: FakeRemote;

beforeEach(() => {
  store = new Store(new FakeStorage());
  remote = new FakeRemote();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('SyncEngine', () => {
  it('first sync merges local + remote and uploads the union', async () => {
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    const eng = new SyncEngine(store, remote);
    eng.start();
    expect(eng.status()).toBe('syncing');
    remote.push(doc([book('r1', 'Remote')]));
    await flush();
    expect(titles(store.snapshot())).toEqual(['Local', 'Remote']);
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['Local', 'Remote']);
    expect(eng.status()).toBe('synced');
  });

  it('uploads local books when the remote doc does not exist yet', async () => {
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(null);
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['Local']);
  });

  it('a remote doc equal to the merge causes no write; echoes cause no write', async () => {
    vi.useFakeTimers();
    store.replaceFromSync({ books: [book('a', 'A1')], tombstones: {} });
    const eng = new SyncEngine(store, remote, { debounceMs: 100 });
    eng.start();
    remote.push(doc([book('a', 'A1')]));
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);
    expect(eng.status()).toBe('synced');

    // A remote change is applied locally but not re-uploaded.
    remote.push(doc([book('a', 'A1'), book('b', 'B1', { updatedAt: T })]));
    await vi.runAllTimersAsync();
    expect(titles(store.snapshot())).toEqual(['A1', 'B1']);
    expect(remote.writes.length).toBe(0);

    // Our own write echoing back does not trigger another write.
    store.add({ title: 'C1', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(1);
    remote.push(doc(remote.writes[0].books, remote.writes[0].tombstones));
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(1);
  });

  it('a local change uploads once after the debounce', async () => {
    vi.useFakeTimers();
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([]));
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);

    store.add({ title: 'One', author: 'A', genre: 'Fiction' });
    store.add({ title: 'Two', author: 'A', genre: 'Fiction' });
    await vi.advanceTimersByTimeAsync(1499);
    expect(remote.writes.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['One', 'Two']);
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(1);
    expect(eng.status()).toBe('synced');
  });

  it('does not write local changes before the first remote doc arrives', async () => {
    vi.useFakeTimers();
    const eng = new SyncEngine(store, remote, { debounceMs: 10 });
    eng.start();
    store.add({ title: 'Early', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);
    remote.push(doc([book('r', 'Remote')]));
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['Early', 'Remote']);
  });

  it('write rejection sets error, keeps local books, does not loop, and syncNow retries', async () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([]));
    await flush();
    remote.fail = new Error('permission-denied');
    store.add({ title: 'Kept', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await flush();
    expect(eng.status()).toBe('error');
    expect(titles(store.snapshot())).toEqual(['Kept']);
    expect(remote.writes.length).toBe(1); // the reverting snapshot does not trigger a retry loop

    remote.fail = null;
    await eng.syncNow();
    await flush();
    expect(eng.status()).toBe('synced');
    expect(remote.writes.length).toBe(2);
    expect(titles(remote.server as Library)).toEqual(['Kept']);
  });

  it('offline: local edits stay local (no queued writes), syncNow resolves promptly, upload after the next server snapshot', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([]));
    await flush();
    expect(eng.status()).toBe('synced');

    remote.online = false;
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    window.dispatchEvent(new Event('offline'));
    remote.pushCache(doc([])); // Firestore notices it's offline
    expect(eng.status()).toBe('offline');
    store.add({ title: 'One', author: 'A', genre: 'Fiction' });
    let done = false;
    void eng.syncNow().then(() => { done = true; });
    await flush();
    expect(done).toBe(true);
    expect(eng.status()).toBe('offline');
    store.add({ title: 'Two', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(0); // nothing queued to replay as a whole-doc overwrite

    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    window.dispatchEvent(new Event('online'));
    remote.online = true;
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(0); // still waits for the server to answer
    expect(eng.status()).toBe('syncing');

    remote.push(doc([])); // the server answers again (unchanged)
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(eng.status()).toBe('synced');
    expect(titles(remote.server as Library)).toEqual(['One', 'Two']);
    eng.stop();
  });

  it('a brief offline blip with no snapshot: the edit made meanwhile is written on online', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([book('a', 'Shared')]));
    await flush();
    window.dispatchEvent(new Event('offline'));
    store.add({ title: 'Blip add', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(0);
    window.dispatchEvent(new Event('online')); // no snapshot follows
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.server as Library)).toEqual(['Blip add', 'Shared']);
    expect(eng.status()).toBe('synced');
    // Writing keeps working afterwards.
    store.add({ title: 'After', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(2);
    eng.stop();
  });

  it('after a cache-only snapshot, online alone does not resume writes', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([]));
    await flush();
    window.dispatchEvent(new Event('offline'));
    remote.pushCache(doc([]));
    store.add({ title: 'Wait', author: 'A', genre: 'Fiction' });
    window.dispatchEvent(new Event('online'));
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(0);
    remote.push(doc([]));
    await flush();
    expect(remote.writes.length).toBe(1);
    eng.stop();
  });

  it('a cache-only snapshot (Firestore offline) pauses writes until the server answers', async () => {
    vi.useFakeTimers();
    const eng = new SyncEngine(store, remote, { debounceMs: 10 });
    eng.start();
    remote.push(doc([book('a', 'A')]));
    await vi.runAllTimersAsync();
    remote.pushCache(doc([book('a', 'A')]));
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);
    remote.push(doc([book('a', 'A')]));
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['A', 'Local']);
    eng.stop();
  });

  it('remote gained a book while this device was offline: after reconnect both books exist', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([book('a', 'Shared')]));
    await flush();

    remote.online = false;
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    window.dispatchEvent(new Event('offline'));
    remote.pushCache(doc([book('a', 'Shared')])); // Firestore notices it's offline
    store.add({ title: 'Offline add', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await flush();
    expect(remote.writes.length).toBe(0);

    // Meanwhile another device added a book (and edited the shared one) on the server.
    remote.server = doc([book('a', 'Shared edited', { updatedAt: T }), book('b', 'Other device')]);

    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    window.dispatchEvent(new Event('online'));
    remote.online = true;
    remote.push(remote.server);
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.server as Library)).toEqual(['Offline add', 'Other device', 'Shared edited']);
    expect(titles(store.snapshot())).toEqual(['Offline add', 'Other device', 'Shared edited']);
    expect(eng.status()).toBe('synced');
    eng.stop();
  });

  it('a cache-only "no doc" snapshot never overwrites the cloud library', async () => {
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    const eng = new SyncEngine(store, remote, { debounceMs: 0 });
    eng.start();
    remote.pushCache(null);
    await flush();
    await eng.syncNow();
    store.add({ title: 'Local 2', author: 'A', genre: 'Fiction' });
    await new Promise(r => setTimeout(r, 5));
    expect(remote.writes.length).toBe(0);
    expect(eng.status()).toBe('syncing');

    remote.push(doc([book('r', 'Cloud')]));
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.server as Library)).toEqual(['Cloud', 'Local', 'Local 2']);
    expect(eng.status()).toBe('synced');
    eng.stop();
  });

  it('a cached existing doc is merged in, but writes wait for the server', async () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.pushCache(doc([book('c', 'Cached')]));
    await flush();
    expect(titles(store.snapshot())).toEqual(['Cached']);
    expect(remote.writes.length).toBe(0);
    remote.push(doc([book('c', 'Cached')]));
    await flush();
    expect(remote.writes.length).toBe(0);
    expect(eng.status()).toBe('synced');
    eng.stop();
  });

  it('the doc disappearing after sync (account deleted) stops syncing and never re-uploads', async () => {
    vi.useFakeTimers();
    const eng = new SyncEngine(store, remote, { debounceMs: 10 });
    eng.start();
    remote.push(doc([book('a', 'Mine')]));
    await vi.runAllTimersAsync();
    remote.push(null);
    await vi.runAllTimersAsync();
    expect(eng.status()).toBe('deleted');
    expect(remote.listening).toBe(false);
    expect(remote.writes.length).toBe(0);
    expect(titles(store.snapshot())).toEqual(['Mine']);
    store.add({ title: 'Later', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);
    eng.start(); // a deleted engine cannot be restarted
    expect(remote.listening).toBe(false);
  });

  it('the doc disappearing after our first upload also counts as deleted', async () => {
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(null);
    await flush();
    expect(remote.writes.length).toBe(1);
    remote.push(null);
    await flush();
    expect(eng.status()).toBe('deleted');
    expect(remote.writes.length).toBe(1);
  });

  it('a rejected first upload is an error, not a deleted account', async () => {
    store.add({ title: 'Local', author: 'A', genre: 'Fiction' });
    remote.fail = new Error('permission-denied');
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(null); // new user: no doc on the server
    await flush();
    expect(remote.writes.length).toBe(1);
    expect(eng.status()).toBe('error');
    expect(remote.listening).toBe(true);
    expect(titles(store.snapshot())).toEqual(['Local']);

    remote.fail = null;
    await eng.syncNow();
    await flush();
    expect(eng.status()).toBe('synced');
    expect(titles(remote.server as Library)).toEqual(['Local']);
    eng.stop();
  });

  it('reports syncing while the snapshot still has pending writes from another session', async () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.pushCache(doc([book('a', 'A')]));
    // Server answers, but an earlier session's write is still unacknowledged.
    (remote as unknown as { emit(d: unknown, m: SnapshotMeta): void })
      .emit(doc([book('a', 'A')]), { fromServer: true, pendingWrites: true });
    await flush();
    expect(eng.status()).toBe('syncing');
    remote.push(doc([book('a', 'A')]));
    await flush();
    expect(eng.status()).toBe('synced');
    expect(remote.writes.length).toBe(0);
    eng.stop();
  });

  it('listen errors set error status', () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.error(new Error('permission-denied'));
    expect(eng.status()).toBe('error');
  });

  it('reports status changes to listeners', async () => {
    const seen: string[] = [];
    const eng = new SyncEngine(store, remote);
    const off = eng.onStatus(s => seen.push(s));
    eng.start();
    remote.push(doc([]));
    await flush();
    off();
    eng.stop();
    expect(seen).toEqual(['syncing', 'synced']);
  });

  it('stop() unsubscribes; a second engine merges into its own remote only', async () => {
    vi.useFakeTimers();
    const eng = new SyncEngine(store, remote, { debounceMs: 10 });
    eng.start();
    remote.push(doc([book('a', 'Alice book')]));
    await vi.runAllTimersAsync();
    eng.stop();
    expect(remote.listening).toBe(false);
    expect(eng.status()).toBe('idle');

    // Signed out: books stay on the device, later changes are not uploaded.
    expect(titles(store.snapshot())).toEqual(['Alice book']);
    store.add({ title: 'Offline add', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(remote.writes.length).toBe(0);

    const other = new FakeRemote();
    const eng2 = new SyncEngine(store, other, { debounceMs: 10 });
    eng2.start();
    other.push(doc([book('b', 'Bob book')]));
    await vi.runAllTimersAsync();
    expect(other.writes.length).toBe(1);
    expect(titles(other.writes[0])).toEqual(['Alice book', 'Bob book', 'Offline add']);
    expect(remote.writes.length).toBe(0);
    eng2.stop();
  });

  it('sanitizes remote docs: ignores foreign docs, drops bad books, fills updatedAt', async () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push({ app: 'other', books: [book('x', 'Foreign')], tombstones: {} });
    await flush();
    expect(store.snapshot().books).toEqual([]);
    expect(remote.writes.length).toBe(0);

    const noStamp = { ...book('c', 'NoStamp'), updatedAt: undefined } as unknown as Book;
    remote.push({
      app: 'bookroulette', version: 1, updatedAt: T,
      books: [book('a', 'Good'), { id: 'bad', title: 5 }, noStamp],
      tombstones: { gone: T - 5, junk: 'x' },
    });
    await flush();
    const snap = store.snapshot();
    expect(titles(snap)).toEqual(['Good', 'NoStamp']);
    expect(snap.books.find(b => b.id === 'c')!.updatedAt).toBe(T - 1000);
    expect(snap.tombstones).toEqual({ gone: T - 5 });
    // Compared against the sanitised doc, nothing new to upload.
    expect(remote.writes.length).toBe(0);
    eng.stop();
  });
});
