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

// Second round, 2 Jan 2027: new prices, Achari and Smokey BBQ parathas removed, palak / dal / choley parathas added.
const REMOVED_2 = new Set(['Paneer Achari Paratha', 'Chicken Achari Paratha', 'Smokey BBQ Paneer Paratha', 'Smokey BBQ Chicken Paratha'].map(key));
const NEW_PRICES = Object.fromEntries(Object.entries({
  'Plain Omlette': 99, 'Masala Omelette': 129, 'Egg Bhurji (With Pav/Paratha)': 159, 'Butter Garlic Creamy Eggs(With Pav)': 199,
  'Idli with Veg Curry': 110, 'Idli with Chicken Curry': 159,
  'Chicken Keema Irani Pav': 199, 'Paneer Keema Irani Pav': 199,
}).map(([n, p]) => [key(n), p]));
const ADDED = [
  { id: 1001, name: 'Palak Paneer with Malabar Paratha', veg: true },
  { id: 1002, name: 'Palak Chicken with Malabar Paratha', veg: false },
  { id: 1003, name: 'Lasooni Palak Paneer with Malabar Paratha', veg: true },
  { id: 1004, name: 'Lasooni Palak Chicken with Malabar Paratha', veg: false },
  { id: 1005, name: 'Dal Makhani with Paratha', veg: true },
  { id: 1006, name: 'Masala Choley with Paratha', veg: true },
].map(i => ({ ...i, price: PARATHA_PRICE, category: 'Malabar Paratha', emoji: '🫓' }));

export function applyMenuChanges2(items) {
  const priced = items.filter(i => !REMOVED_2.has(key(i.name))).map(i => {
    const added = ADDED.find(a => key(a.name) === key(i.name));
    if (added) return { ...i, price: added.price };
    const price = NEW_PRICES[key(i.name)]
      || (key(i.category) === 'fries' || (key(i.category) === 'gourmet sandwich' && /sandwich/i.test(i.name || '')) ? 199 : null);
    return price ? { ...i, price } : i;
  });
  const names = new Set(priced.map(i => key(i.name)));
  return [...priced, ...ADDED.filter(a => !names.has(key(a.name)))];
}

// Palak dishes are on the main menu now, so they leave the Today's Special list (they would show twice).
const WERE_SPECIALS = new Set(['Palak Paneer with Malabar Paratha', 'Palak Chicken with Malabar Paratha', 'Lasooni Palak Paneer', 'Lasooni Palak Chicken'].map(key));
export const withoutPalakSpecials = (list) => list.filter(s => !WERE_SPECIALS.has(key(s.name)));

// Third round, 2 Jan 2027: every cold brew except Classic up by ₹25, sandwich cheese slice ₹20.
// Known cold brews get their final price, so running this twice can never add ₹25 twice.
const COLD_BREW_RISE = 25;
const COLD_BREW_OLD = Object.fromEntries(Object.entries({
  'Cranberry Cold Brew': 120, 'Orange Cold Brew': 120, 'Ginger Ale Cold Brew': 120, 'Tonic Cold Brew': 120,
  'Kacha Aam Cold Brew': 125, 'Roafza Cold Brew': 125, 'Strawberry Cold Brew': 130, 'Kokam Cold Brew': 130, 'Blue Ocean Cold Brew': 130,
  'Vietnamese Cold Brew': 159, 'Last Light': 159,
}).map(([n, p]) => [key(n), p]));

export function applyMenuChanges3(items) {
  return items.map(i => {
    if (key(i.name) === 'add-on cheese slice') return { ...i, price: 20 };
    if (key(i.name) === 'classic cold brew') return { ...i, price: 100 };
    if (key(i.category) !== 'cold brew') return i;
    return { ...i, price: (COLD_BREW_OLD[key(i.name)] ?? Number(i.price)) + COLD_BREW_RISE };
  });
}

// Devices that took the third round while it still raised Classic Cold Brew get it back to ₹100.
export const applyMenuChanges4 = (items) => items.map(i => (key(i.name) === 'classic cold brew' ? { ...i, price: 100 } : i));
