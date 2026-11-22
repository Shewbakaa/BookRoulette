import { describe, it, expect, vi } from 'vitest';
import { authErrorMessage, loadCloud } from './cloud';

// The real project config is committed; these tests cover the "no config" path.
vi.mock('../firebaseConfig', () => ({ firebaseConfig: null }));

const err = (code: string) => Object.assign(new Error(code), { code });

describe('authErrorMessage', () => {
  it.each([
    ['auth/wrong-password', /don.t match/],
    ['auth/invalid-credential', /don.t match/],
    ['auth/user-not-found', /no account/],
    ['auth/email-already-in-use', /already has an account/],
    ['auth/weak-password', /longer password/],
    ['auth/popup-blocked', /blocked/],
    ['auth/popup-closed-by-user', /closed/],
    ['auth/network-request-failed', /connection/],
    ['auth/requires-recent-login', /confirm it.s you/],
    ['auth/user-mismatch', /different Google account/],
  ])('%s', (code, re) => {
    expect(authErrorMessage(err(code))).toMatch(re);
  });
  it('falls back for unknown errors and non-errors', () => {
    expect(authErrorMessage(err('auth/whatever'))).toMatch(/went wrong/);
    expect(authErrorMessage('nope')).toMatch(/went wrong/);
    expect(authErrorMessage(null)).toMatch(/went wrong/);
  });
  it('never uses em dashes', () => {
    for (const c of ['auth/wrong-password', 'auth/user-not-found', 'auth/email-already-in-use',
      'auth/weak-password', 'auth/popup-blocked', 'auth/popup-closed-by-user',
      'auth/network-request-failed', 'auth/too-many-requests', 'auth/invalid-email', 'x']) {
      expect(authErrorMessage(err(c))).not.toContain('—');
    }
  });
});

describe('loadCloud', () => {
  it('returns null while firebaseConfig is null', async () => {
    expect(await loadCloud()).toBeNull();
  });
});
