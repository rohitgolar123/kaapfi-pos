import React, { useState, useEffect } from 'react';
import { db, doc, getDoc, setDoc } from './datastore';
import { buildStockMessage, whatsAppLink, isComputer, WHATSAPP_WEB, itemsFor, showTime, GROUPS } from './stockMessageText';
import { ROUNDS, currentRound, workDay, isCounted, countItem, changeUnit, withNeed, needNow, needTomorrow, hasNumber } from './stockRounds';

// Daily stock checks: the team counts what is left, and one tap opens WhatsApp with the message already written.
// Counts carry forward until they are counted again. Saved on this device; separate from the recipe-based inventory.
const UNITS = ['kg', 'g', 'L', 'ml', 'pcs', 'packets', 'plates', 'cans', 'bottles', 'boxes'];
const RUSH = ['Milk', 'Chicken', 'Paneer', 'Malabar Paratha'];
const DAILY_ITEMS = {
  kitchen: [['Base Gravy', 'L'], ['Chatpata Gravy', 'L'], ['Makhni Gravy', 'L'], ['Filter Coffee Powder', 'kg'], ['Rabdi', 'kg']],
  outlet: [['Cold Brew Concentrate', 'L'], ['Carolina Sauce', 'kg'], ['Burnt Garlic Paste', 'kg']],
  supplier: [['Milk', 'L'], ['Chicken', 'kg'], ['Paneer', 'kg'], ['Malabar Paratha', 'pcs'], ['Fries', 'kg'], ['Peri Peri Masala', 'packets'], ['Tonic Water', 'cans'], ['Ginger Ale', 'cans']],
  grocery: [['Coriander', 'kg'], ['Onion', 'kg'], ['Garlic', 'kg'], ['Oil', 'L'], ['Ice', 'kg'], ['Idli Batter', 'kg'], ['Cheese', 'kg'], ['Butter', 'kg'], ['Wheat Pav', 'packets'], ['Sandwich Bread', 'packets']],
};
const newItem = (id, name, unit, group, rush = false) => ({ id, name, unit, group, rush, left: '', at: 0, level: '', need: '', needDay: '', now: '', nowDay: '' });
const freshData = () => ({
  v: 2, phone: '', brew: '', done: {},
  items: Object.entries(DAILY_ITEMS).flatMap(([group, list]) => list.map(([name, unit]) => newItem(name.toLowerCase().replace(/ /g, '-'), name, unit, group, RUSH.includes(name)))),
});
const listRef = () => doc(db, 'appData', 'stockMessage');

const field = { padding: '12px 8px', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', background: '#0A1929', color: '#fff', fontSize: '16px', fontWeight: 700, boxSizing: 'border-box', width: '100%', minWidth: 0 };
const small = { fontSize: '12px', color: '#c8e0f4' };
const card = { background: '#122B45', padding: '14px', borderRadius: '12px', marginBottom: '14px' };
const cols = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 82px 82px 52px', gap: '8px', alignItems: 'center' };
const plain = { background: 'none', border: '1px solid rgba(255,255,255,0.3)', borderRadius: '6px', color: '#fff', fontSize: '12px', fontWeight: 700, cursor: 'pointer', padding: '6px 10px' };

export default function StockMessage({ cafeName }) {
  const [data, setData] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [picked, setPicked] = useState(null); // a check chosen by hand; otherwise it follows the clock
  const [setup, setSetup] = useState(false);
  const [adding, setAdding] = useState({ name: '', unit: 'kg', group: 'grocery' });

  useEffect(() => { getDoc(listRef()).then(s => setData(s.exists() && s.data().v === 2 ? s.data() : freshData())).catch(() => setData(freshData())); }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 20000); return () => clearInterval(t); }, []);
  if (!data) return null;

  const round = picked || currentRound(now);
  const day = workDay(now);
  const save = (next) => { setNow(Date.now()); setData(next); setDoc(listRef(), next).catch(() => alert('❌ Could not save the stock list on this device')); };
  const change = (id, fn) => save({ ...data, items: data.items.map(i => (i.id === id ? fn(i) : i)) });
  const items = itemsFor(data, round);
  const uncounted = items.filter(i => !isCounted(i, round, now));
  const message = buildStockMessage(data, round, cafeName, now);

  const add = () => {
    const name = adding.name.trim();
    if (!name) return;
    if (data.items.some(i => i.name.toLowerCase() === name.toLowerCase())) { alert(`${name} is already in the list`); return; }
    save({ ...data, items: [...data.items, newItem(`s${Date.now()}`, name, adding.unit, adding.group)] });
    setAdding({ ...adding, name: '' });
  };
  const send = () => {
    const link = whatsAppLink(data.phone, message);
    if (!message) { alert('Fill at least one quantity'); return; }
    if (!link) { alert('Check the WhatsApp number, or leave it empty to choose your group'); return; }
    if (uncounted.length && !window.confirm(`${uncounted.length} not counted yet:\n${uncounted.map(i => i.name).join(', ')}\n\nSend anyway?`)) return;
    window.open(link, '_blank');
    save({ ...data, done: { ...data.done, [round]: day } });
  };

  const countRow = (i) => {
    const counted = isCounted(i, round, now);
    return (
      <div key={i.id} style={{ ...cols, marginBottom: '10px' }}>
        <div>
          <div style={{ color: '#fff', fontWeight: 700, fontSize: '15px', overflowWrap: 'anywhere' }}>{i.name}</div>
          {counted ? <span style={{ ...small, color: '#69F0AE' }}>✓ Counted</span>
            : hasNumber(i.left) ? <span style={{ ...small, color: '#FFD54F' }}>Carried from {showTime(i.at)} <button aria-label={`${i.name} still the same`} onClick={() => change(i.id, x => countItem(x, x.left))} style={{ ...plain, marginLeft: '4px' }}>Same</button></span>
            : <span style={small}>Not counted</span>}
        </div>
        <input aria-label={`${i.name} left`} type="number" min="0" step="any" inputMode="decimal" value={i.left} onChange={e => change(i.id, x => countItem(x, e.target.value))} style={{ ...field, borderColor: counted ? '#69F0AE' : '#FFD54F' }} />
        {round === 'rush'
          ? <input aria-label={`${i.name} need now`} type="number" min="0" step="any" inputMode="decimal" value={needNow(i, now)} onChange={e => change(i.id, x => ({ ...x, now: e.target.value, nowDay: day }))} style={field} />
          : <input aria-label={`${i.name} need`} type="number" min="0" step="any" inputMode="decimal" value={needTomorrow(i, now)} onChange={e => change(i.id, x => ({ ...x, need: e.target.value, needDay: day }))} style={field} />}
        <span style={small}>{i.unit}</span>
      </div>
    );
  };

  const setupRow = (i) => (
    <div key={i.id} style={{ borderTop: '1px solid rgba(255,255,255,0.1)', padding: '12px 0' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
        <strong style={{ color: '#fff' }}>{i.name}</strong>
        <button aria-label={`Remove ${i.name}`} onClick={() => { if (window.confirm(`Remove ${i.name} from this list?`)) save({ ...data, items: data.items.filter(x => x.id !== i.id) }); }} style={{ ...plain, color: '#EF9A9A' }}>Remove</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
        <label style={small}>Daily level<input aria-label={`${i.name} daily level`} type="number" min="0" step="any" inputMode="decimal" value={i.level} onChange={e => change(i.id, x => withNeed({ ...x, level: e.target.value }))} style={field} /></label>
        <label style={small}>Unit<select aria-label={`${i.name} unit`} value={i.unit} onChange={e => change(i.id, x => changeUnit(x, e.target.value))} style={{ ...field, fontSize: '14px' }}>{UNITS.map(u => <option key={u}>{u}</option>)}</select></label>
        <label style={small}>Comes from<select aria-label={`${i.name} comes from`} value={i.group} onChange={e => change(i.id, x => ({ ...x, group: e.target.value }))} style={{ ...field, fontSize: '14px' }}>{Object.entries(GROUPS).map(([id, g]) => <option key={id} value={id}>{g.label}</option>)}</select></label>
      </div>
      <label style={{ ...small, display: 'inline-flex', alignItems: 'center', gap: '8px', marginTop: '10px' }}><input type="checkbox" checked={i.rush} onChange={e => change(i.id, x => ({ ...x, rush: e.target.checked }))} style={{ width: '20px', height: '20px' }} />Include in the 5 PM check</label>
    </div>
  );

  return (
    <div style={{ maxWidth: '720px', margin: '0 auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
        <h2 style={{ fontSize: '24px', margin: 0, color: '#fff' }}>📲 Stock Message</h2>
        <button onClick={() => setSetup(!setup)} style={{ ...plain, padding: '10px 14px' }}>{setup ? 'Back to counting' : 'Items & daily levels'}</button>
      </div>

      {setup ? (<>
        <div style={card}>
          <p style={{ ...small, margin: '0 0 12px' }}>Daily level is how much you want ready each day. The need for tomorrow is then filled in: daily level minus what is left.</p>
          {data.items.map(setupRow)}
        </div>
        <div style={card}>
          <strong style={{ color: '#fff' }}>Add an item</strong>
          <input aria-label="New item name" placeholder="Item name" value={adding.name} onChange={e => setAdding({ ...adding, name: e.target.value })} style={{ ...field, margin: '10px 0 8px' }} />
          <div style={{ display: 'flex', gap: '8px' }}>
            <select aria-label="New item unit" value={adding.unit} onChange={e => setAdding({ ...adding, unit: e.target.value })} style={field}>{UNITS.map(u => <option key={u}>{u}</option>)}</select>
            <select aria-label="New item comes from" value={adding.group} onChange={e => setAdding({ ...adding, group: e.target.value })} style={field}>{Object.entries(GROUPS).map(([id, g]) => <option key={id} value={id}>{g.label}</option>)}</select>
            <button onClick={add} style={{ padding: '0 20px', background: '#4CAF50', color: '#06331a', border: 'none', borderRadius: '8px', fontWeight: 800, cursor: 'pointer' }}>Add</button>
          </div>
        </div>
        <label style={{ ...small, display: 'block' }}>Send to WhatsApp number (leave empty to choose your group)
          <input type="tel" placeholder="Empty = choose group" value={data.phone} onChange={e => save({ ...data, phone: e.target.value })} style={{ ...field, marginTop: '6px' }} />
        </label>
      </>) : (<>
        <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
          {Object.entries(ROUNDS).map(([id, r]) => (
            <button key={id} aria-pressed={round === id} onClick={() => setPicked(id)} style={{ flex: 1, padding: '14px 8px', borderRadius: '10px', border: '1.5px solid #FC8019', background: round === id ? '#FC8019' : 'transparent', color: round === id ? '#1a0d00' : '#fff', fontWeight: 800, fontSize: '15px', cursor: 'pointer' }}>{r.label}{data.done[id] === day ? ' ✓' : ''}</button>
          ))}
        </div>

        {Object.entries(GROUPS).map(([id, g]) => {
          const list = items.filter(i => i.group === id);
          return list.length > 0 && (
            <div key={id} style={card}>
              <div style={{ ...cols, ...small, fontWeight: 700, marginBottom: '10px' }}><span style={{ color: '#FC8019', fontSize: '15px' }}>{g.label}</span><span>Left</span><span>{round === 'rush' ? 'Need now' : 'Tomorrow'}</span><span /></div>
              {list.map(countRow)}
            </div>
          );
        })}

        {round === 'closing' && (
          <label style={{ ...card, display: 'flex', alignItems: 'center', gap: '12px', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
            <input type="checkbox" checked={data.brew === day} onChange={e => save({ ...data, brew: e.target.checked ? day : '' })} style={{ width: '24px', height: '24px' }} />Cold brew started for tonight
          </label>
        )}

        <button onClick={send} style={{ width: '100%', padding: '18px', background: '#25D366', color: '#06331a', border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '17px', cursor: 'pointer' }}>📲 Send {round === 'rush' ? '5 PM check' : 'grocery summary'} on WhatsApp</button>
        {isComputer() && (
          <div style={{ ...small, display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', marginTop: '12px' }}>
            <button onClick={() => window.open(WHATSAPP_WEB, '_blank')} style={{ ...plain, padding: '10px 14px' }}>Log in to WhatsApp (QR code)</button>
            <span style={{ flex: '1 1 240px' }}>Only the first time: on your phone open WhatsApp → Linked devices → Link a device, then scan the code.</span>
          </div>
        )}
        <p style={{ ...small, textAlign: 'center' }}>{items.length - uncounted.length} of {items.length} counted</p>
        {message && <pre style={{ background: '#0A1929', borderRadius: '10px', padding: '16px', fontSize: '13px', color: '#c8e0f4', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{message}</pre>}
      </>)}
    </div>
  );
}
