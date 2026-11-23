// Account & sync UI. Firebase lives in ../sync/cloud, which is only ever loaded with a dynamic
// import (when Account is opened, or on startup for someone who was signed in before), so the
// main bundle stays Firebase-free.
import type { Cloud, CloudUser } from '../sync/cloud';
import { SyncEngine, type SyncStatus } from '../sync/engine';
import { firebaseConfig } from '../firebaseConfig';
import { store } from '../store';
import { openSheet, type Sheet } from './drawer';
import { pressSpring } from './fx';
import { askConfirm } from './prompt';
import { toast } from './toast';

const FLAG = 'bookroulette.signedIn';
/** uid whose account deletion started. Survives the app being killed mid-delete. */
const DELETING = 'bookroulette.deleting';

export const ACCOUNT_COPY = {
  pitch: 'Sign in to keep your books safe and the same on all your devices.',
  privacy: "Signing in stores your email (and, with Google, your name and photo) and your book list in BookRoulette's database so they can sync. Only you can read your books. You can delete it all here at any time.",
  popupHint: "Google sign-in often doesn't work in the Home Screen app. Use email and password here, or use BookRoulette in Safari.",
  googleDeleteHint: 'To delete a Google account, open BookRoulette in Safari, sign in with Google and delete it there.',
  signedIn: 'Signed in. Syncing your books',
  signOutConfirm: 'Sign out? Your books stay on this device and will be added to whichever account signs in next.',
  checking: 'Checking your account…',
  upToDate: 'Up to date',
  deleteConfirm: "Delete your account and synced books? Books on this device stay. This can't be undone.",
  deleteOffline: "You're offline. Connect to delete your account.",
  reauth: 'Enter your password to confirm',
  confirmIt: "Confirm it's you",
  googleConfirm: 'Confirm with Google',
  deleteFailed: "Couldn't finish deleting your account. Sign in again to try once more. Your books stay on this device.",
  loading: 'Still getting ready. Try again in a moment.',
  deletedElsewhere: 'Your synced library was deleted. Your books stay on this device.',
  deleted: 'Account deleted. Your books stay on this device.',
} as const;

/* ------------------------------------------------------------------ */
/* Session state (module-level: one account per app)                   */
/* ------------------------------------------------------------------ */

let cloud: Cloud | null = null;
let errorText: (err: unknown) => string = () => 'Something went wrong. Please try again.';
let loading: Promise<Cloud | null> | null = null;
let loadFailed = false;
let user: CloudUser | null = null;
let engine: SyncEngine | null = null;
let engineOff: (() => void) | null = null;
let status: SyncStatus = 'idle';
/** True from the moment account deletion starts: sync must never restart for this session. */
let deleting = false;
const listeners = new Set<() => void>();

const notify = (): void => { listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } }); };

/** Subscribe to account/sync changes (for the menu row detail). Returns an unsubscribe. */
export function onAccountChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const flagged = (): boolean => {
  try { return localStorage.getItem(FLAG) === '1'; } catch { return false; }
};
const deletingUid = (): string | null => {
  try { return localStorage.getItem(DELETING); } catch { return null; }
};
const setDeleting = (uid: string | null): void => {
  try {
    if (uid) localStorage.setItem(DELETING, uid);
    else localStorage.removeItem(DELETING);
  } catch { /* storage unavailable */ }
};
/** A returning user's session is still being restored (Firebase loading or answering). */
const restoring = (): boolean => !user && flagged() && !loadFailed;
const setFlag = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(FLAG, '1');
    else localStorage.removeItem(FLAG);
  } catch { /* storage unavailable: the session just won't auto-resume */ }
};

function stopEngine(): void {
  engineOff?.();
  engineOff = null;
  engine?.stop();
  engine = null;
  status = 'idle';
}

function startEngine(u: CloudUser): void {
  if (!cloud) return;
  stopEngine();
  const e = new SyncEngine(store, cloud.remoteFor(u.uid));
  engine = e;
  engineOff = e.onStatus((s) => {
    if (engine !== e) return;
    status = s;
    if (s === 'deleted') void onRemoteDeleted();
    notify();
  });
  e.start();
  status = e.status();
}

/** The cloud doc vanished (deleted on another device): sign out here, keep the books. */
async function onRemoteDeleted(): Promise<void> {
  stopEngine();
  setFlag(false);
  user = null;
  notify();
  toast(ACCOUNT_COPY.deletedElsewhere, 'info', 5000);
  try { await cloud?.signOut(); } catch { /* already effectively signed out here */ }
}

function onUser(u: CloudUser | null): void {
  if (!u) {
    // Signed out (here, elsewhere, or the account's token was revoked).
    stopEngine();
    user = null;
    setFlag(false);
    notify();
    return;
  }
  if (!deleting && deletingUid() === u.uid) {
    // The app was closed while this account was being deleted. The cloud copy may be half
    // gone, so never sync it again: sign out and let the person retry the delete.
    stopEngine();
    user = null;
    setFlag(false);
    notify();
    toast(ACCOUNT_COPY.deleteFailed, 'warn', 6000);
    void cloud?.signOut().then(() => setDeleting(null), () => { /* retried on the next restore */ });
    return;
  }
  const same = user?.uid === u.uid && engine;
  user = u;
  if (deleting) { notify(); return; } // never resume syncing mid-delete
  setFlag(true);
  if (!same) startEngine(u);
  notify();
}

/** Loads Firebase once (dynamic import) and starts listening for the signed-in user. */
function ensureCloud(): Promise<Cloud | null> {
  if (cloud) return Promise.resolve(cloud);
  if (!loading) {
    loading = import('../sync/cloud')
      .then(async (mod) => {
        errorText = mod.authErrorMessage;
        const c = await mod.loadCloud();
        if (c && !cloud) {
          cloud = c;
          loadFailed = false;
          c.onUser(onUser);
        }
        return c;
      })
      .catch((e: unknown) => {
        loading = null; // allow a retry (for example once back online)
        loadFailed = true;
        notify();
        throw e;
      });
  }
  return loading;
}

/**
 * Called once from main.ts. Resumes the sync session for someone who was signed in before;
 * does nothing (and loads nothing) otherwise. Never throws or blocks startup.
 */
export function initSync(): void {
  if (!firebaseConfig || !flagged()) return;
  const resume = (): void => { void ensureCloud().catch(() => {}); };
  resume();
  window.addEventListener('online', () => { if (!cloud && flagged()) resume(); });
}

/** Detail for the menu's Account row. */
export function accountDetail(): string {
  if (!user) {
    if (restoring()) return ACCOUNT_COPY.checking;
    return flagged() && loadFailed ? 'Offline' : 'Sign in to sync';
  }
  if (deleting) return 'Deleting…';
  switch (status) {
    case 'syncing': return 'Syncing…';
    case 'offline': return 'Offline';
    case 'error': return 'Sync error';
    default: return user.email ?? 'Signed in';
  }
}

function statusLine(s: SyncStatus): string {
  if (deleting) return 'Deleting…';
  switch (s) {
    case 'synced': return ACCOUNT_COPY.upToDate;
    case 'offline': return "Offline. Changes will sync when you're back online.";
    case 'error': return "Couldn't sync. Tap Sync now to retry.";
    default: return 'Syncing…';
  }
}

const standalone = (): boolean => {
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches
      || (navigator as unknown as { standalone?: boolean }).standalone === true;
  } catch { return false; }
};

/* ------------------------------------------------------------------ */
/* Sheet                                                               */
/* ------------------------------------------------------------------ */

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

const btn = (cls: string, text: string): HTMLButtonElement => {
  const b = el('button', `btn ${cls}`, text);
  b.type = 'button';
  if (cls.includes('btn-primary')) {
    b.classList.add('springy');
    pressSpring(b);
  }
  return b;
};

function field(label: string, input: HTMLInputElement): HTMLLabelElement {
  const l = el('label', 'bf-field acct-field');
  l.append(el('span', 'bf-label', label), input);
  return l;
}

function textInput(type: 'email' | 'password', name: string, autocomplete: string): HTMLInputElement {
  const i = el('input', 'bf-input');
  i.type = type;
  i.name = name;
  i.autocomplete = autocomplete as AutoFill;
  i.spellcheck = false;
  i.autocapitalize = 'off';
  return i;
}

let openOne: Sheet | null = null;

/** Opens the Account sheet (signed-out form or signed-in status). */
export function openAccount(): void {
  if (openOne && !openOne.closed) return;
  let mode: 'in' | 'out' | 'checking' | null = null;
  let statusEl: HTMLElement | null = null;
  let emailEl: HTMLElement | null = null;

  const sheet = openSheet({
    title: 'Account',
    className: 'sheet-list sheet-account',
    onClose: () => {
      off();
      if (openOne === sheet) openOne = null;
    },
  });
  openOne = sheet;
  const view = el('div', 'acct-view');
  const privacy = el('p', 'acct-privacy', ACCOUNT_COPY.privacy);
  sheet.body.append(view, privacy);

  // Preload Firebase now, so the Google button can open its popup straight from the tap.
  void ensureCloud().catch(() => {});

  /* ---------- signed out ---------- */
  const renderOut = (): void => {
    const pitch = el('p', 'backup-note acct-pitch', ACCOUNT_COPY.pitch);
    const err = el('p', 'bf-err acct-err');
    err.setAttribute('role', 'alert');
    const google = btn('btn-primary btn-big acct-google', 'Continue with Google');
    const divider = el('div', 'acct-or', 'or use email');
    const email = textInput('email', 'email', 'username');
    email.inputMode = 'email';
    email.placeholder = 'you@example.com';
    const pass = textInput('password', 'password', 'current-password');
    const signIn = btn('btn-secondary btn-big acct-signin', 'Sign in');
    signIn.type = 'submit'; // Enter/Go signs in, and iOS offers to save the password
    const create = btn('btn-secondary btn-big acct-create', 'Create account');
    const forgot = btn('btn-tertiary acct-forgot', 'Forgot password?');
    const form = el('form', 'acct-form');
    form.noValidate = true;
    form.append(field('Email', email), field('Password', pass), err, signIn);
    const all = [google, signIn, create, forgot];

    // The Google popup must open straight from the tap, so wait until Firebase is loaded.
    const setGoogleReady = (ready: boolean): void => {
      google.setAttribute('aria-disabled', ready ? 'false' : 'true');
      google.classList.toggle('acct-waiting', !ready);
    };
    setGoogleReady(!!cloud);
    if (!cloud) void ensureCloud().then((c) => setGoogleReady(!!c), () => {});

    const busy = (on: boolean): void => { all.forEach((b) => { b.disabled = on; }); };
    const showErr = (msg: string): void => { err.textContent = msg; };

    // An explicit sign-in is a fresh start: forget an interrupted delete for any account.
    const fresh = (): void => { setDeleting(null); };

    const done = (): void => {
      setFlag(true);
      toast(ACCOUNT_COPY.signedIn, 'ok');
    };

    google.addEventListener('click', () => {
      if (!cloud) {
        showErr(ACCOUNT_COPY.loading);
        void ensureCloud().then((c) => setGoogleReady(!!c), () => {});
        return;
      }
      // Synchronous call from the tap: Safari only allows popups opened directly by a gesture.
      const run = cloud.signInGoogle();
      fresh();
      showErr('');
      busy(true);
      run.then(done, (e: unknown) => {
        const msg = errorText(e);
        showErr(standalone() ? `${msg} ${ACCOUNT_COPY.popupHint}` : msg);
      }).finally(() => busy(false));
    });

    const emailAttempt = (kind: 'in' | 'up'): void => {
      const addr = email.value.trim();
      const pw = pass.value;
      if (!addr || !pw) {
        showErr('Enter your email and password.');
        return;
      }
      pass.value = ''; // never keep the password around after a real attempt
      fresh();
      showErr('');
      busy(true);
      ensureCloud()
        .then((c) => {
          if (!c) throw new Error('no-cloud');
          return kind === 'in' ? c.signInEmail(addr, pw) : c.signUpEmail(addr, pw);
        })
        .then(done, (e: unknown) => showErr(errorText(e)))
        .finally(() => busy(false));
    };
    create.addEventListener('click', () => emailAttempt('up'));
    form.addEventListener('submit', (e) => { e.preventDefault(); emailAttempt('in'); });

    forgot.addEventListener('click', () => {
      const addr = email.value.trim();
      if (!addr) {
        showErr('Enter your email first, then tap Forgot password?');
        email.focus({ preventScroll: true });
        return;
      }
      showErr('');
      busy(true);
      ensureCloud()
        .then((c) => {
          if (!c) throw new Error('no-cloud');
          return c.resetPassword(addr);
        })
        .then(() => toast('Check your email', 'ok'), (e: unknown) => showErr(errorText(e)))
        .finally(() => busy(false));
    });

    create.classList.add('acct-create-gap');
    view.replaceChildren(pitch, google, divider, form, create, forgot);
  };

  /* ---------- signed in ---------- */
  const renderIn = (u: CloudUser): void => {
    emailEl = el('p', 'acct-email', u.email ?? 'Signed in');
    statusEl = el('p', 'acct-status', statusLine(status));
    statusEl.setAttribute('aria-live', 'polite');
    const err = el('p', 'bf-err acct-err');
    err.setAttribute('role', 'alert');
    const syncNow = btn('btn-secondary btn-big acct-sync', 'Sync now');
    const signOut = btn('btn-tertiary acct-signout', 'Sign out');
    const del = btn('btn-tertiary acct-delete', 'Delete my account and data');
    const reauth = el('div', 'acct-reauth');
    reauth.hidden = true;
    const btns = el('div', 'backup-btns acct-btns');
    btns.append(syncNow);
    const quiet = el('div', 'acct-quiet');
    quiet.append(signOut, del);
    const all = [syncNow, signOut, del];
    const busy = (on: boolean): void => { all.forEach((b) => { b.disabled = on; }); };
    const showErr = (msg: string): void => { err.textContent = msg; };

    syncNow.addEventListener('click', () => {
      showErr('');
      if (!user) return;
      if (!engine || status === 'error') {
        startEngine(user); // a failed listener can't recover: restart it
        notify();
        return;
      }
      void engine.syncNow();
    });

    signOut.addEventListener('click', () => {
      void askConfirm({ message: [ACCOUNT_COPY.signOutConfirm], ok: 'Sign out', cancel: 'Cancel' }).then(async (ok) => {
        if (!ok || !cloud) return;
        busy(true);
        stopEngine(); // first, so no pending write recreates the cloud copy
        try {
          await cloud.signOut();
          user = null;
          setFlag(false);
          notify();
          toast('Signed out', 'info');
        } catch (e) {
          showErr(errorText(e));
          if (user) startEngine(user);
          notify();
        } finally {
          busy(false);
        }
      });
    });

    const offline = (): boolean => {
      if (navigator.onLine !== false) return false;
      showErr(ACCOUNT_COPY.deleteOffline);
      return true;
    };

    // Runs only after a fresh sign-in succeeded. From here on sync never restarts.
    const doDelete = async (): Promise<void> => {
      if (!cloud) return;
      deleting = true;
      // Persist first: if iOS kills the app mid-delete, the next launch must neither resume
      // the session (flag) nor sync this account again (marker), or it would recreate users/{uid}.
      setFlag(false);
      setDeleting(u.uid);
      stopEngine(); // first, so a pending write can't recreate users/{uid}
      notify();
      try {
        await cloud.deleteAccount();
        setDeleting(null);
        deleting = false;
        user = null;
        setFlag(false);
        notify();
        toast(ACCOUNT_COPY.deleted, 'info', 4000);
      } catch {
        // The cloud copy may already be gone: don't sync again, sign out instead.
        deleting = false;
        user = null;
        setFlag(false);
        notify();
        toast(ACCOUNT_COPY.deleteFailed, 'warn', 6000);
        try {
          await cloud.signOut();
          setDeleting(null);
        } catch { /* flag is cleared and the marker stays: a restored session is signed out again */ }
      }
    };

    const reauthFailed = (e: unknown): void => {
      const msg = errorText(e);
      showErr(u.provider === 'google' && standalone() ? `${msg} ${ACCOUNT_COPY.googleDeleteHint}` : msg);
      busy(false);
    };

    const showConfirmStep = (): void => {
      const c = cloud;
      if (!c) return;
      const nodes: Node[] = [el('p', 'acct-confirm-title', ACCOUNT_COPY.confirmIt)];
      const cancel = btn('btn-tertiary acct-confirm-cancel', 'Cancel');
      cancel.addEventListener('click', () => { reauth.hidden = true; reauth.replaceChildren(); showErr(''); });
      if (u.provider === 'google') {
        const go = btn('btn-primary btn-big acct-reauth-google', ACCOUNT_COPY.googleConfirm);
        go.addEventListener('click', () => {
          const p = c.reauthGoogle(); // first statement: the popup must open from this tap
          showErr('');
          busy(true);
          p.then(() => doDelete(), reauthFailed);
        });
        all.push(go);
        nodes.push(go, cancel);
      } else {
        const form = el('form', 'acct-form');
        form.noValidate = true;
        const pass = textInput('password', 'password', 'current-password');
        const go = btn('btn-primary btn-big acct-reauth-go', 'Delete my account and data');
        go.type = 'submit';
        form.append(field(ACCOUNT_COPY.reauth, pass), go);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const pw = pass.value;
          pass.value = ''; // never keep the password around
          if (!pw) { showErr(ACCOUNT_COPY.reauth); return; }
          if (offline()) return;
          showErr('');
          busy(true);
          c.reauthPassword(pw).then(() => doDelete(), reauthFailed);
        });
        all.push(go);
        nodes.push(form, cancel);
        window.setTimeout(() => pass.focus({ preventScroll: true }), 0);
      }
      reauth.replaceChildren(...nodes);
      reauth.hidden = false;
    };

    del.addEventListener('click', () => {
      showErr('');
      if (offline()) return;
      void askConfirm({ message: [ACCOUNT_COPY.deleteConfirm], ok: 'Delete', cancel: 'Cancel' }).then((ok) => {
        if (ok) showConfirmStep();
      });
    });

    view.replaceChildren(emailEl, statusEl, btns, err, reauth, quiet);
  };

  const renderChecking = (): void => {
    view.replaceChildren(el('p', 'backup-note acct-checking', ACCOUNT_COPY.checking));
  };

  const render = (): void => {
    const next = user ? 'in' : restoring() ? 'checking' : 'out';
    if (next === mode) {
      // Same view: only refresh the live bits, so typed text survives status changes.
      if (user && statusEl && emailEl) {
        statusEl.textContent = statusLine(status);
        emailEl.textContent = user.email ?? 'Signed in';
      }
      return;
    }
    mode = next;
    statusEl = emailEl = null;
    if (user) renderIn(user);
    else if (next === 'checking') renderChecking();
    else renderOut();
    view.classList.remove('swap-in');
    void view.offsetWidth;
    view.classList.add('swap-in');
  };
  const off = onAccountChange(render);
  render();
}

/** Test hook: forget all session state. */
export function __resetAccountForTests(): void {
  stopEngine();
  cloud = null;
  loading = null;
  loadFailed = false;
  user = null;
  deleting = false;
  listeners.clear();
  openOne = null;
}
