import type { BookInput } from './types';
import { normalizeGenre } from './genres';
import { normalizeIsbn } from './isbn';

const https = (u?: string): string | undefined => (u ? u.replace(/^http:\/\//i, 'https://') : undefined);

export const LOOKUP_TIMEOUT_MS = 6000;

async function getJson(url: string, f: typeof fetch): Promise<any | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), LOOKUP_TIMEOUT_MS);
  // Race so a fetch that ignores the signal still times out.
  const timeout = new Promise<null>((resolve) => ctl.signal.addEventListener('abort', () => resolve(null)));
  try {
    return await Promise.race([
      (async () => {
        const res = await f(url, { signal: ctl.signal });
        if (!res.ok) return null;
        return await res.json();
      })(),
      timeout,
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fromGoogle(isbn: string, f: typeof fetch): Promise<BookInput | null> {
  const data = await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`, f);
  const v = data?.items?.[0]?.volumeInfo;
  if (!v?.title) return null;
  const thumb = https(v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail)?.replace('zoom=1', 'zoom=2');
  return {
    isbn,
    title: String(v.title),
    author: Array.isArray(v.authors) ? v.authors.join(', ') : '',
    genre: normalizeGenre(Array.isArray(v.categories) ? v.categories : []),
    coverUrl: thumb ?? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`,
  };
}

async function fromOpenLibrary(isbn: string, f: typeof fetch): Promise<BookInput | null> {
  const data = await getJson(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, f);
  const d = data?.[`ISBN:${isbn}`];
  if (!d?.title) return null;
  const subjects: string[] = (d.subjects ?? []).map((s: { name?: string }) => s?.name ?? '').filter(Boolean);
  const authors: string[] = (d.authors ?? []).map((a: { name?: string }) => a?.name ?? '').filter(Boolean);
  return {
    isbn,
    title: String(d.title),
    author: authors.join(', '),
    genre: normalizeGenre(subjects),
    coverUrl: https(d.cover?.large ?? d.cover?.medium) ?? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`,
  };
}

/** Looks up a normalized ISBN-13. Never throws; returns null when nothing is found. */
export async function lookupIsbn(isbn: string, fetchFn: typeof fetch = fetch): Promise<BookInput | null> {
  try {
    return (await fromGoogle(isbn, fetchFn)) ?? (await fromOpenLibrary(isbn, fetchFn));
  } catch {
    return null;
  }
}

const SEARCH_LIMIT = 8;

/** Prefer ISBN-13; convert an ISBN-10 if that's all there is. */
function pickIsbn(ids: unknown): string | undefined {
  if (!Array.isArray(ids)) return undefined;
  const raw = ids
    .map((x) => (typeof x === 'string' ? x : (x as { identifier?: string })?.identifier ?? ''))
    .filter(Boolean);
  for (const r of raw) {
    const n = normalizeIsbn(r);
    if (n) return n;
  }
  return undefined;
}

const dedupeKey = (b: BookInput): string => `${b.title}|${b.author}`.toLowerCase().replace(/\s+/g, ' ');

async function searchGoogle(q: string, f: typeof fetch): Promise<BookInput[]> {
  const data = await getJson(
    `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=${SEARCH_LIMIT * 2}&printType=books`,
    f,
  );
  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  return items.flatMap((it) => {
    const v = it?.volumeInfo;
    if (!v?.title) return [];
    const isbn = pickIsbn(v.industryIdentifiers);
    const thumb = https(v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail)?.replace('zoom=1', 'zoom=2');
    const b: BookInput = {
      title: String(v.title),
      author: Array.isArray(v.authors) ? v.authors.join(', ') : '',
      genre: normalizeGenre(Array.isArray(v.categories) ? v.categories : []),
    };
    if (isbn) b.isbn = isbn;
    const cover = thumb ?? (isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false` : undefined);
    if (cover) b.coverUrl = cover;
    return [b];
  });
}

async function searchOpenLibrary(q: string, f: typeof fetch): Promise<BookInput[]> {
  const data = await getJson(
    `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}&fields=title,author_name,subject,isbn,cover_i`,
    f,
  );
  const docs: any[] = Array.isArray(data?.docs) ? data.docs : [];
  return docs.flatMap((d) => {
    if (!d?.title) return [];
    const b: BookInput = {
      title: String(d.title),
      author: Array.isArray(d.author_name) ? d.author_name.join(', ') : '',
      genre: normalizeGenre(Array.isArray(d.subject) ? d.subject.slice(0, 12) : []),
    };
    const isbn = pickIsbn(d.isbn);
    if (isbn) b.isbn = isbn;
    if (typeof d.cover_i === 'number') b.coverUrl = `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg?default=false`;
    else if (isbn) b.coverUrl = `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`;
    return [b];
  });
}

/**
 * Title/author search: Google Books first, Open Library if Google finds nothing.
 * Up to 8 results, one per title+author. Never throws; [] when nothing is found.
 */
export async function searchBooks(query: string, fetchFn: typeof fetch = fetch): Promise<BookInput[]> {
  const q = query.trim().replace(/\s+/g, ' ');
  if (!q) return [];
  try {
    let found = await searchGoogle(q, fetchFn);
    if (!found.length) found = await searchOpenLibrary(q, fetchFn);
    const seen = new Set<string>();
    return found.filter((b) => !seen.has(dedupeKey(b)) && !!seen.add(dedupeKey(b))).slice(0, SEARCH_LIMIT);
  } catch {
    return [];
  }
}
