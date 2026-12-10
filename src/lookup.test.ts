import { describe, it, expect, vi } from 'vitest';
import { lookupIsbn, searchBooks, GOOGLE_BOOKS_KEY } from './lookup';

const ISBN = '9780140328721';
const json = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response);

const google = {
  totalItems: 1,
  items: [{ volumeInfo: {
    title: 'Fantastic Mr Fox', authors: ['Roald Dahl', 'Quentin Blake'],
    categories: ['Juvenile Fiction / Fantasy & Magic'],
    imageLinks: { thumbnail: 'http://books.google.com/x?id=1&zoom=1&edge=curl' },
  } }],
};
const ol = {
  [`ISBN:${ISBN}`]: {
    title: 'OL Title', authors: [{ name: 'A One' }, { name: 'B Two' }],
    subjects: [{ name: 'Mystery' }], cover: { large: 'http://covers.openlibrary.org/b/id/1-L.jpg' },
  },
};

describe('lookupIsbn', () => {
  it('uses Google Books', async () => {
    const f = (async () => json(google)) as unknown as typeof fetch;
    const r = await lookupIsbn(ISBN, f);
    expect(r).toMatchObject({ isbn: ISBN, title: 'Fantastic Mr Fox', author: 'Roald Dahl, Quentin Blake', genre: 'Fantasy' });
    expect(r!.coverUrl!.startsWith('https://')).toBe(true);
    expect(r!.coverUrl).toContain('zoom=2');
  });
  it('falls back to Open Library when Google has no items', async () => {
    const f = (async (u: string) => u.includes('googleapis') ? json({ totalItems: 0 }) : json(ol)) as unknown as typeof fetch;
    const r = await lookupIsbn(ISBN, f);
    expect(r).toMatchObject({ isbn: ISBN, title: 'OL Title', author: 'A One, B Two', genre: 'Mystery/Thriller' });
    expect(r!.coverUrl).toBe('https://covers.openlibrary.org/b/id/1-L.jpg');
  });
  it('uses Open Library cover when Google has none', async () => {
    const g = { totalItems: 1, items: [{ volumeInfo: { title: 'T', authors: ['X'] } }] };
    const f = (async () => json(g)) as unknown as typeof fetch;
    const r = await lookupIsbn(ISBN, f);
    expect(r!.coverUrl).toBe(`https://covers.openlibrary.org/b/isbn/${ISBN}-L.jpg?default=false`);
  });
  it('null when both have nothing', async () => {
    const f = (async (u: string) => u.includes('googleapis') ? json({ totalItems: 0 }) : json({})) as unknown as typeof fetch;
    expect(await lookupIsbn(ISBN, f)).toBeNull();
  });
  it('falls through to Open Library when Google JSON is malformed', async () => {
    const f = ((u: string) => u.includes('googleapis')
      ? Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('bad')) } as Response)
      : json(ol)) as unknown as typeof fetch;
    const r = await lookupIsbn(ISBN, f);
    expect(r).toMatchObject({ title: 'OL Title', author: 'A One, B Two' });
  });
  it('null when all JSON is malformed', async () => {
    const bad = (() => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('bad')) } as Response)) as unknown as typeof fetch;
    expect(await lookupIsbn(ISBN, bad)).toBeNull();
  });
  it('null when fetch rejects or is not ok', async () => {
    expect(await lookupIsbn(ISBN, (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch)).toBeNull();
    expect(await lookupIsbn(ISBN, (() => Promise.resolve({ ok: false } as Response)) as unknown as typeof fetch)).toBeNull();
  });
});

describe('lookupIsbn timeout', () => {
  it('returns null when every fetch hangs', async () => {
    vi.useFakeTimers();
    try {
      let signals = 0;
      const hang = ((_u: string, init?: RequestInit) => { if (init?.signal) signals++; return new Promise(() => {}); }) as unknown as typeof fetch;
      const p = lookupIsbn(ISBN, hang);
      await vi.advanceTimersByTimeAsync(6000);
      await vi.advanceTimersByTimeAsync(6000);
      expect(await p).toBeNull();
      expect(signals).toBe(2);
    } finally { vi.useRealTimers(); }
  });
});

describe('searchBooks', () => {
  const g = {
    totalItems: 3,
    items: [
      { volumeInfo: {
        title: 'Project Hail Mary', authors: ['Andy Weir'], categories: ['Fiction / Science Fiction'],
        industryIdentifiers: [{ type: 'ISBN_10', identifier: '0593135202' }, { type: 'ISBN_13', identifier: '9780593135204' }],
        imageLinks: { thumbnail: 'http://books.google.com/p?id=2&zoom=1' },
      } },
      { volumeInfo: { title: 'Project Hail Mary', authors: ['Andy Weir'] } }, // same book again: deduped
      { volumeInfo: { authors: ['No Title'] } }, // dropped
    ],
  };

  it('maps Google results with ISBN-13, https cover and normalized genre', async () => {
    const f = vi.fn(async () => json(g)) as unknown as typeof fetch;
    const { books: r, googleOk } = await searchBooks('hail mary', f);
    expect(googleOk).toBe(true);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ title: 'Project Hail Mary', author: 'Andy Weir', isbn: '9780593135204', genre: 'Sci-Fi' });
    expect(r[0].coverUrl!.startsWith('https://')).toBe(true);
    const url = String((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]);
    expect(url).toContain('q=hail%20mary');
    expect(url).toContain(`key=${GOOGLE_BOOKS_KEY}`);
  });

  it('falls back to Open Library search when Google finds nothing', async () => {
    const olSearch = { docs: [{ title: 'Circe', author_name: ['Madeline Miller'], subject: ['Fantasy fiction'], isbn: ['9780316556347'], cover_i: 42 }] };
    const f = (async (u: string) => (u.includes('googleapis') ? json({ totalItems: 0 }) : json(olSearch))) as unknown as typeof fetch;
    const { books: r, googleOk } = await searchBooks('circe', f);
    expect(googleOk).toBe(true); // Google answered, it just had no match
    expect(r[0]).toMatchObject({ title: 'Circe', author: 'Madeline Miller', isbn: '9780316556347', genre: 'Fantasy' });
    expect(r[0].coverUrl).toBe('https://covers.openlibrary.org/b/id/42-L.jpg?default=false');
  });

  it('returns no books on network failure and for blank queries, never throws', async () => {
    const f = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    expect(await searchBooks('dune', f)).toEqual({ books: [], googleOk: false });
    expect((await searchBooks('   ', f)).books).toEqual([]);
  });

  it('reports when Google Books refused the request (quota/403), even if Open Library answered', async () => {
    const olSearch = { docs: [{ title: 'Circe', author_name: ['Madeline Miller'] }] };
    const f = (async (u: string) => (u.includes('googleapis')
      ? Promise.resolve({ ok: false, status: 429, json: async () => ({}) } as Response)
      : json(olSearch))) as unknown as typeof fetch;
    const { books, googleOk } = await searchBooks('circe', f);
    expect(googleOk).toBe(false);
    expect(books[0]).toMatchObject({ title: 'Circe' });
  });
});

describe('Google Books key', () => {
  it('is sent with ISBN lookups', async () => {
    const f = vi.fn(async () => json(google)) as unknown as typeof fetch;
    await lookupIsbn(ISBN, f);
    expect(String((f as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain(`key=${GOOGLE_BOOKS_KEY}`);
  });
});
