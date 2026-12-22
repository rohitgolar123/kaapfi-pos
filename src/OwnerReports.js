import React, { useState, useEffect } from 'react';
import { fetchOwnerReports, istDate, UPLOAD_SLOTS, slotLabel } from './sync';
import { cloudUser, cloudSignOut, isPermissionError, CLOUD_SIGNIN_READY } from './cloud';
import { isManagerPassword } from './managerAuth';
import CloudLogin from './CloudLogin';

const rupee = (n) => '₹' + Math.round(n || 0).toLocaleString('en-IN');
const dayLabel = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });
const box = { background: '#122B45', borderRadius: '12px', padding: '16px', marginBottom: '12px' };
const row = { display: 'flex', justifyContent: 'space-between', padding: '5px 0', fontSize: '14px' };
const linkBtn = { background: 'none', border: 'none', color: '#8fb8dc', fontSize: '13px', cursor: 'pointer', textDecoration: 'underline', padding: '8px' };

function Stat({ label, value, color = '#fff' }) {
  return (
    <div style={{ background: '#0F2236', borderRadius: '10px', padding: '12px', flex: '1 1 130px' }}>
      <div style={{ fontSize: '11px', color: '#8fb8dc', fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: '22px', fontWeight: 800, color }}>{value}</div>
    </div>
  );
}

// Owner's view of the night reports the café device uploaded. Needs the owner's cloud sign-in; stores nothing else.
export default function OwnerReports({ onExit, exitLabel }) {
  const [user, setUser] = useState(undefined); // undefined while checking, null when signed out
  const [state, setState] = useState('loading'); // loading | ready | error | denied
  const [reports, setReports] = useState([]);
  const [open, setOpen] = useState(null);
  const unlocked = !!user;

  const load = async () => {
    setState('loading');
    try { const list = await fetchOwnerReports(); setReports(list); setOpen(prev => (prev && list.some(x => x.date === prev) ? prev : (list[0] ? list[0].date : null))); setState('ready'); }
    catch (e) { setState(isPermissionError(e) ? 'denied' : 'error'); }
  };
  useEffect(() => {
    if (!CLOUD_SIGNIN_READY) { setUser(sessionStorage.getItem('kaapfi_ownerUnlocked') === '1' ? { interim: true } : null); return; }
    cloudUser().then(u => setUser(u || null)).catch(() => setUser(null));
  }, []);
  const [pw, setPw] = useState('');
  const [wrong, setWrong] = useState(false);
  const interimUnlock = async () => {
    if (await isManagerPassword(pw)) { sessionStorage.setItem('kaapfi_ownerUnlocked', '1'); setUser({ interim: true }); } else setWrong(true);
  };
  useEffect(() => { if (unlocked) load(); }, [unlocked]); // eslint-disable-line
  // Fresh numbers whenever the app is brought back to the screen (no polling in the background)
  useEffect(() => {
    if (!unlocked) return;
    const onShow = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [unlocked]); // eslint-disable-line

  const shell = (children) => (
    <div style={{ minHeight: '100vh', background: '#0D1B2E', color: '#fff', fontFamily: 'system-ui, sans-serif', padding: '16px' }}>
      <div style={{ maxWidth: '640px', margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
          <div style={{ fontSize: '20px', fontWeight: 800 }}>📊 Kaapfi 90's — Reports</div>
          {unlocked && <button onClick={load} style={{ background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 14px', fontWeight: 700, cursor: 'pointer' }}>Refresh</button>}
        </div>
        {children}
        {onExit && <div style={{ textAlign: 'center' }}><button style={linkBtn} onClick={onExit}>{exitLabel}</button></div>}
      </div>
    </div>
  );

  if (user === undefined) return shell(<div style={box}>Loading…</div>);
  if (!unlocked && !CLOUD_SIGNIN_READY) return shell(
    <div style={box}>
      <div style={{ fontSize: '14px', marginBottom: '10px' }}>Enter the manager password to see reports.</div>
      <input type="password" value={pw} onChange={(e) => { setPw(e.target.value); setWrong(false); }} onKeyDown={(e) => e.key === 'Enter' && interimUnlock()}
        placeholder="Manager password" style={{ width: '100%', padding: '12px', fontSize: '16px', borderRadius: '8px', border: '1px solid #345', boxSizing: 'border-box', marginBottom: '10px' }} />
      {wrong && <div style={{ color: '#EF5350', fontSize: '13px', marginBottom: '8px' }}>Wrong password</div>}
      <button onClick={interimUnlock} style={{ width: '100%', padding: '12px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 700, fontSize: '15px', cursor: 'pointer' }}>Show reports</button>
    </div>
  );
  if (!unlocked) return shell(
    <div style={box}>
      <div style={{ fontSize: '14px', marginBottom: '10px' }}>Sign in with the café's cloud account to see the reports.</div>
      <CloudLogin dark onSignedIn={setUser} buttonLabel="Show reports" />
    </div>
  );
  const signOutLink = !CLOUD_SIGNIN_READY ? null : <div style={{ textAlign: 'center' }}><button style={linkBtn} onClick={async () => { await cloudSignOut(); setUser(null); }}>Sign out of reports</button></div>;
  if (state === 'denied') return shell(<>{<div style={box}>This account is not allowed to see the reports.</div>}{signOutLink}</>);
  if (state === 'loading') return shell(<div style={box}>Loading reports…</div>);
  if (state === 'error') return shell(<div style={box}>Could not load reports. Check this phone's internet and tap Refresh.</div>);
  if (reports.length === 0) return shell(<div style={box}>No reports uploaded yet. The café device uploads today's figures at 2 PM, 5 PM, 8 PM and 10:30 PM when it has internet.</div>);

  const today = istDate();
  const r = reports.find(x => x.date === open) || reports[0];
  return shell(<>
    {(() => {
      const t = reports.find(x => x.date === today);
      const nowMin = (() => { const d = new Date(Date.now() + 330 * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); })();
      const next = UPLOAD_SLOTS.find(m => m > nowMin);
      const at = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
      const text = !t
        ? `Today's first update comes at ${slotLabel(UPLOAD_SLOTS[0])}${nowMin >= UPLOAD_SLOTS[0] ? ' — not received yet; the café device may be offline' : ''}.`
        : t.final ? `Today is complete · final figures at ${at(t.uploadedAt)}.`
        : `Today so far · updated ${at(t.uploadedAt)}${next !== undefined ? ` · next update ${slotLabel(next)}` : ''}.`;
      return <div style={{ ...box, background: t ? '#10301a' : '#3a2a10', fontSize: '13px' }}>{text}</div>;
    })()}
    <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '10px' }}>
      {reports.map(x => (
        <button key={x.date} onClick={() => setOpen(x.date)} style={{ flex: '0 0 auto', padding: '8px 12px', borderRadius: '10px', border: 'none', cursor: 'pointer', background: x.date === r.date ? '#FC8019' : '#122B45', color: '#fff', textAlign: 'left' }}>
          <div style={{ fontSize: '12px', fontWeight: 700 }}>{dayLabel(x.date)}</div>
          <div style={{ fontSize: '13px' }}>{rupee(x.revenue.total)}</div>
        </button>
      ))}
    </div>

    <div style={box}>
      <div style={{ fontSize: '13px', color: '#8fb8dc', marginBottom: '10px' }}>
        {new Date(r.date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        {r.uploadedAt ? ` · uploaded ${new Date(r.uploadedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}
      </div>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <Stat label="TOTAL SALES" value={rupee(r.revenue.total)} color="#69F0AE" />
        <Stat label="ORDERS" value={r.orders} />
        <Stat label="NET CASH IN HAND" value={rupee(r.netCash)} />
        <Stat label="NET PROFIT" value={rupee(r.netProfit)} color={r.netProfit >= 0 ? '#69F0AE' : '#EF5350'} />
      </div>
    </div>

    <div style={box}>
      <div style={{ fontWeight: 800, marginBottom: '6px' }}>Payments</div>
      <div style={row}><span>Cash ({r.paymentCounts.cash})</span><b>{rupee(r.revenue.cash)}</b></div>
      <div style={row}><span>UPI ({r.paymentCounts.upi})</span><b>{rupee(r.revenue.upi)}</b></div>
      <div style={row}><span>Card ({r.paymentCounts.card})</span><b>{rupee(r.revenue.card)}</b></div>
      {r.pending.count > 0 && <div style={{ ...row, color: '#FFD54F' }}><span>Unpaid ({r.pending.count}), not counted in sales</span><b>{rupee(r.pending.amount)}</b></div>}
    </div>

    <div style={box}>
      <div style={{ fontWeight: 800, marginBottom: '6px' }}>Order type</div>
      <div style={row}><span>Dine-in</span><b>{r.orderTypes.dineIn}</b></div>
      <div style={row}><span>Takeaway</span><b>{r.orderTypes.takeaway}</b></div>
      <div style={row}><span>Waiting</span><b>{r.orderTypes.waiting}</b></div>
    </div>

    <div style={box}>
      <div style={{ fontWeight: 800, marginBottom: '6px' }}>Expenses — {rupee(r.expenses.total)}</div>
      <div style={row}><span>Cash</span><b>{rupee(r.expenses.cash)}</b></div>
      <div style={row}><span>UPI</span><b>{rupee(r.expenses.upi)}</b></div>
      {(r.expenses.list || []).map((e, i) => (
        <div key={i} style={{ ...row, color: '#c8e0f4', fontSize: '13px' }}><span>{e.description || e.category} · {e.paidBy}</span><span>{rupee(e.amount)}</span></div>
      ))}
    </div>

    {(r.topItems || []).length > 0 && (
      <div style={box}>
        <div style={{ fontWeight: 800, marginBottom: '6px' }}>Top items</div>
        {r.topItems.map(i => <div key={i.name} style={row}><span>{i.name} × {i.qty}</span><b>{rupee(i.amount)}</b></div>)}
      </div>
    )}
    {(r.topCategories || []).length > 0 && (
      <div style={box}>
        <div style={{ fontWeight: 800, marginBottom: '6px' }}>Categories</div>
        {r.topCategories.map(c => <div key={c.name} style={row}><span>{c.name}</span><b>{rupee(c.amount)}</b></div>)}
      </div>
    )}
    {signOutLink}
  </>);
}
