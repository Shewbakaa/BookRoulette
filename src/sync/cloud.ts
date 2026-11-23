// The only module that imports the Firebase SDK. Load it with `await import('./sync/cloud')`
// so people who never use Account never download Firebase.
import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import {
  initializeAuth, getAuth, indexedDBLocalPersistence, browserLocalPersistence,
  browserPopupRedirectResolver, onAuthStateChanged, signInWithPopup, GoogleAuthProvider,
  createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail,
  signOut as fbSignOut, deleteUser, reauthenticateWithPopup, reauthenticateWithCredential,
  EmailAuthProvider, type Auth, type User,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, doc, onSnapshot, setDoc,
  deleteDoc, type Firestore,
} from 'firebase/firestore';
import { firebaseConfig } from '../firebaseConfig';
import type { Library } from '../types';
import type { Remote } from './engine';

export interface CloudUser { uid: string; email: string | null; provider: 'google' | 'password' }

export interface Cloud {
  onUser(fn: (u: CloudUser | null) => void): () => void;
  signInGoogle(): Promise<void>;
  signInEmail(email: string, password: string): Promise<void>;
  signUpEmail(email: string, password: string): Promise<void>;
  resetPassword(email: string): Promise<void>;
  signOut(): Promise<void>;
  /**
   * Fresh Google sign-in before deleting. Opens the popup straight away (nothing is awaited
   * first), so call it as the first statement of a tap handler or Safari blocks the popup.
   */
  reauthGoogle(): Promise<void>;
  /** Fresh email/password sign-in before deleting. */
  reauthPassword(password: string): Promise<void>;
  /** Deletes users/{uid}, then the auth user. Call only right after a successful reauth. */
  deleteAccount(): Promise<void>;
  remoteFor(uid: string): Remote;
}

function codeOf(err: unknown): string {
  return err && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code : '';
}

/** Friendly copy for Firebase Auth errors (no em dashes, never echoes passwords). */
export function authErrorMessage(err: unknown): string {
  switch (codeOf(err)) {
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
      return "That email and password don't match. Check them and try again.";
    case 'auth/user-not-found':
      return "There's no account with that email yet. You can create one instead.";
    case 'auth/email-already-in-use':
      return 'That email already has an account. Try signing in instead.';
    case 'auth/weak-password':
      return 'Choose a longer password (at least 6 characters).';
    case 'auth/invalid-email':
      return "That doesn't look like an email address.";
    case 'auth/popup-blocked':
      return 'The sign-in window was blocked. Allow pop-ups for this site and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return "The sign-in window was closed before finishing. Try again when you're ready.";
    case 'auth/network-request-failed':
      return "Can't reach the server. Check your connection and try again.";
    case 'auth/requires-recent-login':
      return "Please confirm it's you again, then try once more.";
    case 'auth/user-mismatch':
      return "That's a different Google account. Use the one you signed in with.";
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a moment and try again.';
    default:
      return 'Something went wrong. Please try again.';
  }
}

function toCloudUser(u: User): CloudUser {
  const google = u.providerData.some(p => p.providerId === 'google.com');
  return { uid: u.uid, email: u.email, provider: google ? 'google' : 'password' };
}

function makeAuth(app: FirebaseApp): Auth {
  try {
    // IndexedDB first (survives home-screen PWA restarts), localStorage as a fallback.
    return initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app); // already initialised
  }
}

function makeDb(app: FirebaseApp): Firestore {
  try {
    return initializeFirestore(app, {
      ignoreUndefinedProperties: true,
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    return initializeFirestore(app, { ignoreUndefinedProperties: true, localCache: memoryLocalCache() });
  }
}

function createCloud(app: FirebaseApp): Cloud {
  const auth = makeAuth(app);
  const db = makeDb(app);
  const userDoc = (uid: string) => doc(db, 'users', uid);

  return {
    onUser(fn) {
      return onAuthStateChanged(auth, u => fn(u ? toCloudUser(u) : null));
    },
    async signInGoogle() {
      await signInWithPopup(auth, new GoogleAuthProvider());
    },
    async signInEmail(email, password) {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    },
    async signUpEmail(email, password) {
      await createUserWithEmailAndPassword(auth, email.trim(), password);
    },
    async resetPassword(email) {
      await sendPasswordResetEmail(auth, email.trim());
    },
    async signOut() {
      await fbSignOut(auth);
    },
    reauthGoogle() {
      const user = auth.currentUser;
      if (!user) return Promise.reject(Object.assign(new Error('no user'), { code: 'auth/no-current-user' }));
      // No await before this call: the popup must open inside the user's tap.
      return reauthenticateWithPopup(user, new GoogleAuthProvider()).then(() => {});
    },
    async reauthPassword(password) {
      const user = auth.currentUser;
      if (!user || !user.email) throw Object.assign(new Error('no user'), { code: 'auth/no-current-user' });
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
    },
    async deleteAccount() {
      const user = auth.currentUser;
      if (!user) return;
      await deleteDoc(userDoc(user.uid));
      await deleteUser(user);
    },
    remoteFor(uid): Remote {
      const ref = userDoc(uid);
      return {
        listen(onDoc, onError) {
          // Raw data goes to the engine, which validates it before merging.
          // Metadata changes too, so the engine sees cache -> server and pending -> acknowledged.
          return onSnapshot(ref, { includeMetadataChanges: true }, snap => onDoc(
            snap.exists() ? (snap.data() as Library) : null,
            { fromServer: !snap.metadata.fromCache, pendingWrites: snap.metadata.hasPendingWrites },
          ), onError);
        },
        async write(lib) {
          // Exactly the five fields firestore.rules allows; version and updatedAt are integers.
          await setDoc(ref, {
            app: 'bookroulette',
            version: 1,
            books: lib.books,
            tombstones: lib.tombstones,
            updatedAt: Date.now(),
          });
        },
      };
    },
  };
}

let loading: Promise<Cloud | null> | null = null;

/** Initialises Firebase once. Null when no Firebase config has been set. */
export async function loadCloud(): Promise<Cloud | null> {
  if (!firebaseConfig) return null;
  const config = firebaseConfig;
  if (!loading) {
    loading = Promise.resolve().then(() => createCloud(getApps()[0] ?? initializeApp(config)));
    loading.catch(() => { loading = null; }); // allow a retry after a failed load
  }
  return loading;
}
