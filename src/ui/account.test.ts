import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Cloud, CloudUser } from '../sync/cloud';

vi.mock('./fx', () => ({
  reducedMotion: () => true,
  pressSpring: () => () => {},
  afterAnim: () => Promise.resolve(),
  play: () => Promise.resolve(),
  revealList: () => {},
  sheetIn: () => Promise.resolve(),
  sheetOut: () => Promise.resolve(),
}));

// Node's own experimental localStorage can shadow jsdom's; use a plain in-memory one.
class MemStorage implements Storage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(k: string) { return this.data.has(k) ? this.data.get(k)! : null; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  removeItem(k: string) { this.data.delete(k); }
  setItem(k: string, v: string) { this.data.set(k, String(v)); }
}
vi.stubGlobal('localStorage', new MemStorage());

type UserFn = (u: CloudUser | null) => void;

function makeCloud() {
  let userFn: UserFn = () => {};
  const set = (u: CloudUser | null) => userFn(u);
  const cloud = {
    onUser: vi.fn((fn: UserFn) => { userFn = fn; fn(null); return () => {}; }),
    signInGoogle: vi.fn(async () => { set({ uid: 'g1', email: 'reader@example.com', provider: 'google' }); }),
    signInEmail: vi.fn(async (_e: string, _p: string): Promise<void> => {
      throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
    }),
    signUpEmail: vi.fn(async () => {}),
    resetPassword: vi.fn(async () => {}),
    signOut: vi.fn(async () => { set(null); }),
    deleteAccount: vi.fn(async (): Promise<'ok' | 'needs-reauth'> => { set(null); return 'ok'; }),
    remoteFor: vi.fn(() => ({ listen: () => () => {}, write: async () => {} })),
  };
  return { cloud, set };
}

let fake = makeCloud();

vi.mock('../sync/cloud', () => ({
  loadCloud: async () => fake.cloud as unknown as Cloud,
  authErrorMessage: (e: unknown) =>
    (e as { code?: string }).code === 'auth/invalid-credential'
      ? 'That email and password don’t match. Check them and try again.'
      : 'Something went wrong. Please try again.',
}));

const { openAccount, accountDetail, ACCOUNT_COPY, __resetAccountForTests } = await import('./account');

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
const sheetEl = (): HTMLElement => document.querySelector<HTMLElement>('.sheet-account:last-of-type')!;
const button = (text: string): HTMLButtonElement =>
  [...sheetEl().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;
const confirmOk = async (label: string): Promise<void> => {
  await flush();
  [...document.querySelectorAll<HTMLButtonElement>('.prompt-back:not(.out) button')].find((b) => b.textContent === label)!.click();
  await flush();
};

beforeEach(() => {
  __resetAccountForTests();
  document.body.replaceChildren();
  localStorage.clear();
  fake = makeCloud();
});

describe('Account sheet', () => {
  it('signed out: shows the pitch and privacy note; Google calls signInGoogle and signs in', async () => {
    openAccount();
    await flush();
    const s = sheetEl();
    expect(s.textContent).toContain(ACCOUNT_COPY.pitch);
    expect(s.querySelector('.acct-privacy')!.textContent).toBe(
      "Signing in stores your email and your book list in BookRoulette's database so they can sync. Only you can read your books. Nothing else is collected, and you can delete it all here at any time.",
    );
    expect(accountDetail()).toBe('Sign in to sync');
    button('Continue with Google').click();
    await flush();
    expect(fake.cloud.signInGoogle).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bookroulette.signedIn')).toBe('1');
    expect(sheetEl().querySelector('.acct-email')!.textContent).toBe('reader@example.com');
  });

  it('failed email sign-in shows the friendly error and clears the password', async () => {
    openAccount();
    await flush();
    const s = sheetEl();
    s.querySelector<HTMLInputElement>('input[type="email"]')!.value = 'a@b.co';
    const pass = s.querySelector<HTMLInputElement>('input[type="password"]')!;
    pass.value = 'hunter22';
    button('Sign in').click();
    expect(pass.value).toBe('');
    await flush();
    expect(fake.cloud.signInEmail).toHaveBeenCalledWith('a@b.co', 'hunter22');
    expect(s.querySelector('.acct-err')!.textContent).toBe('That email and password don’t match. Check them and try again.');
    expect(pass.value).toBe('');
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
  });

  it('signed in: shows the email and Delete; confirming delete calls deleteAccount and returns to signed out', async () => {
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    expect(sheetEl().querySelector('.acct-email')!.textContent).toBe('me@example.com');
    expect(button('Delete my account and data')).toBeTruthy();
    expect(sheetEl().textContent).toContain(ACCOUNT_COPY.privacy);
    button('Delete my account and data').click();
    await confirmOk('Delete');
    expect(fake.cloud.deleteAccount).toHaveBeenCalledTimes(1);
    expect(sheetEl().querySelector('.acct-email')).toBeNull();
    expect(button('Continue with Google')).toBeTruthy();
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
    expect(accountDetail()).toBe('Sign in to sync');
  });

  it('delete needing a fresh sign-in asks password users for their password and retries', async () => {
    fake.cloud.deleteAccount
      .mockImplementationOnce(async () => 'needs-reauth')
      .mockImplementationOnce(async () => { fake.set(null); return 'ok'; });
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    button('Delete my account and data').click();
    await confirmOk('Delete');
    const reauth = sheetEl().querySelector<HTMLElement>('.acct-reauth')!;
    expect(reauth.hidden).toBe(false);
    expect(reauth.textContent).toContain(ACCOUNT_COPY.reauth);
    const pass = reauth.querySelector<HTMLInputElement>('input[type="password"]')!;
    pass.value = 'pw123456';
    button('Delete').click();
    expect(pass.value).toBe('');
    await flush();
    expect(fake.cloud.deleteAccount).toHaveBeenLastCalledWith({ password: 'pw123456' });
    expect(button('Continue with Google')).toBeTruthy();
  });

  it('delete while offline does not call deleteAccount', async () => {
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    button('Delete my account and data').click();
    await flush();
    expect(sheetEl().querySelector('.acct-err')!.textContent).toBe(ACCOUNT_COPY.deleteOffline);
    expect(fake.cloud.deleteAccount).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('sign out confirms, signs out and keeps the flag cleared', async () => {
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'google' });
    await flush();
    button('Sign out').click();
    await confirmOk('Sign out');
    expect(fake.cloud.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
    expect(button('Continue with Google')).toBeTruthy();
  });
});
