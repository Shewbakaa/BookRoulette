import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Store } from '../store';
import type { Book, Library } from '../types';
import { SyncEngine, type Remote } from './engine';

class FakeStorage implements Storage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(k: string) { return this.data.has(k) ? this.data.get(k)! : null; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
}

class FakeRemote implements Remote {
  writes: Library[] = [];
  fail: unknown = null;
  listening = false;
  private onDoc: ((lib: Library | null) => void) | null = null;
  private onErr: ((e: unknown) => void) | null = null;
  listen(onDoc: (lib: Library | null) => void, onError: (e: unknown) => void): () => void {
    this.onDoc = onDoc; this.onErr = onError; this.listening = true;
    return () => { this.onDoc = null; this.onErr = null; this.listening = false; };
  }
  async write(lib: Library): Promise<void> {
    if (this.fail) throw this.fail;
    this.writes.push(JSON.parse(JSON.stringify(lib)));
  }
  /** Simulates a Firestore snapshot (raw doc data, as cloud.ts passes it). */
  push(doc: unknown): void { this.onDoc?.(doc as Library | null); }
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

  it('write failure sets error, keeps local books, and syncNow retries', async () => {
    const eng = new SyncEngine(store, remote);
    eng.start();
    remote.push(doc([]));
    await flush();
    remote.fail = new Error('boom');
    store.add({ title: 'Kept', author: 'A', genre: 'Fiction' });
    await eng.syncNow();
    expect(eng.status()).toBe('error');
    expect(titles(store.snapshot())).toEqual(['Kept']);

    remote.fail = null;
    await eng.syncNow();
    expect(eng.status()).toBe('synced');
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['Kept']);
  });

  it('write failure while offline sets offline; next change retries', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    const eng = new SyncEngine(store, remote, { debounceMs: 50 });
    eng.start();
    remote.push(doc([]));
    await vi.runAllTimersAsync();
    remote.fail = new Error('unavailable');
    store.add({ title: 'One', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(eng.status()).toBe('offline');
    expect(titles(store.snapshot())).toEqual(['One']);

    remote.fail = null;
    store.add({ title: 'Two', author: 'A', genre: 'Fiction' });
    await vi.runAllTimersAsync();
    expect(eng.status()).toBe('synced');
    expect(remote.writes.length).toBe(1);
    expect(titles(remote.writes[0])).toEqual(['One', 'Two']);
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
