import { FirebaseApp, getApp, getApps, initializeApp } from 'firebase/app';
import { Auth, connectAuthEmulator, getAuth } from 'firebase/auth';
import { Firestore, connectFirestoreEmulator, initializeFirestore, getFirestore } from 'firebase/firestore';

// Public web config — safe to ship in the browser. Access is enforced by
// Firebase Auth + firestore.rules, not by hiding these values.
export const firebaseConfig = {
  apiKey: 'AIzaSyD7Dc2081GB4s1VkIuPlaL4wuhnDcWaXm4',
  authDomain: 'eventflow-a20f5.firebaseapp.com',
  projectId: 'eventflow-a20f5',
  storageBucket: 'eventflow-a20f5.firebasestorage.app',
  messagingSenderId: '513866351454',
  appId: '1:513866351454:web:f2651c266b73ecfc0ac5cf',
  measurementId: 'G-3XF6V5JMWX',
};

let app: FirebaseApp;
let db: Firestore;
let auth: Auth;

/** Local development against the Firebase emulator: add ?emulator=1 or set VITE_USE_EMULATOR=1. */
function useEmulator(): boolean {
  // Node tests run under `firebase emulators:exec`, which sets FIRESTORE_EMULATOR_HOST.
  if (typeof process !== 'undefined' && process.env?.FIRESTORE_EMULATOR_HOST) return true;
  try {
    if (import.meta.env?.VITE_USE_EMULATOR === '1') return true;
  } catch {
    // not running under Vite
  }
  return typeof window !== 'undefined' && /[?&]emulator=1/.test(window.location.search);
}

export function getFirebase() {
  if (!app) {
    const emulator = useEmulator();
    const config = emulator
      ? { ...firebaseConfig, projectId: (typeof process !== 'undefined' && process.env?.GCLOUD_PROJECT) || 'demo-eventflow' }
      : firebaseConfig;
    app = getApps().length ? getApp() : initializeApp(config);
    db = initializeFirestore(app, { ignoreUndefinedProperties: true });
    auth = getAuth(app);
    if (emulator) {
      connectFirestoreEmulator(db, '127.0.0.1', 8080);
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    }
  }
  return { app, db, auth };
}

/** For tests: use an already-configured Firestore instance (e.g. from @firebase/rules-unit-testing). */
export function setFirestoreForTests(testDb: Firestore, testAuth?: Auth) {
  db = testDb;
  if (testAuth) auth = testAuth;
  app = app || (getApps().length ? getApp() : initializeApp(firebaseConfig));
}

export { getFirestore };
