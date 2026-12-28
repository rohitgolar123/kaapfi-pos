import React, { useState, useEffect } from 'react';
import { db, doc, getDoc, setDoc } from './datastore';
import { buildStockMessage, whatsAppLink } from './stockMessageText';

// One click: opens WhatsApp with the stock message already written. The quantities are remembered on this device,
// so each day only the numbers that changed need editing. This list is separate from the recipe-based inventory.
const UNITS = ['kg', 'g', 'L', 'ml', 'pcs', 'packets', 'boxes'];
const field = { padding: '12px 8px', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', background: '#0A1929', color: '#fff', fontSize: '16px', fontWeight: 700, boxSizing: 'border-box', width: '100%', minWidth: 0 };
const small = { fontSize: '12px', color: '#c8e0f4' };
const cols = { display: 'grid', gridTemplateColumns: 'minmax(90px, 2fr) minmax(56px, 1fr) minmax(56px, 1fr) minmax(68px, 1fr) 36px', gap: '6px', alignItems: 'center' };

const listRef = () => doc(db, 'appData', 'stockMessage');
// The café's everyday items, in the order the owner gave them. Used until the list is first edited on a device.
const DAILY_ITEMS = [
  ['Coriander', 'g'], ['Onion', 'kg'], ['Oil', 'L'], ['Malabar Paratha', 'pcs'], ['Cold Brew Concentrate', 'L'], ['Ice', 'kg'],
  ['Idli Batter', 'kg'], ['Chicken', 'kg'], ['Cheese', 'kg'], ['Butter', 'kg'], ['Wheat Pav', 'pcs'], ['Sandwich Bread', 'packets'],
  ['Filter Coffee Powder', 'kg'], ['Paneer', 'kg'], ['Garlic', 'g'], ['Rabdi', 'kg'], ['Base Gravy', 'kg'], ['Chatpata Gravy', 'kg'], ['Makhni Gravy', 'kg'],
];

export default function StockMessage({ cafeName }) {
  const [data, setData] = useState(null); // { items: [{ id, name, have, need, unit }], phone }
  const [newName, setNewName] = useState('');

  useEffect(() => {
    // Quantities start empty rather than guessed.
    const fresh = () => ({ phone: '', items: DAILY_ITEMS.map(([name, unit], n) => ({ id: `d${n + 1}`, name, have: '', need: '', unit })) });
    getDoc(listRef()).then(s => setData(s.exists() ? s.data() : fresh())).catch(() => setData(fresh()));
  }, []);

  if (!data) return null;

  const save = (next) => { setData(next); setDoc(listRef(), next).catch(() => alert('❌ Could not save the stock list on this device')); };
  const change = (id, patch) => save({ ...data, items: data.items.map(i => (i.id === id ? { ...i, ...patch } : i)) });
  const add = () => {
    const name = newName.trim();
    if (!name) return;
    if (data.items.some(i => i.name.toLowerCase() === name.toLowerCase())) { alert(`${name} is already in the list`); return; }
    save({ ...data, items: [...data.items, { id: `s${Date.now()}`, name, have: '', need: '', unit: 'kg' }] });
    setNewName('');
  };

  const message = buildStockMessage(data.items, cafeName);
  const link = whatsAppLink(data.phone, message);
  const send = () => {
    if (!message) { alert('Fill at least one quantity'); return; }
    if (!link) { alert('Check the WhatsApp number, or leave it empty to choose your group'); return; }
    window.open(link, '_blank');
  };

  return (
    <div style={{ maxWidth: '720px', margin: '0 auto' }}>
      <h2 style={{ fontSize: '24px', margin: '0 0 4px', color: '#fff' }}>📲 Stock Message</h2>
      <p style={{ ...small, margin: '0 0 16px' }}>Change the numbers and tap Send. Empty items are left out. Your numbers stay here for next time.</p>

      <div style={{ background: '#122B45', padding: '14px', borderRadius: '12px', marginBottom: '14px' }}>
        <div style={{ ...cols, ...small, marginBottom: '8px', fontWeight: 700 }}><span>Item</span><span>In stock</span><span>Need</span><span>Unit</span><span /></div>
        {data.items.map(i => (
          <div key={i.id} style={{ ...cols, marginBottom: '8px' }}>
            <span style={{ color: '#fff', fontWeight: 700, fontSize: '14px', overflowWrap: 'anywhere' }}>{i.name}</span>
            <input aria-label={`${i.name} in stock`} type="number" min="0" step="any" inputMode="decimal" value={i.have} onChange={e => change(i.id, { have: e.target.value })} style={field} />
            <input aria-label={`${i.name} need`} type="number" min="0" step="any" inputMode="decimal" value={i.need} onChange={e => change(i.id, { need: e.target.value })} style={{ ...field, borderColor: '#FC8019' }} />
            <select aria-label={`${i.name} unit`} value={i.unit} onChange={e => change(i.id, { unit: e.target.value })} style={{ ...field, fontSize: '13px', padding: '13px 4px' }}>{UNITS.map(u => <option key={u}>{u}</option>)}</select>
            <button aria-label={`Remove ${i.name}`} onClick={() => { if (window.confirm(`Remove ${i.name} from this list?`)) save({ ...data, items: data.items.filter(x => x.id !== i.id) }); }} style={{ background: 'none', border: 'none', color: '#EF9A9A', fontSize: '18px', cursor: 'pointer', padding: '8px 0' }}>✕</button>
          </div>
        ))}
        <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
          <input aria-label="New item name" placeholder="Add an item, e.g. Cheese" value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') add(); }} style={{ ...field, flex: 1 }} />
          <button onClick={add} style={{ padding: '0 20px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 700, cursor: 'pointer' }}>Add</button>
        </div>
      </div>

      <label style={{ ...small, display: 'block', marginBottom: '14px' }}>Send to WhatsApp number (leave empty to choose your group)
        <input type="tel" placeholder="Empty = choose group" value={data.phone} onChange={e => save({ ...data, phone: e.target.value })} style={{ ...field, marginTop: '6px' }} />
      </label>

      <button onClick={send} style={{ width: '100%', padding: '18px', background: '#25D366', color: '#06331a', border: 'none', borderRadius: '10px', fontWeight: 800, fontSize: '17px', cursor: 'pointer' }}>📲 Send on WhatsApp</button>
      {message && <pre style={{ background: '#0A1929', borderRadius: '10px', padding: '16px', marginTop: '14px', fontSize: '13px', color: '#c8e0f4', whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>{message}</pre>}
    </div>
  );
}
