// Menu changes the owner asked for on 2 Jan 2027: every Malabar Paratha at ₹189, slow sellers removed, one Extra Paratha.
// Used for the built-in menu, and applied once to the menu saved on the device.
const key = (n) => String(n || '').trim().replace(/\s+/g, ' ').toLowerCase();

const REMOVED = new Set([
  'Kolhapuri Spicy Fries', '1990s Achari Fries', 'Smoky Barbecue Fries',
  'Chatpata Scrambeld Eggs (With Paratha)', 'Mahanwala Scrambeld Eggs (With Paratha)', 'Saoji Scrambeld Eggs (With Paratha)',
  'Scrambeld Eggs (With Pav)', 'Cheese Omlette With Fries',
  'Rofaza Iced Latte', 'Rose Cold Brew', 'Kaapfi Vanilla', 'kema with paratha',
].map(key));

const PARATHA_PRICE = 189;
const EXTRA_PRICE = 50;

export function applyMenuChanges(items) {
  const extras = items.filter(i => key(i.name) === 'extra paratha');
  const keepExtra = extras.find(i => Number(i.price) === EXTRA_PRICE) || extras[0];
  return items
    .filter(i => !REMOVED.has(key(i.name)) && (key(i.name) !== 'extra paratha' || i === keepExtra))
    .map(i => {
      if (i === keepExtra) return { ...i, name: 'Extra Paratha', price: EXTRA_PRICE };
      const isParatha = key(i.category) === 'malabar paratha' && /paratha/i.test(i.name || '') && !/^extra\b/i.test(key(i.name));
      return isParatha ? { ...i, price: PARATHA_PRICE } : i;
    });
}
