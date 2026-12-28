import React, { useState, useEffect } from 'react';
import { db, doc, onSnapshot } from './datastore';
import { dueRound } from './stockRounds';

const SNOOZE = 10 * 60000;
const TEXT = {
  rush: '5 PM check: count milk, chicken and the other running items before the evening rush',
  closing: 'Closing time: count what is left in the kitchen and start the cold brew',
};

function chime() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [660, 880].forEach((freq, n) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.frequency.value = freq; gain.gain.value = 0.25;
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(ctx.currentTime + n * 0.25); osc.stop(ctx.currentTime + n * 0.25 + 0.2);
    });
    setTimeout(() => ctx.close(), 1000);
  } catch (e) { /* no sound on this device: the banner is still shown */ }
}

// A strip under the menu bar, never a pop-up, so an order in progress is not interrupted.
export default function StockReminder({ hidden, onOpen }) {
  const [done, setDone] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [snoozedUntil, setSnoozedUntil] = useState(0);

  useEffect(() => onSnapshot(doc(db, 'appData', 'stockMessage'), s => setDone((s.exists() && s.data().done) || {}), () => setDone({})), []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 20000); return () => clearInterval(t); }, []);

  const round = done ? dueRound(done, now) : null;
  const show = !!round && !hidden && now >= snoozedUntil;
  useEffect(() => { if (show) chime(); }, [show, round]);
  if (!show) return null;

  const btn = { padding: '10px 16px', border: 'none', borderRadius: '8px', fontWeight: 800, fontSize: '14px', cursor: 'pointer' };
  return (
    <div role="status" style={{ background: '#FFD54F', color: '#3b2a00', padding: '10px 16px', display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
      {/* a span, because the POS styles force <strong> text to white */}
      <span style={{ flex: '1 1 240px', fontSize: '15px', fontWeight: 800 }}>⏰ {TEXT[round]}</span>
      <button onClick={onOpen} style={{ ...btn, background: '#1B5E20', color: '#fff' }}>Update stock</button>
      <button onClick={() => { const t = Date.now(); setNow(t); setSnoozedUntil(t + SNOOZE); }} style={{ ...btn, background: 'transparent', color: '#3b2a00', border: '1.5px solid #3b2a00' }}>In 10 minutes</button>
    </div>
  );
}
