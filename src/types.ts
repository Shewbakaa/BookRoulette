export type BookStatus = 'unread' | 'reading' | 'finished';

export interface Book {
  id: string;
  isbn?: string;
  title: string;
  author: string;
  genre: string;
  coverUrl?: string;
  color: string;
  status: BookStatus;
  addedAt: number;
  finishedAt?: number;
  updatedAt: number;
}

export type BookInput = Pick<Book, 'title' | 'author' | 'genre'> & {
  isbn?: string;
  coverUrl?: string;
};

export interface Library {
  books: Book[];
  tombstones: Record<string, number>;
}
