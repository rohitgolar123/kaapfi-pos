// Takeaway parcel charge: ₹10 for every item packed. It is worked out from the order, so staff cannot skip or change it.
export const PARCEL_CHARGE = 10;
const TAKEAWAY = 'T/A';

export const isParcelLine = (i) => i.parcel === true || /^parcel\b/i.test(String(i.name || '').trim());
export const foodLines = (items) => (items || []).filter(i => !isParcelLine(i));
const needsPacking = (i) => !/reservation/i.test(`${i.name || ''} ${i.category || ''}`);

// The lines that go on the bill. For takeaway, one "Parcel Charge" line replaces any parcel item added by hand.
export function withParcel(items, tableNumber) {
  if (tableNumber !== TAKEAWAY) return items;
  const food = foodLines(items);
  const quantity = food.filter(needsPacking).reduce((s, i) => s + (i.quantity || 1), 0);
  if (quantity === 0) return food;
  // servedQty is full because there is nothing for the kitchen to serve
  return [...food, { id: 'parcel-charge', name: 'Parcel Charge', price: PARCEL_CHARGE, quantity, servedQty: quantity, category: 'Parcel Charges', emoji: '📦', parcel: true }];
}
