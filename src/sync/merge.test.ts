import { describe, it, expect } from 'vitest';
import { mergeLibraries, sameLibrary } from './merge';
import type { Book, Library } from '../types';

const DAY = 86400000;
const bk = (id: string, o: Partial<Book> = {}): Book => ({
  id, title: id, author: 'A', genre: 'G', color: '#000', status: 'unread', addedAt: 100, updatedAt: 100, ...o,
});
const lib = (books: Book[], tombstones: Record<string, number> = {}): Library => ({ books, tombstones });
const ids = (l: Library) => l.books.map(b => b.id);

describe('mergeLibraries', () => {
  it('unions disjoint libraries', () => {
    const m = mergeLibraries(lib([bk('a', { addedAt: 1 })]), lib([bk('b', { addedAt: 2 })]), 1000);
    expect(ids(m)).toEqual(['a', 'b']);
  });
  it('newer updatedAt wins for the same id', () => {
    const m = mergeLibraries(lib([bk('a', { title: 'old', updatedAt: 1 })]), lib([bk('a', { title: 'new', updatedAt: 2 })]), 1000);
    expect(m.books).toHaveLength(1);
    expect(m.books[0].title).toBe('new');
  });
  it('tombstone newer than book removes it; later edit survives', () => {
    const t = { a: 500 };
    expect(ids(mergeLibraries(lib([bk('a', { updatedAt: 400 })]), lib([], t), 1000))).toEqual([]);
    expect(ids(mergeLibraries(lib([bk('a', { updatedAt: 600 })]), lib([], t), 1000))).toEqual(['a']);
  });
  it('stale device cannot resurrect a deleted book', () => {
    const stale = lib([bk('a', { updatedAt: 100 })]);
    const deleted = lib([], { a: 200 });
    const m = mergeLibraries(stale, deleted, 1000);
    expect(ids(m)).toEqual([]);
    expect(m.tombstones.a).toBe(200);
  });
  it('same ISBN under two ids keeps earlier addedAt id with newer fields', () => {
    const x = bk('x', { isbn: '9780441172719', addedAt: 10, updatedAt: 10, title: 'old' });
    const y = bk('y', { isbn: '9780441172719', addedAt: 20, updatedAt: 50, title: 'new' });
    const m = mergeLibraries(lib([x]), lib([y]), 1000);
    expect(m.books).toHaveLength(1);
    expect(m.books[0].id).toBe('x');
    expect(m.books[0].title).toBe('new');
    expect(m.books[0].addedAt).toBe(10);
  });
  it('two reading books: only the newer stays reading', () => {
    const m = mergeLibraries(
      lib([bk('a', { status: 'reading', updatedAt: 10 })]),
      lib([bk('b', { status: 'reading', updatedAt: 20 })]), 1000);
    expect(m.books.find(b => b.id === 'a')!.status).toBe('unread');
    expect(m.books.find(b => b.id === 'b')!.status).toBe('reading');
  });
  it('drops tombstones older than 180 days', () => {
    const now = 1000 * DAY;
    const m = mergeLibraries(lib([], { old: now - 181 * DAY, fresh: now - 10 * DAY }), lib([]), now);
    expect(Object.keys(m.tombstones)).toEqual(['fresh']);
  });
  it('is commutative and idempotent, and leaves inputs untouched', () => {
    const a = lib([bk('a', { updatedAt: 5 }), bk('c', { status: 'reading', updatedAt: 9, addedAt: 3 })], { z: 50 });
    const b = lib([bk('a', { title: 'b', updatedAt: 6 }), bk('d', { status: 'reading', updatedAt: 8, addedAt: 4 })], { c: 20 });
    const before = JSON.stringify([a, b]);
    const ab = mergeLibraries(a, b, 1000);
    const ba = mergeLibraries(b, a, 1000);
    expect(sameLibrary(ab, ba)).toBe(true);
    expect(sameLibrary(mergeLibraries(ab, ab, 1000), ab)).toBe(true);
    expect(JSON.stringify([a, b])).toBe(before);
  });
  it('sorts by addedAt then id', () => {
    const m = mergeLibraries(lib([bk('b', { addedAt: 1 }), bk('a', { addedAt: 1 }), bk('c', { addedAt: 0 })]), lib([]), 1000);
    expect(ids(m)).toEqual(['c', 'a', 'b']);
  });
});

describe('isbn dedupe resurrection', () => {
  it('deleting the keeper does not let a stale loser id come back', () => {
    const x = bk('x', { isbn: '9780441172719', addedAt: 10, updatedAt: 10 });
    const y = bk('y', { isbn: '9780441172719', addedAt: 20, updatedAt: 50 });
    const merged = mergeLibraries(lib([x]), lib([y]), 1000);
    expect(merged.tombstones.y).toBe(50);
    // device A deletes the keeper; device B is stale and still has y
    const a = lib([], { ...merged.tombstones, x: 500 });
    const m = mergeLibraries(a, lib([y]), 1000);
    expect(ids(m)).toEqual([]);
    expect(sameLibrary(m, mergeLibraries(lib([y]), a, 1000))).toBe(true);
    expect(sameLibrary(mergeLibraries(m, m, 1000), m)).toBe(true);
  });
});

describe('sameLibrary', () => {
  it('ignores book order', () => {
    expect(sameLibrary(lib([bk('a'), bk('b')]), lib([bk('b'), bk('a')]))).toBe(true);
    expect(sameLibrary(lib([bk('a')]), lib([bk('a', { title: 'x' })]))).toBe(false);
    expect(sameLibrary(lib([], { a: 1 }), lib([], { a: 2 }))).toBe(false);
  });
});
