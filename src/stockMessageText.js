// Text and link for the two WhatsApp stock messages.
import { workDay, isCounted, hasNumber, needNow, needTomorrow } from './stockRounds';

export const GROUPS = {
  kitchen: { label: 'Base kitchen', heading: 'BASE KITCHEN TO SEND' },
  outlet: { label: 'Made at outlet', heading: 'MAKE AT OUTLET' },
  supplier: { label: 'Supplier', heading: 'ORDER FROM SUPPLIER' },
  grocery: { label: 'Grocery', heading: 'GROCERY TO BUY' },
};

const DAY = 86400000;
const showDay = (day, plus = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + plus * DAY).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
export const showTime = (ts) => new Date(ts).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const line = (i, value) => `• ${i.name}: *${Number(value)} ${i.unit}*`;
const section = (heading, lines) => (lines.length ? `*${heading}*\n${lines.join('\n')}` : '');

// Items for a check: 5 PM covers only the running items.
export const itemsFor = (data, round) => (round === 'rush' ? data.items.filter(i => i.rush) : data.items);

// Returns '' when there is nothing to say yet. An old count is always marked, so nobody reads it as today's.
export function buildStockMessage(data, round, cafeName, now = Date.now()) {
  const items = itemsFor(data, round);
  const day = workDay(now);
  const need = (i) => (round === 'rush' ? needNow(i, now) : needTomorrow(i, now));
  const needed = items.filter(i => hasNumber(need(i)) && Number(need(i)) > 0);
  const known = items.filter(i => hasNumber(i.left));
  if (!needed.length && !known.length) return '';
  const left = known.map(i => line(i, i.left) + (isCounted(i, round, now) ? '' : ` _(old count, ${showTime(i.at)})_`));
  const missing = items.filter(i => !hasNumber(i.left)).map(i => i.name);
  const notCounted = missing.length ? `Not counted: ${missing.join(', ')}` : '';

  if (round === 'rush') {
    const allCounted = items.every(i => isCounted(i, round, now));
    return [
      `*${cafeName} — 5 PM Check*\n${showDay(day)}`,
      section('NEED BEFORE EVENING RUSH', needed.map(i => line(i, need(i)))) || (allCounted ? '✅ No shortage' : ''),
      section('LEFT NOW', left), notCounted,
    ].filter(Boolean).join('\n\n');
  }
  return [
    `*${cafeName} — Grocery Summary*\nFor ${showDay(day, 1)}`,
    ...Object.entries(GROUPS).map(([id, g]) => section(g.heading, needed.filter(i => i.group === id).map(i => line(i, need(i))))),
    section('LEFT IN KITCHEN', left), notCounted,
    data.brew === day ? '✅ Cold brew started' : '⚠️ Cold brew not started yet',
  ].filter(Boolean).join('\n\n');
}

// On a computer the message opens in WhatsApp Web, which logs in by scanning a QR code once. Phones and tablets use their WhatsApp app.
export const WHATSAPP_WEB = 'https://web.whatsapp.com/';
export const isComputer = (nav = navigator) => /Windows|Macintosh|CrOS|X11/.test(nav.userAgent) && !/Android|Mobile/.test(nav.userAgent)
  && !(/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1); // an iPad calls itself a Mac

// Empty phone → WhatsApp asks which chat or group. 10 digits → India. Returns null for a number that cannot be right.
export function whatsAppLink(phone, text, computer = isComputer()) {
  let digits = String(phone || '').replace(/\D/g, '').replace(/^0+/, '');
  if (String(phone || '').trim() && (digits.length < 10 || digits.length > 15)) return null;
  if (digits.length === 10) digits = '91' + digits;
  if (computer) return `${WHATSAPP_WEB}send?${digits ? `phone=${digits}&` : ''}text=${encodeURIComponent(text)}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
