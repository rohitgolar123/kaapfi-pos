// Text and link for the one-click WhatsApp stock message.
const filled = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0;

// Returns '' when no quantity is filled in. A need of 0 is not listed; an in-stock of 0 is (it means finished).
export function buildStockMessage(items, cafeName, now = new Date()) {
  const need = items.filter(i => filled(i.need) && Number(i.need) > 0);
  const have = items.filter(i => filled(i.have));
  if (!need.length && !have.length) return '';
  const date = now.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const lines = (list, key) => list.map(i => `• ${i.name}: *${Number(i[key])} ${i.unit}*`).join('\n');
  return [
    `*${cafeName} — Stock*\n${date}`,
    need.length ? `*NEED FOR TOMORROW*\n${lines(need, 'need')}` : '',
    have.length ? `*IN STOCK*\n${lines(have, 'have')}` : '',
  ].filter(Boolean).join('\n\n');
}

// Empty phone → WhatsApp asks which chat or group. 10 digits → India. Returns null for a number that cannot be right.
export function whatsAppLink(phone, text) {
  let digits = String(phone || '').replace(/\D/g, '').replace(/^0+/, '');
  if (String(phone || '').trim() && (digits.length < 10 || digits.length > 15)) return null;
  if (digits.length === 10) digits = '91' + digits;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
