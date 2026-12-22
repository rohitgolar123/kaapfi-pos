// Firebase connection. The POS itself never uses this for billing — it is only for the one-time
// device setup, the nightly report upload and the owner's report view. Access needs the owner's cloud sign-in.
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: "AIzaSy8tI9k7VqskCABCwGMl6OY_PCkuXj80Nxc",
  authDomain: "kaapfi-pos.firebaseapp.com",
  projectId: "kaapfi-pos",
  storageBucket: "kaapfi-pos.firebasestorage.app",
  messagingSenderId: "841260204036",
  appId: "1:841260204036:web:8a614c8b0ff3ac4d81f551",
  measurementId: "G-ZC3CPTHBYG"
};

const app = initializeApp(firebaseConfig);

// The persistent cache is kept so first-time setup can read data the previous (cloud) version saved on this device.
export const cloudDb = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

// Switched on once the project's real web API key is in firebaseConfig and the owner's cloud account exists.
// Until then the sign-in screens stay hidden (the key above is not accepted by Firebase sign-in).
export const CLOUD_SIGNIN_READY = false;

// One cloud account (created by the owner in the Firebase console). The sign-in is remembered on each device.
export const cloudAuth = getAuth(app);
export async function cloudUser() { await cloudAuth.authStateReady(); return cloudAuth.currentUser; }
export async function cloudSignIn(email, password) {
  try { return (await signInWithEmailAndPassword(cloudAuth, email.trim(), password)).user; }
  catch (e) {
    const code = e.code || '';
    if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(code)) throw new Error('Wrong email or password.');
    if (/too-many-requests/.test(code)) throw new Error('Too many tries. Wait a few minutes and try again.');
    if (/network/.test(code)) throw new Error('No internet. Connect and try again.');
    if (/operation-not-allowed|configuration-not-found/.test(code)) throw new Error('Email sign-in is not switched on in Firebase yet.');
    throw new Error(e.message || String(e));
  }
}
export async function cloudSignOut() { await signOut(cloudAuth); }
export const isPermissionError = (e) => !!e && (e.code === 'permission-denied' || /permission/i.test(e.message || ''));
