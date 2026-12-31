// Today's Special: a short list of dishes shown at the top of New Order. It is kept apart from the main menu.
// The list is on for one day only. Next day it is off until a manager taps "Use again today" or edits it.
import React, { useState, useEffect } from 'react';
import { db, doc, getDoc, setDoc, onSnapshot } from './datastore';
import { istDate } from './sync';

const FOOD = "Today's Special";
const DRINK = "Today's Special (Beverage)"; // "beverage" keeps the veg / non-veg mark off drinks
const ref = () => doc(db, 'appData', 'todaySpecial');

const STARTING_LIST = [
  { name: 'Malai Chicken Tikka', price: 220, type: 'nonveg' },
  { name: 'Kashmiri Chicken Tikka', price: 220, type: 'nonveg' },
  { name: 'Garlic Chicken Tikka', price: 220, type: 'nonveg' },
  { name: 'Palak Paneer with Malabar Paratha', price: 189, type: 'veg' },
  { name: 'Palak Chicken with Malabar Paratha', price: 189, type: 'nonveg' },
  { name: 'Lasooni Palak Paneer', price: 189, type: 'veg' },
  { name: 'Lasooni Palak Chicken', price: 189, type: 'nonveg' },
];

// Price is part of the id, so a dish re-priced during the day never joins a line sold at the old price.
export const toOrderItem = (s) => ({
  id: `special-${s.name.toLowerCase()}-${s.price}`, name: s.name, price: s.price, special: true,
  category: s.type === 'drink' ? DRINK : FOOD, emoji: s.type === 'drink' ? '🥤' : '🍛',
  ...(s.type === 'drink' ? {} : { veg: s.type === 'veg' }),
});

export function useTodaySpecial(ready) {
  const [saved, setSaved] = useState(null);
  useEffect(() => {
    if (!ready) return undefined;
    let off = () => {};
    let stopped = false;
    (async () => {
      try {
        if (!(await getDoc(ref())).exists()) await setDoc(ref(), { date: istDate(), items: STARTING_LIST });
      } catch (e) { console.error('Today\'s Special could not be prepared:', e); }
      if (!stopped) off = onSnapshot(ref(), (snap) => setSaved(snap.exists() ? snap.data() : null), () => {});
    })();
    return () => { stopped = true; off(); };
  }, [ready]);

  const list = (saved && saved.items) || [];
  const isOn = !!saved && saved.date === istDate() && list.length > 0;
  const save = (items) => setDoc(ref(), { date: istDate(), items, updatedAt: new Date().toISOString() });
  return { list, isOn, items: isOn ? list.map(toOrderItem) : [], save };
}

const btn = { border: 'none', borderRadius: '8px', padding: '10px 14px', fontWeight: 800, fontSize: '13px', cursor: 'pointer' };
const field = { padding: '10px', border: '1.5px solid #bbb', borderRadius: '8px', fontSize: '14px', fontWeight: 700, color: '#000', background: '#fff', boxSizing: 'border-box', minWidth: 0 };

export function TodaySpecialBand({ special, search, group, order, onAdd, askManager, isMobile }) {
  const [editing, setEditing] = useState(false);
  const q = search.trim().toLowerCase();
  const cards = group(special.items.filter(i => !q || i.name.toLowerCase().includes(q) || FOOD.toLowerCase().includes(q)));
  const inCart = (card) => {
    const ids = card.groupOptions ? card.groupOptions.map(o => o.item.id) : [card.id];
    return order.filter(o => ids.includes(o.id)).reduce((s, o) => s + o.quantity, 0);
  };
  const edit = async () => { if (await askManager("change Today's Special")) setEditing(true); };
  const useAgain = async () => {
    if (!(await askManager("turn on Today's Special"))) return;
    try { await special.save(special.list); } catch (e) { alert('❌ Could not save. Please try again.'); }
  };
  if (q && cards.length === 0) return null;

  return (
    <div style={{ border: '2px solid #FFD54F', borderRadius: '14px', padding: '12px', marginBottom: '16px', background: 'rgba(255,213,79,0.06)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: cards.length ? '10px' : 0 }}>
        <span style={{ flex: 1, fontSize: '16px', fontWeight: 900, color: '#FFD54F', whiteSpace: 'nowrap' }}>⭐ Today's Special</span>
        {!special.isOn && special.list.length > 0 && <button onClick={useAgain} style={{ ...btn, background: '#FFD54F', color: '#000' }}>Use again today</button>}
        <button onClick={edit} style={{ ...btn, background: 'rgba(255,255,255,0.12)', color: '#fff' }}>{special.isOn ? 'Edit' : 'Set specials'}</button>
      </div>
      {!special.isOn && special.list.length > 0 && <div style={{ fontSize: '12px', color: '#c8e0f4', marginTop: '6px' }}>Off today. Last list: {special.list.map(s => s.name).join(', ')}</div>}
      {cards.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(150px, 1fr))', gap: '10px' }}>
          {cards.map(card => (
            <button key={card.id} onClick={() => onAdd(card)} style={{ position: 'relative', background: '#122B45', border: '1px solid rgba(255,213,79,0.45)', borderRadius: '12px', padding: '12px 10px', cursor: 'pointer', textAlign: 'center', fontFamily: 'inherit' }}>
              {inCart(card) > 0 && <span style={{ position: 'absolute', top: '6px', right: '6px', background: '#FC8019', color: '#fff', borderRadius: '10px', minWidth: '20px', lineHeight: '20px', fontSize: '11px', fontWeight: 800 }}>{inCart(card)}</span>}
              <div style={{ fontSize: '26px' }}>{card.emoji}</div>
              <div style={{ fontSize: '13px', fontWeight: 700, color: '#fff', margin: '4px 0' }}>{card.name}</div>
              {card.groupOptions && <div style={{ fontSize: '11px', fontWeight: 700, color: '#8fb8dc' }}>{card.groupOptions.map(o => o.label).join(' / ')}</div>}
              <div style={{ fontSize: '15px', fontWeight: 800, color: '#FFD54F' }}>{card.priceLabel || `₹${card.price}`}</div>
            </button>
          ))}
        </div>
      )}
      {editing && <SpecialEditor special={special} onClose={() => setEditing(false)} />}
    </div>
  );
}

function SpecialEditor({ special, onClose }) {
  const blank = { name: '', price: '', type: 'nonveg' };
  const [rows, setRows] = useState(() => (special.list.length ? special.list.map(s => ({ ...s })) : [blank]));
  const [error, setError] = useState('');
  const set = (k, patch) => { setError(''); setRows(rows.map((r, i) => (i === k ? { ...r, ...patch } : r))); };
  const save = async () => {
    const items = rows.map(r => ({ name: r.name.trim().replace(/\s+/g, ' '), price: Number(r.price), type: r.type })).filter(r => r.name || r.price);
    const bad = items.find(r => !r.name || !(r.price > 0));
    if (bad) { setError(bad.name ? `Enter a price for ${bad.name}.` : 'Enter a name for every dish.'); return; }
    const names = items.map(r => r.name.toLowerCase());
    if (new Set(names).size !== names.length) { setError('The same dish is in the list twice.'); return; }
    try { await special.save(items); onClose(); } catch (e) { setError('Could not save. Please try again.'); }
  };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '12px' }}>
      <div role="dialog" aria-label="Edit Today's Special" style={{ background: '#fff', color: '#000', borderRadius: '14px', padding: '20px', width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto', boxSizing: 'border-box' }}>
        <div style={{ fontSize: '19px', fontWeight: 900, color: '#000' }}>⭐ Today's Special</div>
        <div style={{ fontSize: '13px', color: '#555', margin: '4px 0 14px' }}>Shown for today only. Tomorrow you can use the same list again with one tap.</div>
        {rows.map((r, k) => (
          <div key={k} style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
            <input aria-label="Dish name" placeholder="Dish name" value={r.name} onChange={e => set(k, { name: e.target.value })} style={{ ...field, flex: '1 1 200px' }} />
            <input aria-label="Price" placeholder="₹" type="number" min="1" value={r.price} onChange={e => set(k, { price: e.target.value })} style={{ ...field, width: '80px' }} />
            <select aria-label="Type" value={r.type} onChange={e => set(k, { type: e.target.value })} style={field}>
              <option value="veg">Veg</option><option value="nonveg">Non-Veg</option><option value="drink">Drink</option>
            </select>
            <button aria-label={`Remove ${r.name || 'dish'}`} onClick={() => { setError(''); setRows(rows.filter((_, i) => i !== k)); }} style={{ ...btn, background: '#ffebee', color: '#c62828' }}>✕</button>
          </div>
        ))}
        <button onClick={() => setRows([...rows, blank])} style={{ ...btn, background: '#eee', color: '#000' }}>+ Add dish</button>
        {error && <div role="alert" style={{ color: '#c62828', fontWeight: 700, fontSize: '13px', marginTop: '12px' }}>{error}</div>}
        <div style={{ display: 'flex', gap: '8px', marginTop: '16px' }}>
          <button onClick={onClose} style={{ ...btn, flex: 1, background: '#eee', color: '#000' }}>Cancel</button>
          <button onClick={save} style={{ ...btn, flex: 1, background: '#2E7D32', color: '#fff' }}>Save</button>
        </div>
      </div>
    </div>
  );
}
