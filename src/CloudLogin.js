import React, { useState } from 'react';
import { cloudSignIn } from './cloud';

// Sign-in form for the owner's cloud account. `dark` matches the POS screens; otherwise a white card is assumed.
export default function CloudLogin({ onSignedIn, dark = false, buttonLabel = 'Sign in' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = { width: '100%', padding: '12px', fontSize: '16px', borderRadius: '8px', border: `1px solid ${dark ? '#345' : '#ccc'}`, boxSizing: 'border-box', marginBottom: '10px', background: dark ? '#0F2236' : '#fff', color: dark ? '#fff' : '#000' };
  const submit = async () => {
    if (!email || !password) { setError('Enter the email and password.'); return; }
    setBusy(true); setError('');
    try { onSignedIn(await cloudSignIn(email, password)); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return (
    <div>
      <input type="email" autoComplete="username" placeholder="Cloud account email" value={email} onChange={(e) => setEmail(e.target.value)} style={field} />
      <input type="password" autoComplete="current-password" placeholder="Cloud account password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} style={field} />
      {error && <div style={{ color: '#EF5350', fontSize: '13px', marginBottom: '8px' }}>{error}</div>}
      <button disabled={busy} onClick={submit} style={{ width: '100%', padding: '12px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 700, fontSize: '15px', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>{busy ? 'Signing in…' : buttonLabel}</button>
    </div>
  );
}
