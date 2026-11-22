import type { Book, Library } from '../types';

const TOMBSTONE_TTL = 180 * 24 * 60 * 60 * 1000;

function stable(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + stable(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

/** Newer updatedAt wins; ties broken by content so the result is order-independent. */
function newer(a: Book, b: Book): Book {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  return stable(a) >= stable(b) ? a : b;
}

const byAdded = (a: Book, b: Book) => a.addedAt - b.addedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Pure, commutative and idempotent merge of two libraries. */
export function mergeLibraries(a: Library, b: Library, now = Date.now()): Library {
  const tombs: Record<string, number> = {};
  for (const t of [a.tombstones, b.tombstones]) {
    for (const [id, at] of Object.entries(t)) tombs[id] = Math.max(tombs[id] ?? -Infinity, at);
  }

  const byId = new Map<string, Book>();
  for (const bk of [...a.books, ...b.books]) {
    const cur = byId.get(bk.id);
    byId.set(bk.id, cur ? newer(cur, bk) : bk);
  }
  let books = [...byId.values()].filter(bk => !(bk.id in tombs && tombs[bk.id] >= bk.updatedAt));

  // Same ISBN under two ids: earliest addedAt id, newest copy's fields.
  const groups = new Map<string, Book[]>();
  const rest: Book[] = [];
  const extra: Record<string, number> = {};
  for (const bk of books) {
    if (!bk.isbn) { rest.push(bk); continue; }
    const g = groups.get(bk.isbn);
    if (g) g.push(bk); else groups.set(bk.isbn, [bk]);
  }
  for (const g of groups.values()) {
    if (g.length === 1) { rest.push(g[0]); continue; }
    const keeper = [...g].sort(byAdded)[0];
    const latest = g.reduce(newer);
    // Record the losing ids as deleted so a stale device cannot bring them back.
    for (const bk of g) {
      if (bk.id !== keeper.id) extra[bk.id] = Math.max(extra[bk.id] ?? -Infinity, bk.updatedAt);
    }
    rest.push({ ...latest, id: keeper.id, addedAt: keeper.addedAt });
  }
  for (const [id, at] of Object.entries(extra)) tombs[id] = Math.max(tombs[id] ?? -Infinity, at);
  books = rest.map(bk => ({ ...bk }));

  // At most one book is being read: the most recently changed one (ties: smaller id).
  // Losers are demoted WITHOUT bumping updatedAt. That keeps the merge deterministic and
  // order-independent: the same inputs always pick the same winner, and re-merging the
  // output (one reading book left) changes nothing, so it is idempotent. A demoted copy
  // re-appearing from a stale device is demoted again the same way.
  const reading = books.filter(bk => bk.status === 'reading');
  if (reading.length > 1) {
    const keep = reading.reduce((x, y) =>
      x.updatedAt !== y.updatedAt ? (x.updatedAt > y.updatedAt ? x : y) : (x.id < y.id ? x : y));
    for (const bk of reading) {
      if (bk !== keep) { bk.status = 'unread'; delete bk.finishedAt; }
    }
  }

  books.sort(byAdded);
  const tombstones: Record<string, number> = {};
  for (const [id, at] of Object.entries(tombs)) {
    if (now - at <= TOMBSTONE_TTL) tombstones[id] = at;
  }
  return { books, tombstones };
}

/** Order-insensitive equality. */
export function sameLibrary(a: Library, b: Library): boolean {
  const norm = (l: Library) => stable({
    books: [...l.books].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
    tombstones: l.tombstones,
  });
  return norm(a) === norm(b);
}
