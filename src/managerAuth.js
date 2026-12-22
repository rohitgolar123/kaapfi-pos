// Manager password, checked on the device with no internet needed. Only a salted PBKDF2 hash is stored,
// on this device (meta/managerAuth), never in the app's code.
import * as local from './localdb';

const ITERATIONS = 150000;
// Hash of the old password, which was published in earlier versions of the app. It is accepted only until
// a new password is set on this device, and logging in with it forces that change.
const LEGACY = { salt: 'kaapfi-legacy-v1', hash: '7bf980ba06321d3412a3cf4c03678fd5b73dadd0215168a9c3946b90a688be9e' };

const ref = () => local.doc(null, 'meta', 'managerAuth');
const hex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: ITERATIONS }, key, 256);
  return hex(bits);
}

async function stored() {
  const snap = await local.getDoc(ref());
  return snap.exists() ? snap.data() : null;
}

// 'ok' | 'ok-must-change' (old published password; a new one must be set now) | 'wrong'
export async function checkManagerPassword(password) {
  if (!password) return 'wrong';
  const s = await stored();
  if (s) return (await derive(password, s.salt)) === s.hash ? 'ok' : 'wrong';
  return (await derive(password, LEGACY.salt)) === LEGACY.hash ? 'ok-must-change' : 'wrong';
}

export async function isManagerPassword(password) {
  return (await checkManagerPassword(password)) !== 'wrong';
}

export function passwordProblem(password) {
  if (!password || password.length < 6) return 'Use at least 6 characters.';
  if (/^(\d)\1+$/.test(password) || password === '123456') return 'That password is too easy to guess.';
  return null;
}

export async function setManagerPassword(password) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  if ((await derive(password, LEGACY.salt)) === LEGACY.hash) throw new Error('Choose a password different from the old one.');
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  await local.setDoc(ref(), { salt, hash: await derive(password, salt), setAt: new Date().toISOString() });
}
