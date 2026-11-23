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
    reauthGoogle: vi.fn(async () => {}),
    reauthPassword: vi.fn(async (_p: string) => {}),
    deleteAccount: vi.fn(async (): Promise<void> => { set(null); }),
    remoteFor: vi.fn(() => ({ listen: vi.fn(() => () => {}), write: vi.fn(async () => {}) })),
  };
  return { cloud, set };
}

let fake = makeCloud();

vi.mock('../sync/cloud', () => ({
  loadCloud: async () => fake.cloud as unknown as Cloud,
  authErrorMessage: (e: unknown) =>
    (e as { code?: string }).code === 'auth/invalid-credential'
      ? "That email and password don't match. Check them and try again."
      : 'Something went wrong. Please try again.',
}));

const { openAccount, accountDetail, initSync, ACCOUNT_COPY, __resetAccountForTests } = await import('./account');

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
      "Signing in stores your email (and, with Google, your name and photo) and your book list in BookRoulette's database so they can sync. Only you can read your books. You can delete it all here at any time.",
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
    expect(s.querySelector('.acct-err')!.textContent).toBe("That email and password don't match. Check them and try again.");
    expect(pass.value).toBe('');
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
  });

  it('password user: confirm, re-enter password, then reauth and delete; back to signed out', async () => {
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    expect(sheetEl().querySelector('.acct-email')!.textContent).toBe('me@example.com');
    expect(sheetEl().textContent).toContain(ACCOUNT_COPY.privacy);
    button('Delete my account and data').click();
    await confirmOk('Delete');
    expect(fake.cloud.deleteAccount).not.toHaveBeenCalled();
    const reauth = sheetEl().querySelector<HTMLElement>('.acct-reauth')!;
    expect(reauth.hidden).toBe(false);
    expect(reauth.textContent).toContain(ACCOUNT_COPY.reauth);
    const pass = reauth.querySelector<HTMLInputElement>('input[type="password"]')!;
    pass.value = 'pw123456';
    reauth.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    expect(pass.value).toBe('');
    await flush();
    expect(fake.cloud.reauthPassword).toHaveBeenCalledWith('pw123456');
    expect(fake.cloud.deleteAccount).toHaveBeenCalledTimes(1);
    expect(fake.cloud.reauthPassword.mock.invocationCallOrder[0])
      .toBeLessThan(fake.cloud.deleteAccount.mock.invocationCallOrder[0]);
    expect(sheetEl().querySelector('.acct-email')).toBeNull();
    expect(button('Continue with Google')).toBeTruthy();
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
    expect(accountDetail()).toBe('Sign in to sync');
  });

  it('wrong password: shows the error and does not delete', async () => {
    fake.cloud.reauthPassword.mockImplementationOnce(async () => {
      throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
    });
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    button('Delete my account and data').click();
    await confirmOk('Delete');
    const reauth = sheetEl().querySelector<HTMLElement>('.acct-reauth')!;
    reauth.querySelector<HTMLInputElement>('input[type="password"]')!.value = 'nope1234';
    reauth.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await flush();
    expect(fake.cloud.deleteAccount).not.toHaveBeenCalled();
    expect(sheetEl().querySelector('.acct-err')!.textContent).toMatch(/don.t match/);
  });

  it('Google user: Confirm with Google calls reauthGoogle synchronously in the tap, then deletes', async () => {
    openAccount();
    await flush();
    fake.set({ uid: 'g1', email: 'g@example.com', provider: 'google' });
    await flush();
    button('Delete my account and data').click();
    await confirmOk('Delete');
    button(ACCOUNT_COPY.googleConfirm).click();
    // No await before the popup: it must already have been called when click() returns.
    expect(fake.cloud.reauthGoogle).toHaveBeenCalledTimes(1);
    expect(fake.cloud.deleteAccount).not.toHaveBeenCalled();
    await flush();
    expect(fake.cloud.deleteAccount).toHaveBeenCalledTimes(1);
    expect(button('Continue with Google')).toBeTruthy();
  });

  it('a failure after delete started signs out, clears the flag and never restarts sync', async () => {
    fake.cloud.deleteAccount.mockImplementationOnce(async () => {
      throw Object.assign(new Error('x'), { code: 'auth/network-request-failed' });
    });
    openAccount();
    await flush();
    fake.set({ uid: 'g1', email: 'g@example.com', provider: 'google' });
    await flush();
    expect(fake.cloud.remoteFor).toHaveBeenCalledTimes(1);
    button('Delete my account and data').click();
    await confirmOk('Delete');
    button(ACCOUNT_COPY.googleConfirm).click();
    await flush();
    expect(fake.cloud.deleteAccount).toHaveBeenCalledTimes(1);
    expect(fake.cloud.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
    expect(document.body.textContent).toContain(ACCOUNT_COPY.deleteFailed);
    expect(button('Continue with Google')).toBeTruthy();
    // Close the sheet: still no new engine, no write.
    sheetEl().querySelector<HTMLButtonElement>('.sheet-x')!.click();
    await flush();
    expect(fake.cloud.remoteFor).toHaveBeenCalledTimes(1);
    const remote = fake.cloud.remoteFor.mock.results[0].value;
    expect(remote.write).not.toHaveBeenCalled();
  });

  it('Enter in the password field submits the sign-in form', async () => {
    openAccount();
    await flush();
    const s = sheetEl();
    const form = s.querySelector<HTMLFormElement>('form.acct-form')!;
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent).toBe('Sign in');
    s.querySelector<HTMLInputElement>('input[type="email"]')!.value = 'a@b.co';
    s.querySelector<HTMLInputElement>('input[type="password"]')!.value = 'secret12';
    form.requestSubmit();
    await flush();
    expect(fake.cloud.signInEmail).toHaveBeenCalledWith('a@b.co', 'secret12');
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

  it('missing email keeps the typed password; a real attempt clears it', async () => {
    openAccount();
    await flush();
    const s = sheetEl();
    const pass = s.querySelector<HTMLInputElement>('input[type="password"]')!;
    pass.value = 'hunter22';
    button('Sign in').click();
    expect(s.querySelector('.acct-err')!.textContent).toBe('Enter your email and password.');
    expect(pass.value).toBe('hunter22');
    expect(fake.cloud.signInEmail).not.toHaveBeenCalled();
    s.querySelector<HTMLInputElement>('input[type="email"]')!.value = 'a@b.co';
    button('Sign in').click();
    expect(pass.value).toBe('');
  });

  it('delete persists the cleared flag and a deleting marker before deleteAccount, then clears the marker', async () => {
    let seen: [string | null, string | null] = [null, null];
    fake.cloud.deleteAccount.mockImplementationOnce(async () => {
      seen = [localStorage.getItem('bookroulette.signedIn'), localStorage.getItem('bookroulette.deleting')];
      fake.set(null);
    });
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    expect(localStorage.getItem('bookroulette.signedIn')).toBe('1');
    button('Delete my account and data').click();
    await confirmOk('Delete');
    const reauth = sheetEl().querySelector<HTMLElement>('.acct-reauth')!;
    reauth.querySelector<HTMLInputElement>('input[type="password"]')!.value = 'pw123456';
    reauth.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
    await flush();
    expect(seen).toEqual([null, 'u1']);
    expect(localStorage.getItem('bookroulette.deleting')).toBeNull();
  });

  it('a failed delete clears the deleting marker once sign-out finishes', async () => {
    fake.cloud.deleteAccount.mockImplementationOnce(async () => { throw new Error('x'); });
    openAccount();
    await flush();
    fake.set({ uid: 'g1', email: 'g@example.com', provider: 'google' });
    await flush();
    button('Delete my account and data').click();
    await confirmOk('Delete');
    button(ACCOUNT_COPY.googleConfirm).click();
    await flush();
    expect(fake.cloud.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bookroulette.deleting')).toBeNull();
  });

  it('killed mid-delete: a restored session for that uid never starts sync, signs out and says so', async () => {
    localStorage.setItem('bookroulette.deleting', 'u1');
    localStorage.setItem('bookroulette.signedIn', '1'); // even if the flag somehow survived
    fake.cloud.onUser.mockImplementation((fn: UserFn) => {
      fn({ uid: 'u1', email: 'me@example.com', provider: 'password' }); // Firebase restores the session
      return () => {};
    });
    initSync();
    await flush();
    expect(fake.cloud.onUser).toHaveBeenCalled();
    expect(fake.cloud.remoteFor).not.toHaveBeenCalled(); // no engine, so nothing can be written
    expect(fake.cloud.signOut).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('bookroulette.signedIn')).toBeNull();
    expect(localStorage.getItem('bookroulette.deleting')).toBeNull();
    expect(document.body.textContent).toContain(ACCOUNT_COPY.deleteFailed);
    expect(accountDetail()).toBe('Sign in to sync');
  });

  it('a restored session for a different uid syncs normally', async () => {
    localStorage.setItem('bookroulette.deleting', 'other');
    localStorage.setItem('bookroulette.signedIn', '1');
    fake.cloud.onUser.mockImplementation((fn: UserFn) => {
      fn({ uid: 'u1', email: 'me@example.com', provider: 'password' });
      return () => {};
    });
    initSync();
    await flush();
    expect(fake.cloud.remoteFor).toHaveBeenCalledTimes(1);
    expect(fake.cloud.signOut).not.toHaveBeenCalled();
  });

  it('while a returning session restores, shows "Checking your account…" instead of the sign-in form', async () => {
    localStorage.setItem('bookroulette.signedIn', '1');
    let userFn: UserFn = () => {};
    fake.cloud.onUser.mockImplementation((fn: UserFn) => { userFn = fn; return () => {}; });
    initSync();
    expect(accountDetail()).toBe(ACCOUNT_COPY.checking);
    openAccount();
    await flush();
    expect(sheetEl().textContent).toContain(ACCOUNT_COPY.checking);
    expect(sheetEl().querySelector('.acct-google')).toBeNull();
    userFn({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    expect(sheetEl().querySelector('.acct-email')!.textContent).toBe('me@example.com');
    userFn(null);
    await flush();
    expect(button('Continue with Google')).toBeTruthy();
    expect(accountDetail()).toBe('Sign in to sync');
  });

  it('shows "Up to date" once synced', async () => {
    fake.cloud.remoteFor.mockImplementation(() => ({
      listen: vi.fn((onDoc: (d: unknown, m: { fromServer: boolean; pendingWrites: boolean }) => void) => {
        queueMicrotask(() => onDoc({ app: 'bookroulette', version: 1, books: [], tombstones: {} }, { fromServer: true, pendingWrites: false }));
        return () => {};
      }),
      write: vi.fn(async () => {}),
    }));
    openAccount();
    await flush();
    fake.set({ uid: 'u1', email: 'me@example.com', provider: 'password' });
    await flush();
    expect(sheetEl().querySelector('.acct-status')!.textContent).toBe('Up to date');
  });

  it('Google reauth failure in the Home Screen app explains how to delete from Safari', async () => {
    fake.cloud.reauthGoogle.mockImplementationOnce(async () => {
      throw Object.assign(new Error('x'), { code: 'auth/popup-blocked' });
    });
    const had = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) });
    try {
      openAccount();
      await flush();
      fake.set({ uid: 'g1', email: 'g@example.com', provider: 'google' });
      await flush();
      button('Delete my account and data').click();
      await confirmOk('Delete');
      button(ACCOUNT_COPY.googleConfirm).click();
      await flush();
      expect(fake.cloud.deleteAccount).not.toHaveBeenCalled();
      expect(sheetEl().querySelector('.acct-err')!.textContent).toContain(ACCOUNT_COPY.googleDeleteHint);
    } finally {
      if (had) Object.defineProperty(window, 'matchMedia', had);
      else delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });
});
