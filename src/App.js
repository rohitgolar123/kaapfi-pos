import React, { useState, useEffect, useRef, useMemo } from 'react';
import { IS_PUBLIC_MENU, db, collection, addDoc, getDocs, doc, setDoc, getDoc, updateDoc, query, where, deleteDoc, onSnapshot } from './datastore';
import { exportAll, importAll, requestPersistence } from './localdb';
import { getSetup, importHistory, syncReports, repairReports, getUploadStatus, getInstallId } from './sync';
import { backupSupported, backupState, lastBackupAt, chooseBackupFolder, regrantBackupPermission, startAutoBackup } from './backup';
import { cloudUser, cloudSignOut, CLOUD_SIGNIN_READY } from './cloud';
import CloudLogin from './CloudLogin';
import { checkManagerPassword, isManagerPassword, setManagerPassword, passwordProblem } from './managerAuth';
import SetupScreen from './SetupScreen';
import buildInfo from './buildInfo.json';
import OwnerReports from './OwnerReports';
import StockMessage from './StockMessage';
import StockReminder from './StockReminder';
import { useTodaySpecial, TodaySpecialBand } from './TodaySpecial';
import { applyMenuChanges, applyMenuChanges2, applyMenuChanges3, applyMenuChanges4, applyMenuChanges5, withoutPalakSpecials, withoutTikkaSpecials, STRAIGHT_UP } from './menuChanges';
import { withParcel, isParcelLine, foodLines, PARCEL_CHARGE } from './parcel';

// Veg / Non-veg: an item can set `veg` itself; otherwise it is worked out from its name and chosen option.
const NON_VEG_WORDS = /chicken|egg|omel|omlet|mutton|fish|prawn|meat/i;
const NO_VEG_MARK = /beverage|kaapfi hot|iced filter|cold brew|non coffee|hot chocolate|water|reservation|parcel/i; // drinks and non-food
const isNonVeg = (i) => i.veg === false || (i.veg !== true && (i.category === 'Eggs' || NON_VEG_WORDS.test(`${i.name || ''} ${i.variant || ''}`)));
// What an edit changed, e.g. "−Milk Filter Coffee ×1, +Paneer Sandwich ×1"
const qtyByName = (items) => { const m = {}; (items || []).forEach(i => { m[i.name] = (m[i.name] || 0) + (i.quantity || 1); }); return m; };
const describeEdit = (beforeItems, afterItems) => {
  const b = qtyByName(beforeItems), a = qtyByName(afterItems), out = [];
  Object.keys(b).forEach(n => { if ((a[n] || 0) < b[n]) out.push(`−${n} ×${b[n] - (a[n] || 0)}`); });
  Object.keys(a).forEach(n => { if (a[n] > (b[n] || 0)) out.push(`+${n} ×${a[n] - (b[n] || 0)}`); });
  return out.join(', ') || 'no change';
};
// Each edit with what the bill looked like before and after it
const editSteps = (o) => (o.editHistory || []).map((h, k, all) => {
  const next = all[k + 1];
  const afterItems = h.afterItems || (next ? next.items : o.items);
  const afterTotal = h.afterTotal ?? (next ? next.total : o.total);
  return { at: h.at, by: h.by, before: Math.round(h.total || 0), after: Math.round(afterTotal || 0), change: describeEdit(h.items, afterItems) };
});
const vegTag = (i) => (NO_VEG_MARK.test(i.category || '') ? '' : isNonVeg(i) ? ' (Non-Veg)' : ' (Veg)');

// The menu stores "Chicken Chatpata Sandwich" and "Paneer Chatpata Sandwich" as separate items. On the order screen
// they are shown as one card ("Chatpata Sandwich") that asks which one. The stored menu is not changed, so each
// option keeps its own price and its own line in bills and reports.
const OPTION_WORD = /\b(chicken|paneer|veg)\b/i;
function groupMenuOptions(items) {
  const groups = new Map();
  const slots = [];
  items.forEach(item => {
    const m = (item.name || '').match(OPTION_WORD);
    if (!m) { slots.push(item); return; }
    const base = item.name.replace(OPTION_WORD, '').replace(/\s+/g, ' ').trim();
    const key = `${item.category}|${base.toLowerCase()}`;
    if (!groups.has(key)) { groups.set(key, { key, base, options: [] }); slots.push(groups.get(key)); }
    groups.get(key).options.push({ label: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), item });
  });
  return slots.flatMap(slot => {
    if (!slot.options) return [slot];
    const labels = new Set(slot.options.map(o => o.label));
    if (slot.options.length < 2 || labels.size !== slot.options.length) return slot.options.map(o => o.item); // nothing to choose between
    const options = [...slot.options].sort((a, b) => isNonVeg(a.item) - isNonVeg(b.item)); // veg first
    const prices = options.map(o => Number(o.item.price) || 0);
    const min = Math.min(...prices), max = Math.max(...prices);
    return [{
      ...options[0].item, id: `group:${slot.key}`, name: slot.base, price: min,
      priceLabel: min === max ? `₹${min}` : `₹${min} – ₹${max}`,
      groupOptions: options, outOfStock: options.every(o => o.item.outOfStock),
    }];
  });
}


const defaultSettings = {
  cafeName: "Kaapfi 90's",
  tagline: "Jo Hai Kaapfi Hai",
  phone: "+91 9307189776",
  address: "Chatrapati Nagar, Nagpur",
  footerText: "Thank you for visiting! Please visit again ☕",
  publicMenuHeadline: "What are you craving for?",
  taxRate: 0,
  loyaltyRate: 100,
  loyaltyPointValue: 5,
  specialLoyaltyVisits: 7,
  specialLoyaltyDays: 15,
  specialLoyaltyDiscount: 15,
  specialLoyaltyStart: "21:00",
  specialLoyaltyEnd: "22:30",
  receiptSize: "80mm",
  preventNegativeStock: false,
  autoPrintKOT: false,
  autoPrintBill: false,
  tableCount: 4,
  staffPin: '1234',
  tableNames: { 1: 'T1R', 2: 'T2R', 3: 'T1L', 4: 'T2L' },
  takeawayLabel: 'Takeaway',
};

// The café's real menu, recovered from the 7 Oct 2026 snapshot. This is also the fallback whenever the stored menu
// cannot be read, so the fallback must always be the real menu and never a placeholder.
const defaultMenu = applyMenuChanges5(applyMenuChanges3(applyMenuChanges2(applyMenuChanges([
  { id: 1, name: "Milk Filter Coffee", price: 49, category: "Kaapfi Hot", emoji: "☕" },
  { id: 2, name: "Black Filter Coffee", price: 30, category: "Kaapfi Hot", emoji: "☕" },
  { id: 3, name: "Classic Kaapfi", price: 119, category: "Kaapfi Hot", emoji: "☕" },
  { id: 4, name: "Kaapfi Mocha", price: 129, category: "Kaapfi Hot", emoji: "☕" },
  { id: 5, name: "Kaapfi Haze", price: 129, category: "Kaapfi Hot", emoji: "☕" },
  { id: 6, name: "Kaapfi Classic Iced Filter", price: 110, category: "Iced Filter", emoji: "🧋" },
  { id: 7, name: "Hazelnut Iced Filter", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 8, name: "Vanilla Iced Filter", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 9, name: "Sea Salt Caramel Latte", price: 139, category: "Iced Filter", emoji: "🧋" },
  { id: 10, name: "Strawberry Iced", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 11, name: "Iced Mocha", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 12, name: "Rofaza Iced Latte", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 13, name: "Iced Caramel Latte", price: 125, category: "Iced Filter", emoji: "🧋" },
  { id: 14, name: "Mocha Haze", price: 159, category: "Iced Filter", emoji: "🧋" },
  { id: 15, name: "Strawberry Iced Mocha", price: 149, category: "Iced Filter", emoji: "🧋" },
  { id: 16, name: "Classic Cold Brew", price: 100, category: "Cold Brew", emoji: "🧊" },
  { id: 17, name: "Cranberry Cold Brew", price: 120, category: "Cold Brew", emoji: "🧊" },
  { id: 18, name: "Orange Cold Brew", price: 120, category: "Cold Brew", emoji: "🧊" },
  { id: 19, name: "Ginger Ale Cold Brew", price: 120, category: "Cold Brew", emoji: "🧊" },
  { id: 20, name: "Tonic Cold Brew", price: 120, category: "Cold Brew", emoji: "🧊" },
  { id: 21, name: "Kacha Aam Cold Brew", price: 125, category: "Cold Brew", emoji: "🧊" },
  { id: 22, name: "Rose Cold Brew", price: 125, category: "Cold Brew", emoji: "🧊" },
  { id: 23, name: "Roafza Cold Brew", price: 125, category: "Cold Brew", emoji: "🧊" },
  { id: 24, name: "Strawberry Cold Brew", price: 130, category: "Cold Brew", emoji: "🧊" },
  { id: 25, name: "Kokam Cold Brew", price: 130, category: "Cold Brew", emoji: "🧊" },
  { id: 26, name: "Blue Ocean Cold Brew", price: 130, category: "Cold Brew", emoji: "🧊" },
  { id: 27, name: "Vietnamese Cold Brew", price: 159, category: "Cold Brew", emoji: "🧊" },
  { id: 28, name: "Last Light", price: 159, category: "Cold Brew", emoji: "🧊" },
  { id: 29, name: "Coastal Blue", price: 129, category: "Non Coffee", emoji: "🥤" },
  { id: 30, name: "Berry Bloom", price: 129, category: "Non Coffee", emoji: "🥤" },
  { id: 31, name: "Red Mood", price: 129, category: "Non Coffee", emoji: "🥤" },
  { id: 32, name: "Chicken Chatpata Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 33, name: "Paneer Chatpata Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 34, name: "Chicken Barbecue Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 35, name: "Paneer Barbecue Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 36, name: "Chicken Makhanwala Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 37, name: "Paneer Makhanwala Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 38, name: "1996 Carolina Chicken Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 39, name: "1996 Carolina Paneer Sandwich", price: 189, category: "Gourmet Sandwich", emoji: "🥪" },
  { id: 40, name: "Salted Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 41, name: "Salt & Pepper Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 42, name: "Peri Peri Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 43, name: "Kolhapuri Spicy Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 44, name: "Desi Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 45, name: "1990s Achari Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 46, name: "Smoky Barbecue Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 47, name: "1996 Carolina Fries", price: 179, category: "Fries", emoji: "🍟" },
  { id: 48, name: "Idli with Veg Curry", price: 80, category: "Tiffin", emoji: "🍱" },
  { id: 49, name: "Idli with Chicken Curry", price: 100, category: "Tiffin", emoji: "🍱" },
  { id: 50, name: "Paneer Chatpata Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 51, name: "Paneer Saoji Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 52, name: "Paneer Makkhanwala Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 53, name: "Paneer Achari Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 54, name: "Smokey BBQ Paneer Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 55, name: "Burnt Garlic Paneer Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 56, name: "1996 Carolina Paneer Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 57, name: "Chicken Chatpata Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 58, name: "Chicken Saoji Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 59, name: "Chicken Makkhanwala Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 60, name: "Chicken Achari Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 61, name: "Smokey BBQ Chicken Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 62, name: "Burnt Garlic Chicken Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 63, name: "1996 Carolina Chicken Paratha", price: 139, category: "Malabar Paratha", emoji: "🫓" },
  { id: 64, name: "Chicken Keema Irani Pav", price: 189, category: "Irani Pav", emoji: "🥙" },
  { id: 65, name: "Paneer Keema Irani Pav", price: 189, category: "Irani Pav", emoji: "🥙" },
  { id: 66, name: "kema with paratha", price: 189, category: "Irani Pav", emoji: "☕" },
  { id: 67, name: "extra paratha", price: 49, category: "Malabar Paratha", emoji: "🍽️" },
  { id: 68, name: "Water Bottle", price: 20, category: "Water Bottle", emoji: "💧" },
  { id: 69, name: "Extra Pav", price: 50, category: "Irani Pav", emoji: "🍽️" },
  { id: 70, name: "Special Reservation (Time:1:30 MIn)", price: 2000, category: "Special Occupancy(Reservation)", emoji: "🏷️" },
  { id: 71, name: "Extra Paratha", price: 50, category: "Malabar Paratha", emoji: "🫓" },
  { id: 72, name: "Bhuna Chicken Malabar Paratha", price: 180, category: "Malabar Paratha", emoji: "🫓" },
  { id: 73, name: "Bhuna Paneer Malabar Paratha", price: 180, category: "Malabar Paratha", emoji: "🫓" },
  { id: 74, name: "Plain Omlette", price: 80, category: "Eggs", emoji: "🍳" },
  { id: 75, name: "Masala Omelette", price: 99, category: "Eggs", emoji: "🥘" },
  { id: 76, name: "Egg Bhurji (With Pav/Paratha)", price: 139, category: "Eggs", emoji: "˙✧˖°🍳 ༘ ⋆｡˚" },
  { id: 77, name: "Scrambeld Eggs (With Pav)", price: 139, category: "Eggs", emoji: "🥚" },
  { id: 78, name: "Butter Garlic Creamy Eggs(With Pav)", price: 149, category: "Eggs", emoji: "🥘🍳🔥" },
  { id: 79, name: "Chatpata Scrambeld Eggs (With Paratha)", price: 189, category: "Eggs", emoji: "🥘" },
  { id: 80, name: "Mahanwala Scrambeld Eggs (With Paratha)", price: 189, category: "Eggs", emoji: "🥘" },
  { id: 81, name: "Saoji  Scrambeld Eggs (With Paratha)", price: 189, category: "Eggs", emoji: "🥘" },
  { id: 82, name: "Extra Chesse", price: 20, category: "Eggs", emoji: "🧀" },
  { id: 83, name: "Extra Paratha", price: 50, category: "Malabar Paratha", emoji: "🍽️" },
  { id: 84, name: "Cheese Omlette With Fries", price: 149, category: "Eggs", emoji: "🍽️" },
  { id: 85, name: "Kaapfi Vanilla", price: 129, category: "Kaapfi Hot", emoji: "☕" },
  { id: 86, name: "Add-on Cheese Slice", price: 50, category: "Gourmet Sandwich", emoji: "🧀" },
]))));

const defaultInventory = [
  { id: 1, name: 'Filter Coffee Powder', quantity: 2000, unit: 'g', threshold: 200 },
  { id: 2, name: 'Milk', quantity: 10000, unit: 'ml', threshold: 1000 },
  { id: 3, name: 'Paneer', quantity: 5000, unit: 'g', threshold: 500 },
  { id: 4, name: 'Gravy Base', quantity: 3000, unit: 'ml', threshold: 300 },
  { id: 5, name: 'Paratha', quantity: 100, unit: 'units', threshold: 10 },
  { id: 6, name: 'Cold Brew Concentrate', quantity: 3000, unit: 'ml', threshold: 300 },
  { id: 7, name: 'Ice', quantity: 5000, unit: 'g', threshold: 500 },
  { id: 8, name: 'Idli Batter', quantity: 5000, unit: 'g', threshold: 500 },
  { id: 9, name: 'Chicken', quantity: 2000, unit: 'g', threshold: 300 },
  { id: 10, name: 'Onion', quantity: 2000, unit: 'g', threshold: 200 },
];

const defaultSOPs = {
  'Milk Filter Coffee': [{ ingredient: 'Filter Coffee Powder', quantity: 15 }, { ingredient: 'Milk', quantity: 100 }],
  [STRAIGHT_UP.to]: [{ ingredient: 'Cold Brew Concentrate', quantity: 150 }, { ingredient: 'Ice', quantity: 50 }],
  'Paneer Chatpata': [{ ingredient: 'Paneer', quantity: 80 }, { ingredient: 'Gravy Base', quantity: 100 }, { ingredient: 'Paratha', quantity: 1 }, { ingredient: 'Onion', quantity: 20 }],
  'Chicken Achari': [{ ingredient: 'Chicken', quantity: 80 }, { ingredient: 'Gravy Base', quantity: 100 }, { ingredient: 'Paratha', quantity: 1 }, { ingredient: 'Onion', quantity: 20 }],
  'Thatte Idli': [{ ingredient: 'Idli Batter', quantity: 150 }],
};

// FIREBASE HELPERS - ALL DATA SYNCED TO CLOUD

// IST date helper — India Standard Time (UTC+5:30)
// Prevents orders placed 12AM–5:30AM IST from appearing as "yesterday"
function getISTDateStr() {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().split('T')[0];
}
// Convert any timestamp to its IST date string for filtering
function toISTDate(ts) {
  if (!ts) return '';
  try { return new Date(new Date(ts).getTime() + 330 * 60 * 1000).toISOString().split('T')[0]; } catch (e) { return ''; }
}

async function saveInventoryToCloud(inventory) {
  try { await apiWrite('set', 'appData/inventory', { items: inventory, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

async function saveExpensesToCloud(expenses) {
  try { await apiWrite('set', 'appData/expenses', { items: expenses, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

async function saveMenuToCloud(menu) {
  try {
    // If a save would make the menu shorter, keep the previous version first so it can always be brought back.
    const prev = await getDoc(doc(db, 'appData', 'menu'));
    const prevItems = prev.exists() ? (prev.data().items || []) : [];
    if (prevItems.length > menu.length) {
      await setDoc(doc(db, 'backups', `menu_before_change_${Date.now()}`), { items: prevItems, count: prevItems.length, savedAt: new Date().toISOString(), source: 'before_shrinking_save' });
    }
    await apiWrite('set', 'appData/menu', { items: menu, updatedAt: new Date().toISOString() });
    return true;
  } catch (e) { return false; }
}

// One-time repair. On 7 Oct 2026 the cloud was unreadable (quota), the app fell back to a built-in placeholder menu,
// and the next menu edit saved that placeholder over the real menu. This puts the real menu back on devices that
// are still holding the placeholder. The replaced copy is kept, and items added since are carried over.
async function repairPlaceholderMenu() {
  const flagRef = doc(db, 'meta', 'menuRepair');
  if ((await getDoc(flagRef)).exists()) return false;
  const snap = await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  const isPlaceholder = items.some(i => i.name === 'Classic Kaapi' && i.category === 'BEVERAGES');
  if (isPlaceholder) {
    await setDoc(doc(db, 'backups', `menu_placeholder_${Date.now()}`), { items, count: items.length, savedAt: new Date().toISOString(), source: 'replaced_by_repair' });
    const known = defaultMenu.map(i => i.name.toLowerCase());
    const added = items.filter(i => Number(i.id) > 54 && !known.some(n => n.includes(String(i.name || '').trim().toLowerCase())));
    let nextId = Math.max(...defaultMenu.map(i => i.id));
    const menu = [...defaultMenu, ...added.map(i => ({ ...i, id: ++nextId }))];
    const cats = [...new Set(menu.map(i => i.category))];
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await setDoc(doc(db, 'appData', 'categories'), { items: cats, updatedAt: new Date().toISOString() });
    try { localStorage.setItem('customCategories', JSON.stringify(cats)); } catch (e) {}
  }
  await setDoc(flagRef, { at: new Date().toISOString(), replaced: isPlaceholder });
  return isPlaceholder;
}

// One-time: applies the owner's 2 Jan 2027 menu changes to the menu saved on this device. The old menu is kept in backups.
// Runs on what staff saw until now: the saved menu plus any built-in item that the app used to add back.
async function applyMenuChangesOnce() {
  const flagRef = doc(db, 'meta', 'menuChange20270102');
  if ((await getDoc(flagRef)).exists()) return;
  const snap = await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  if (items.length > 0) {
    await setDoc(doc(db, 'backups', `menu_before_20270102`), { items, count: items.length, savedAt: new Date().toISOString(), source: 'before_menu_change' });
    const ids = new Set(items.map(i => String(i.id)));
    const menu = applyMenuChanges([...items, ...defaultMenu.filter(i => !ids.has(String(i.id)))]);
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await backupMenuSnapshot(menu, 'after_menu_change');
  }
  await setDoc(flagRef, { at: new Date().toISOString(), before: items.length });
}
async function applyMenuChanges2Once() {
  const flagRef = doc(db, 'meta', 'menuChange20270102b');
  if ((await getDoc(flagRef)).exists()) return;
  const snap = await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  if (items.length > 0) {
    await setDoc(doc(db, 'backups', 'menu_before_20270102b'), { items, count: items.length, savedAt: new Date().toISOString(), source: 'before_menu_change' });
    const menu = applyMenuChanges2(items);
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await backupMenuSnapshot(menu, 'after_menu_change');
  }
  const special = await getDoc(doc(db, 'appData', 'todaySpecial'));
  if (special.exists()) await setDoc(doc(db, 'appData', 'todaySpecial'), { ...special.data(), items: withoutPalakSpecials(special.data().items || []) });
  await setDoc(flagRef, { at: new Date().toISOString(), before: items.length });
}
async function applyMenuChanges3Once() {
  const flagRef = doc(db, 'meta', 'menuChange20270102c');
  if ((await getDoc(flagRef)).exists()) return;
  const backupRef = doc(db, 'backups', 'menu_before_20270102c');
  const kept = await getDoc(backupRef); // there only if an earlier try stopped halfway: start again from the same menu
  const snap = kept.exists() ? kept : await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  if (items.length > 0) {
    if (!kept.exists()) await setDoc(backupRef, { items, count: items.length, savedAt: new Date().toISOString(), source: 'before_menu_change' });
    const menu = applyMenuChanges3(items);
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await backupMenuSnapshot(menu, 'after_menu_change');
  }
  await setDoc(flagRef, { at: new Date().toISOString(), before: items.length });
}
async function applyMenuChanges4Once() {
  const flagRef = doc(db, 'meta', 'menuChange20270102d');
  if ((await getDoc(flagRef)).exists()) return;
  const snap = await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  if (items.length > 0) {
    const menu = applyMenuChanges4(items);
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await backupMenuSnapshot(menu, 'after_menu_change');
  }
  await setDoc(flagRef, { at: new Date().toISOString() });
}
async function applyMenuChanges5Once() {
  const flagRef = doc(db, 'meta', 'menuChange20270102e');
  if ((await getDoc(flagRef)).exists()) return;
  const snap = await getDoc(doc(db, 'appData', 'menu'));
  const items = snap.exists() ? (snap.data().items || []) : [];
  if (items.length > 0) {
    await setDoc(doc(db, 'backups', 'menu_before_20270102e'), { items, count: items.length, savedAt: new Date().toISOString(), source: 'before_menu_change' });
    const menu = applyMenuChanges5(items);
    await setDoc(doc(db, 'appData', 'menu'), { items: menu, updatedAt: new Date().toISOString() });
    await backupMenuSnapshot(menu, 'after_menu_change');
  }
  const special = await getDoc(doc(db, 'appData', 'todaySpecial'));
  if (special.exists()) await setDoc(doc(db, 'appData', 'todaySpecial'), { ...special.data(), items: withoutTikkaSpecials(special.data().items || []) });
  // recipes are kept by dish name, so the renamed cold brew takes its recipe along
  const sops = await getDoc(doc(db, 'appData', 'sops'));
  const recipes = sops.exists() && sops.data().data;
  if (recipes && recipes[STRAIGHT_UP.from] && !recipes[STRAIGHT_UP.to]) {
    await setDoc(doc(db, 'appData', 'sops'), { ...sops.data(), data: { ...recipes, [STRAIGHT_UP.to]: recipes[STRAIGHT_UP.from] } });
  }
  await setDoc(flagRef, { at: new Date().toISOString(), before: items.length });
}
// In order: each round builds on the one before.
async function runMenuChanges() {
  try { await applyMenuChangesOnce(); await applyMenuChanges2Once(); await applyMenuChanges3Once(); await applyMenuChanges4Once(); await applyMenuChanges5Once(); } catch (e) { console.error('Menu change failed:', e); }
}

async function saveSOPsToCloud(sops) {
  try { await apiWrite('set', 'appData/sops', { data: sops, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

async function savePromosToCloud(promos) {
  try { await apiWrite('set', 'appData/promos', { items: promos, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

async function saveSettingsToCloud(settings) {
  try { await apiWrite('set', 'appData/settings', { data: settings, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

async function saveTableStatusToCloud(tableStatus) {
  try { await apiWrite('set', 'appData/tableStatus', { data: tableStatus, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}
async function saveWaitingQueueToCloud(tokens) {
  try { await apiWrite('set', 'appData/waitingQueue', { tokens, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}
async function saveUpsellItemsToCloud(items) {
  try { await setDoc(doc(db, "appData", "upsellItems"), { items, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}
async function saveUpsellSettingsToCloud(cfg) {
  try { await setDoc(doc(db, "appData", "upsellSettings"), { ...cfg, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}
async function saveCategoriesToCloud(cats) {
  try { await setDoc(doc(db, "appData", "categories"), { items: cats, updatedAt: new Date().toISOString() }); return true; } catch (e) { return false; }
}

// ═══════════════════════════════════════════════════════════════════════
// DATAGUARD v1.0 — Self-Healing Infrastructure
// Auto-backup, detect corruption, auto-restore, incident logging
// ═══════════════════════════════════════════════════════════════════════

async function logIncident(type, message, severity = 'warning', data = {}) {
  try {
    await addDoc(collection(db, "incidents"), {
      type, message, severity, data,
      timestamp: new Date().toISOString(),
      resolved: false, autoResolved: false,
    });
  } catch (e) { console.error('[DataGuard] logIncident failed:', e); }
}

async function backupMenuSnapshot(menuItems, source = 'auto') {
  if (!menuItems || menuItems.length < 5) return false;
  try {
    const today = new Date().toISOString().split('T')[0];
    const hour = new Date().getHours();
    // Hourly timestamped backup
    await setDoc(doc(db, "backups", `menu_${today}_h${hour}`), {
      items: menuItems, count: menuItems.length,
      categories: [...new Set(menuItems.map(i => i.category))],
      savedAt: new Date().toISOString(), source,
    });
    // Daily "stable" snapshot (overwrites only when healthy)
    await setDoc(doc(db, "backups", `menu_${today}`), {
      items: menuItems, count: menuItems.length,
      savedAt: new Date().toISOString(), source,
    });
    return true;
  } catch (e) { return false; }
}

async function restoreMenuFromBackup() {
  const dates = [];
  for (let d = 0; d <= 7; d++) {
    const date = new Date();
    date.setDate(date.getDate() - d);
    dates.push(date.toISOString().split('T')[0]);
  }
  for (const date of dates) {
    try {
      const snap = await getDoc(doc(db, "backups", `menu_${date}`));
      if (snap.exists()) {
        const data = snap.data();
        if (data.items && data.items.length > 10) {
          return { items: data.items, date, source: data.source || 'backup' };
        }
      }
    } catch (e) {}
  }
  return { items: defaultMenu, date: 'built-in', source: 'defaultMenu' };
}

async function resolveIncident(incidentId) {
  try {
    await updateDoc(doc(db, "incidents", incidentId), {
      resolved: true, resolvedAt: new Date().toISOString()
    });
  } catch (e) {}
}
async function getNextKOTNumber() {
  const today = getISTDateStr();
  try {
    const ref = doc(db, "appData", "kotCounter");
    const snap = await withTimeout(getDoc(ref), 5000);
    let newCount = 1;
    if (snap.exists() && snap.data().date === today) {
      newCount = (snap.data().count || 0) + 1;
    }
    // Never block an order on the server: if it is slow the write stays pending on this device and syncs later
    await withTimeout(setDoc(ref, { count: newCount, date: today }), 3000).catch(() => {});
    return newCount;
  } catch (e) { return Date.now() % 1000; }
}
async function getNextTokenNumber() {
  const today = getISTDateStr();
  try {
    const ref = doc(db, "appData", "tokenCounter");
    const snap = await withTimeout(getDoc(ref), 5000);
    let newCount = 1;
    if (snap.exists() && snap.data().date === today) {
      newCount = (snap.data().count || 0) + 1;
    }
    // Never block an order on the server: if it is slow the write stays pending on this device and syncs later
    await withTimeout(setDoc(ref, { count: newCount, date: today }), 3000).catch(() => {});
    return newCount;
  } catch (e) { return Date.now() % 100; }
}

async function trackUpsellEvent(sessionId, eventType, itemId, cartValue) {
  try { await addDoc(collection(db, "upsellEvents"), { sessionId, eventType, itemId: itemId || null, cartValue, timestamp: new Date().toISOString(), date: new Date().toISOString().split('T')[0] }); } catch (e) {}
}

// SDK writes never reject while offline — they wait for the server. Cap the wait so the UI never freezes;
// the SDK keeps the pending write and delivers it on reconnect.
const WRITE_TIMEOUT = 'write-timeout';
function withTimeout(promise, ms = 8000) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(WRITE_TIMEOUT)), ms))]);
}

// Direct Firebase SDK writes (no Vercel proxy hop). Same signature as before: op = add | set | update | delete
async function apiWrite(op, path, data) {
  const parts = path.split('/');
  if (op === 'add') {
    const ref = doc(collection(db, parts[0]));
    await withTimeout(setDoc(ref, data)).catch(e => { if (e.message !== WRITE_TIMEOUT) throw e; });
    return { id: ref.id, ok: true };
  }
  const ref = doc(db, parts[0], parts[1]);
  const p = op === 'set' ? setDoc(ref, data) : op === 'update' ? updateDoc(ref, data) : op === 'delete' ? deleteDoc(ref) : null;
  if (!p) throw new Error('Unknown op: ' + op);
  await withTimeout(p).catch(e => { if (e.message !== WRITE_TIMEOUT) throw e; });
  return { ok: true };
}

// ID is assigned up front, so retries/flushes overwrite the same doc — never a duplicate order
async function saveOrderToFirebase(order) {
  const ref = doc(collection(db, 'orders'));
  const orderData = { ...order, timestamp: new Date().toISOString() };
  if (!IS_PUBLIC_MENU) orderData.device = await getInstallId(); // marks which device billed it, for the night report
  try {
    await withTimeout(setDoc(ref, orderData));
  } catch (e) {
    // Backup copy in localStorage in case the tab closes before the SDK delivers it
    try {
      const queue = JSON.parse(localStorage.getItem('kaapfi_offlineQueue') || '[]');
      queue.push({ ...orderData, _queuedAt: Date.now(), _docId: ref.id });
      localStorage.setItem('kaapfi_offlineQueue', JSON.stringify(queue));
    } catch (qErr) {}
  }
  return ref.id;
}

// Writes queued orders that never reached Firebase. Skips any that already exist (so a later "paid" update is never overwritten).
async function flushOrderQueue() {
  let queue;
  try { queue = JSON.parse(localStorage.getItem('kaapfi_offlineQueue') || '[]'); } catch (e) { return { synced: 0, remaining: 0 }; }
  if (queue.length === 0) return { synced: 0, remaining: 0 };
  const remaining = [];
  let synced = 0;
  for (const item of queue) {
    const { _queuedAt, _localId, _docId, ...order } = item;
    try {
      const ref = _docId ? doc(db, 'orders', _docId) : doc(collection(db, 'orders'));
      const existing = await withTimeout(getDoc(ref), 6000);
      if (!existing.exists()) await withTimeout(setDoc(ref, order), 6000);
      synced++;
    } catch (e) { remaining.push(item); }
  }
  localStorage.setItem('kaapfi_offlineQueue', JSON.stringify(remaining));
  return { synced, remaining: remaining.length };
}

// Bills are never destroyed. "Deleting" one moves it to the `deletedOrders` archive, from where it can be restored.
async function deleteOrderFromFirebase(docId) {
  try {
    const ref = doc(db, "orders", docId);
    const snap = await getDoc(ref);
    if (snap.exists()) await setDoc(doc(db, "deletedOrders", docId), { ...snap.data(), deletedAt: new Date().toISOString() });
    await deleteDoc(ref);
    return true;
  } catch (e) { return false; }
}
async function restoreDeletedOrder(docId) {
  const ref = doc(db, "deletedOrders", docId);
  const snap = await getDoc(ref);
  if (!snap.exists()) return false;
  const { deletedAt, ...order } = snap.data();
  await setDoc(doc(db, "orders", docId), order);
  await deleteDoc(ref);
  return true;
}

async function saveCustomer(phone, orderData) {
  try {
    const customerRef = doc(db, "customers", phone);
    const snap = await getDoc(customerRef);
    const now = new Date().toISOString();
    if (snap.exists()) {
      const data = snap.data();
      await updateDoc(customerRef, { totalOrders: (data.totalOrders || 0) + 1, totalSpent: (data.totalSpent || 0) + orderData.total, loyaltyPoints: Math.floor(((data.totalSpent || 0) + orderData.total) / 100), visitHistory: [...(data.visitHistory || []), now], lastOrder: now });
    } else {
      await setDoc(customerRef, { phone, name: orderData.customerName, totalOrders: 1, totalSpent: orderData.total, loyaltyPoints: Math.floor(orderData.total / 100), visitHistory: [now], firstOrder: now, lastOrder: now });
    }
    return true;
  } catch (e) { return false; }
}

async function getCustomer(phone) { try { const snap = await getDoc(doc(db, "customers", phone)); return snap.exists() ? snap.data() : null; } catch (e) { return null; } }

async function getCustomerOrders(phone) {
  try {
    const q = query(collection(db, "orders"), where("customerPhone", "==", phone));
    const snap = await getDocs(q);
    const orders = [];
    snap.forEach(d => orders.push({ id: d.id, ...d.data() }));
    return orders.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
  } catch (e) { return []; }
}

async function getAllCustomers() {
  try { const snap = await getDocs(collection(db, "customers")); const customers = []; snap.forEach(d => customers.push({ id: d.id, ...d.data() })); return customers.sort((a, b) => (b.totalSpent || 0) - (a.totalSpent || 0)); } catch (e) { return []; }
}

function checkSpecialLoyalty(customerData, settings) {
  if (!customerData || !customerData.visitHistory) return { eligible: false };
  const now = new Date();
  const [startH, startM] = settings.specialLoyaltyStart.split(':').map(Number);
  const [endH, endM] = settings.specialLoyaltyEnd.split(':').map(Number);
  const currentMin = now.getHours() * 60 + now.getMinutes();
  if (currentMin < startH * 60 + startM || currentMin > endH * 60 + endM) return { eligible: false };
  const cutoff = new Date(now.getTime() - settings.specialLoyaltyDays * 86400000);
  const recentVisits = customerData.visitHistory.filter(t => new Date(t) >= cutoff);
  if (recentVisits.length >= settings.specialLoyaltyVisits) return { eligible: true, discountValue: settings.specialLoyaltyDiscount, visits: recentVisits.length };
  return { eligible: false };
}

function generatePromoCode() { return 'KF' + Math.random().toString(36).substring(2, 6).toUpperCase(); }

function getAIRecommendation(customerOrders, menu) {
  if (!customerOrders || customerOrders.length === 0) return { message: "👋 New customer! Try our Classic Iced Filter ☕", items: [] };
  const itemCounts = {};
  customerOrders.forEach(order => { (order.items || []).forEach(item => { itemCounts[item.name] = (itemCounts[item.name] || 0) + item.quantity; }); });
  const favorites = Object.entries(itemCounts).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const favItem = favorites[0]?.[0] || 'Classic Iced Filter';
  const totalVisits = customerOrders.length;
  let message = '';
  if (totalVisits === 1) message = `Welcome back! Your usual ${favItem}? 😊`;
  else if (totalVisits < 5) message = `Hey! Your favorite ${favItem}?`;
  else if (totalVisits < 10) message = `Great to see you! ${favItem} as usual? ☕`;
  else message = `Our VIP is here! 🌟 Same great ${favItem}?`;
  return { message, items: favorites.map(([name, count]) => ({ name, count })) };
}

function downloadCSV(data, filename) {
  const csv = ['Date,Time,Customer,Phone,Items,Subtotal,Discount,Total,Payment',
    ...data.map(o => `"${o.date}","${o.time}","${o.customerName || ''}","${o.customerPhone || ''}","${(o.items || []).map(i => `${i.name} x${i.quantity}`).join('; ')}",${o.subtotal || 0},${o.totalDiscount || 0},${o.total || 0},${o.paymentMethod || ''}`)
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

// Layer 3: crash recovery — catches any JS error, auto-reloads in 4 seconds
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { crashed: false }; }
  static getDerivedStateFromError() { return { crashed: true }; }
  componentDidCatch(error) {
    try {
      const log = JSON.parse(localStorage.getItem('kaapfi_errorLog') || '[]');
      log.unshift({ error: String(error), time: new Date().toISOString() });
      localStorage.setItem('kaapfi_errorLog', JSON.stringify(log.slice(0, 20)));
    } catch (e) {}
    setTimeout(() => window.location.reload(), 4000);
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    return (
      <div style={{ display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', height:'100vh', background:'#0A1929', color:'#fff', fontFamily:'sans-serif', gap:'16px' }}>
        <div style={{ fontSize:'56px' }}>🔄</div>
        <div style={{ fontSize:'22px', fontWeight:'800', color:'#69F0AE' }}>System Recovering...</div>
        <div style={{ fontSize:'14px', color:'rgba(255,255,255,0.5)' }}>Auto-reloading in 4 seconds — your data is safe</div>
        <button onClick={() => window.location.reload()} style={{ marginTop:'8px', padding:'12px 28px', background:'#FC8019', color:'#fff', border:'none', borderRadius:'8px', fontWeight:'700', cursor:'pointer', fontSize:'15px' }}>
          Reload Now
        </button>
      </div>
    );
  }
}

// Manager approval popup used in staff mode before a money-changing action
function ManagerApproval({ reason, onResult }) {
  const [pw, setPw] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    const ok = await isManagerPassword(pw);
    setBusy(false);
    if (ok) onResult(true); else { setWrong(true); setPw(''); }
  };
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2100 }}>
      <div style={{ background: '#0A1929', border: '2px solid #FFD54F', borderRadius: '16px', padding: '28px', width: '320px', textAlign: 'center' }}>
        <div style={{ fontSize: '30px' }}>🔒</div>
        <div style={{ fontSize: '17px', fontWeight: '900', color: '#fff', margin: '6px 0 4px' }}>Manager approval needed</div>
        <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.6)', marginBottom: '16px' }}>To {reason}, the manager must type their password.</div>
        <input type="password" autoFocus value={pw} onChange={e => { setPw(e.target.value); setWrong(false); }} onKeyDown={e => e.key === 'Enter' && submit()} placeholder="Manager password"
          style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1.5px solid rgba(255,255,255,0.2)', background: '#122B45', color: '#fff', fontSize: '16px', textAlign: 'center', boxSizing: 'border-box', marginBottom: '10px' }} />
        {wrong && <div style={{ color: '#EF5350', fontSize: '13px', marginBottom: '8px' }}>Wrong password</div>}
        <div style={{ display: 'flex', gap: '10px' }}>
          <button onClick={() => onResult(false)} style={{ flex: 1, padding: '12px', borderRadius: '8px', border: '1.5px solid rgba(255,255,255,0.2)', background: 'transparent', color: '#fff', fontWeight: '700', cursor: 'pointer' }}>Cancel</button>
          <button disabled={busy} onClick={submit} style={{ flex: 1, padding: '12px', borderRadius: '8px', border: 'none', background: '#FC8019', color: '#fff', fontWeight: '800', cursor: 'pointer' }}>{busy ? '…' : 'Approve'}</button>
        </div>
      </div>
    </div>
  );
}

// Set a new manager password. `forced` = shown full-screen after logging in with the old, published password.
function ChangeManagerPassword({ forced = false, onDone }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState(null);
  const field = { width: '100%', padding: '10px', borderRadius: '8px', border: '1.5px solid rgba(255,255,255,0.2)', background: '#122B45', color: '#fff', fontSize: '15px', boxSizing: 'border-box', marginBottom: '8px' };
  const save = async () => {
    if (!forced && !(await isManagerPassword(current))) { setMsg({ err: true, text: 'Current password is wrong.' }); return; }
    const problem = passwordProblem(next);
    if (problem) { setMsg({ err: true, text: problem }); return; }
    if (next !== again) { setMsg({ err: true, text: 'The two new passwords do not match.' }); return; }
    try { await setManagerPassword(next); } catch (e) { setMsg({ err: true, text: e.message }); return; }
    setCurrent(''); setNext(''); setAgain('');
    setMsg({ err: false, text: '✅ Manager password changed. Use the new one from now on.' });
    if (onDone) onDone();
  };
  const form = (
    <div>
      {!forced && <input type="password" placeholder="Current manager password" value={current} onChange={e => setCurrent(e.target.value)} style={field} />}
      <input type="password" placeholder="New password (at least 6 characters)" value={next} onChange={e => setNext(e.target.value)} style={field} />
      <input type="password" placeholder="Type the new password again" value={again} onChange={e => setAgain(e.target.value)} onKeyDown={e => e.key === 'Enter' && save()} style={field} />
      {msg && <div style={{ fontSize: '13px', color: msg.err ? '#EF5350' : '#69F0AE', marginBottom: '8px' }}>{msg.text}</div>}
      <button onClick={save} style={{ width: '100%', padding: '11px', borderRadius: '8px', border: 'none', background: '#FC8019', color: '#fff', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>Save new password</button>
      <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.45)', marginTop: '8px' }}>Saved only on this device, in scrambled form. Don't use your phone number.</div>
    </div>
  );
  if (!forced) return form;
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.85)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2200, padding: '16px' }}>
      <div style={{ background: '#0A1929', border: '2px solid #FC8019', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '380px' }}>
        <div style={{ fontSize: '18px', fontWeight: '900', color: '#fff', marginBottom: '6px' }}>🔑 Set a new manager password</div>
        <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.65)', marginBottom: '14px' }}>The old password was visible in the app's public code, so anyone could find it. Choose a new one to continue.</div>
        {form}
      </div>
    </div>
  );
}

function CafePOS() {
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isPublicMenuMode, setIsPublicMenuMode] = useState(() => {
    const p = new URLSearchParams(window.location.search);
    const h = window.location.hostname;
    return p.get('tab') === 'publicmenu'
      || h === 'menukaapfi.vercel.app'
      || h === 'menu-kaapfi.vercel.app'
      || h === 'kaapfi-menu.vercel.app';
  });
  const [loginInput, setLoginInput] = useState('');
  const [loginError, setLoginError] = useState('');
  const [orders, setOrders] = useState([]);
  const [currentOrder, setCurrentOrder] = useState([]);
  const [activeTab, setActiveTab] = useState('order');
  const [menuItems, setMenuItems] = useState(defaultMenu);
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [splitCash, setSplitCash] = useState('');
  const [splitUpi, setSplitUpi] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerData, setCustomerData] = useState(null);
  const [customerOrders, setCustomerOrders] = useState([]);
  const [settings, setSettings] = useState(defaultSettings);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [menuSearch, setMenuSearch] = useState('');
  const [manualDiscountType, setManualDiscountType] = useState('flat');
  const [manualDiscountValue, setManualDiscountValue] = useState(0);
  const [promoCode, setPromoCode] = useState('');
  const [appliedPromo, setAppliedPromo] = useState(null);
  const [redeemPoints, setRedeemPoints] = useState(0);
  const [editingItem, setEditingItem] = useState(null);
  const [newItem, setNewItem] = useState({ name: '', price: '', category: 'Kaapfi Hot', emoji: '☕' });
  const [promoCodes, setPromoCodes] = useState([]);
  const [orderStatuses, setOrderStatuses] = useState({});
  const [lookupPhone, setLookupPhone] = useState('');
  const [lookupCustomer, setLookupCustomer] = useState(null);
  const [lookupOrders, setLookupOrders] = useState([]);
  const [lookupAI, setLookupAI] = useState(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [allCustomers, setAllCustomers] = useState([]);
  const [selectedBills, setSelectedBills] = useState([]);
  const [expandedBillId, setExpandedBillId] = useState(null);
  const [selectedPromos, setSelectedPromos] = useState([]);
  const [selectedMenuItems, setSelectedMenuItems] = useState([]);
  const [showDeletePassword, setShowDeletePassword] = useState(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [promoCount, setPromoCount] = useState(1);
  const [promoType, setPromoType] = useState('percent');
  const [promoValue, setPromoValue] = useState(10);
  const [promoActivationDate, setPromoActivationDate] = useState(new Date().toISOString().split('T')[0]);
  const [promoExpiryDate, setPromoExpiryDate] = useState(new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]);
  const [promoUsageLimit, setPromoUsageLimit] = useState(1);
  const [csvStartDate, setCsvStartDate] = useState(getISTDateStr());
  const [csvEndDate, setCsvEndDate] = useState(getISTDateStr());
  const [csvPhone, setCsvPhone] = useState('');
  
  // Marketing - password protected
  const [marketingUnlocked, setMarketingUnlocked] = useState(false);
  const [marketingPassword, setMarketingPassword] = useState('');
  
  // Public Menu - customer view state
  const [publicMenuItems, setPublicMenuItems] = useState([]);
  const [heroBanner, setHeroBanner] = useState(localStorage.getItem('heroBanner') || '');
  const [dailyOffer, setDailyOffer] = useState(localStorage.getItem('dailyOffer') || 'Special Offer - Ask at Counter!');
  const [dailyOfferImage, setDailyOfferImage] = useState(localStorage.getItem('dailyOfferImage') || '');
  
  // Customer order from public menu
  const [customerMenuOrder, setCustomerMenuOrder] = useState([]);
  const [customerMenuPhone, setCustomerMenuPhone] = useState('');
  const [customerMenuName, setCustomerMenuName] = useState('');
  const [inventory, setInventory] = useState(defaultInventory);
  const [menuSOPs, setMenuSOPs] = useState(defaultSOPs);
  const [newInventoryItem, setNewInventoryItem] = useState({ name: '', quantity: '', unit: 'g', threshold: '' });
  const [editingSOP, setEditingSOP] = useState(null);
  const [sopEditing, setSopEditing] = useState([]);
  const [editingInventoryItem, setEditingInventoryItem] = useState(null);
  const [expenses, setExpenses] = useState([]);
  const [newExpense, setNewExpense] = useState({ description: '', amount: '', category: 'General', paidBy: 'cash' });
  const [summaryDate, setSummaryDate] = useState(getISTDateStr());
  const [syncStatus, setSyncStatus] = useState('connected'); // connected, syncing, offline
  const [selectedTable, setSelectedTable] = useState(null);
  const [newMenuOrders, setNewMenuOrders] = useState([]);
  const knownOrderIdsRef = useRef(null);
  const [tableStatus, setTableStatus] = useState({});
  const [featuredItems, setFeaturedItems] = useState(() => { try { return JSON.parse(localStorage.getItem('featuredItems') || '[]'); } catch(e) { return []; } });
  const [reelItems, setReelItems] = useState(() => { try { return JSON.parse(localStorage.getItem('reelItems') || '[]'); } catch(e) { return []; } }); // [{itemId, videoUrl}] max 3
  const [customCategories, setCustomCategories] = useState(() => { try { return JSON.parse(localStorage.getItem('customCategories') || '[]'); } catch(e) { return []; } });
  const [newCategoryInput, setNewCategoryInput] = useState('');
  const [lockedTable, setLockedTable] = useState(null); // set from QR URL ?table=X, never changed by customer
  const [activeTableSession, setActiveTableSession] = useState(null); // existing orders on locked table
  const [staffMode, setStaffMode] = useState(true);
  const [managerPinInput, setManagerPinInput] = useState('');
  const [showManagerPinDialog, setShowManagerPinDialog] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [managerGate, setManagerGate] = useState(null); // { reason, resolve } while staff wait for the manager's password
  const [discountUnlocked, setDiscountUnlocked] = useState(false);
  const [cloudAccount, setCloudAccount] = useState(undefined); // undefined = checking, null = not signed in
  const [viewModeOverride, setViewModeOverride] = useState(() => localStorage.getItem('kaapfi_viewMode') || 'auto');
  const [windowMobile, setWindowMobile] = useState(() => window.innerWidth <= 768);
  const isMobile = viewModeOverride === 'auto' ? windowMobile : viewModeOverride === 'mobile';
  const [showMobileCart, setShowMobileCart] = useState(false);
  useEffect(() => {
    const onResize = () => setWindowMobile(window.innerWidth <= 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // New version check. The POS never reloads by itself (that could interrupt billing): it shows an Update button
  // with the new version's name. The customer QR menu has no one to press a button, so it still reloads itself.
  const [updateAvailable, setUpdateAvailable] = useState(null);
  const [updateSnoozeUntil, setUpdateSnoozeUntil] = useState(0);
  const [, setClockTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setClockTick(x => x + 1), 60000); return () => clearInterval(t); }, []); // re-check the snooze each minute
  useEffect(() => {
    const checkVersion = async () => {
      try {
        const latest = await (await fetch('/version.json?t=' + Date.now(), { cache: 'no-store' })).json();
        if (!latest.builtAt || latest.builtAt === buildInfo.builtAt) return;
        if (IS_PUBLIC_MENU) window.location.reload();
        else setUpdateAvailable(latest);
      } catch (e) {}
    };
    checkVersion();
    const versionCheck = setInterval(checkVersion, 5 * 60000);
    window.addEventListener('online', checkVersion);
    return () => { clearInterval(versionCheck); window.removeEventListener('online', checkVersion); };
  }, []);
  const setViewMode = (mode) => { setViewModeOverride(mode); localStorage.setItem('kaapfi_viewMode', mode); };
  const [cashCalcInput, setCashCalcInput] = useState('');
  const [cashCalcBill, setCashCalcBill] = useState('');
  const [showContactExport, setShowContactExport] = useState(false);
  const [contactExportPass, setContactExportPass] = useState('');
  const [menuItemImages, setMenuItemImages] = useState({});
  const [upsellItems, setUpsellItems] = useState([]);
  const [showUpsellPopup, setShowUpsellPopup] = useState(false);
  const [upsellOffers, setUpsellOffers] = useState([]);
  const [upsellSettings, setUpsellSettings] = useState({ cartThreshold: 200, maxItems: 3, showCountdown: true, countdownSeconds: 30 });
  const [upsellCountdown, setUpsellCountdown] = useState(null);
  const [newUpsellItem, setNewUpsellItem] = useState({ name: '', discountPrice: '', originalPrice: '', category: '', tags: '', marginScore: 60, popularityScore: 50, priority: 5, isActive: true });
  const upsellShownRef = useRef(false);
  const upsellDismissCount = useRef(0);
  const upsellSessionId = useRef(`sess_${Date.now()}`);
  const [showCartView, setShowCartView] = useState(false);
  const [viewBillOrder, setViewBillOrder] = useState(null);
  const [editingOrderId, setEditingOrderId] = useState(null);
  const [editingOrderItems, setEditingOrderItems] = useState([]);
  const [editSearch, setEditSearch] = useState('');
  const [billsFilter, setBillsFilter] = useState('today');
  const [billsPayMethod, setBillsPayMethod] = useState({}); // { [orderId]: 'cash'|'upi'|'credit' }
  const [kotDailyCounter, setKotDailyCounter] = useState(0);
  const [specialInstructions, setSpecialInstructions] = useState('');
  const [kitchenAlertActive, setKitchenAlertActive] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [waitingQueue, setWaitingQueue] = useState([]); // [{id, tokenNum, name, joinedAt}]
  const [brainLog, setBrainLog] = useState(() => { try { return JSON.parse(localStorage.getItem('kaapfi_brainLog') || '[]'); } catch(e) { return []; } });
  const [brainStatus, setBrainStatus] = useState('idle'); // idle | running | fixed | alert
  const [lastBrainRun, setLastBrainRun] = useState(null);
  const [dayKey, setDayKey] = useState(() => new Date().toDateString());
  // 'checking' | 'needed' | 'done' — the customer QR menu needs no setup
  const [setupState, setSetupState] = useState(IS_PUBLIC_MENU ? 'done' : 'checking');
  const setupReady = setupState === 'done';
  const todaySpecial = useTodaySpecial(setupReady && !IS_PUBLIC_MENU);
  const [ownerMode, setOwnerMode] = useState(() => !IS_PUBLIC_MENU && localStorage.getItem('kaapfi_deviceRole') === 'owner');
  const [reportSync, setReportSync] = useState({ busy: false, last: null, uploads: {} });
  const [folderBackup, setFolderBackup] = useState({ state: 'checking', last: null });
  // ── DataGuard state ──────────────────────────────────────────────────
  const [systemHealth, setSystemHealth] = useState({ status: 'healthy', menuCount: 0, lastCheck: null, lastBackup: null, incidentCount: 0 });
  const [recentIncidents, setRecentIncidents] = useState([]);
  const [showHealthPanel, setShowHealthPanel] = useState(false);
  const isRecoveringRef = useRef(false);
  const lastMenuBackupRef = useRef(null);
  const syncStatusRef = useRef('connected');
  const tableCountRef = useRef(10);
  const activeTablesRef = useRef(new Set()); // tables that have an open order today

  // ── Direct thermal printer (USB Serial + Bluetooth / ESC-POS) ─────────────
  const serialPortRef = useRef(null);
  const [printerConnected, setPrinterConnected] = useState(false);
  const btCharRef = useRef(null);
  const [btConnected, setBtConnected] = useState(false);
  const [btDeviceName, setBtDeviceName] = useState('');

  // Common BLE service UUIDs used by 80mm thermal printers
  const BT_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb', // generic thermal
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // common Chinese 80mm printers
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART (NUS)
    '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip RN42
    '0000ff00-0000-1000-8000-00805f9b34fb', // generic ff00
    '000000ff-0000-1000-8000-00805f9b34fb', // alternative
  ];

  const connectBluetooth = async () => {
    if (!navigator.bluetooth) {
      alert('Bluetooth printing needs Chrome on Android or desktop.\n(Enable chrome://flags/#enable-experimental-web-platform-features on older Chrome)');
      return;
    }
    try {
      const device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BT_SERVICES,
      });
      if (!(await attachBluetooth(device))) alert('Could not find a writable port on this printer.\nMake sure it is a Bluetooth thermal printer.');
    } catch(e) {
      if (e.name !== 'NotFoundError') alert('Bluetooth error: ' + e.message);
    }
  };

  const attachBluetooth = async (device) => {
      const server = await device.gatt.connect();
      // Find the first writable characteristic across all services
      let writeChar = null;
      const services = await server.getPrimaryServices();
      for (const svc of services) {
        try {
          const chars = await svc.getCharacteristics();
          for (const c of chars) {
            if (c.properties.write || c.properties.writeWithoutResponse) {
              writeChar = c; break;
            }
          }
        } catch(e) {}
        if (writeChar) break;
      }
      if (!writeChar) return false;
      btCharRef.current = writeChar;
      setBtConnected(true);
      setBtDeviceName(device.name || 'Bluetooth Printer');
      device.addEventListener('gattserverdisconnected', () => {
        btCharRef.current = null; setBtConnected(false); setBtDeviceName('');
      });
      return true;
  };

  // A reload drops the printer connection, and printing then falls back to the browser's print preview.
  // Reconnect to the printer that was allowed before, without asking again, where the browser permits it.
  useEffect(() => {
    if (IS_PUBLIC_MENU) return;
    (async () => {
      try {
        const ports = navigator.serial && navigator.serial.getPorts ? await navigator.serial.getPorts() : [];
        if (ports[0]) { await ports[0].open({ baudRate: 9600 }); serialPortRef.current = ports[0]; setPrinterConnected(true); return; }
      } catch (e) {}
      try {
        const devices = navigator.bluetooth && navigator.bluetooth.getDevices ? await navigator.bluetooth.getDevices() : [];
        if (devices[0]) await attachBluetooth(devices[0]);
      } catch (e) {}
    })();
  }, []); // eslint-disable-line

  const sendViaBluetooth = async (bytes) => {
    const char = btCharRef.current;
    if (!char) return false;
    try {
      const CHUNK = 100; // safe BLE chunk size for all printers
      for (let i = 0; i < bytes.length; i += CHUNK) {
        const chunk = bytes.slice(i, i + CHUNK);
        if (char.properties.writeWithoutResponse) await char.writeValueWithoutResponse(chunk);
        else await char.writeValue(chunk);
        if (i + CHUNK < bytes.length) await new Promise(r => setTimeout(r, 30));
      }
      return true;
    } catch(e) { btCharRef.current = null; setBtConnected(false); return false; }
  };

  const connectPrinter = async () => {
    if (!navigator.serial) {
      alert('Direct USB printing requires Chrome on desktop.\n\nFor mobile phones, use the Bluetooth option above.');
      return;
    }
    try {
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: 9600 });
      serialPortRef.current = port;
      setPrinterConnected(true);
    } catch(e) {
      if (e.name !== 'NotFoundError') alert('Printer connection failed: ' + e.message);
    }
  };

  const sendToPrinter = async (bytes) => {
    const port = serialPortRef.current;
    if (!port || !port.writable) return false;
    try {
      const writer = port.writable.getWriter();
      await writer.write(bytes);
      writer.releaseLock();
      return true;
    } catch(e) { return false; }
  };

  const sendToAnyPrinter = async (bytes) => {
    if (btConnected) return await sendViaBluetooth(bytes);
    if (printerConnected) return await sendToPrinter(bytes);
    return false;
  };

  // ESC/POS builder — safe commands only, no garbage risk
  // large:true = GS ! double-height (GS is 0x1D, non-printable, safe on all printers)
  const buildPrintBytes = (lines) => {
    const ESC = 0x1B, GS = 0x1D, LF = 0x0A;
    const bytes = [];
    const txt = (s) => {
      const safe = String(s).replace(/₹/g, 'Rs').replace(/[^\x20-\x7E]/g, '?');
      for (let i = 0; i < safe.length; i++) bytes.push(safe.charCodeAt(i));
      bytes.push(LF);
    };
    bytes.push(ESC, 0x40); // ESC @ = init
    for (const l of lines) {
      if (l.divider) { bytes.push(ESC, 0x61, 0x00); txt('--------------------------------'); continue; }
      bytes.push(ESC, 0x61, l.center ? 0x01 : 0x00); // align
      if (l.bold)  bytes.push(ESC, 0x45, 0x01);       // bold on
      if (l.large) bytes.push(GS,  0x21, 0x10);        // double height (safe: GS is non-printable)
      txt(l.text || '');
      if (l.large) bytes.push(GS,  0x21, 0x00);        // reset size
      if (l.bold)  bytes.push(ESC, 0x45, 0x00);        // bold off
    }
    bytes.push(LF, LF, LF);
    bytes.push(GS, 0x56, 0x42, 0x00); // GS V B 0 = full cut
    return new Uint8Array(bytes);
  };

  // LOGIN CHECK — waits until this device's one-time setup is finished
  useEffect(() => {
    if (!setupReady) return;
    const loggedIn = localStorage.getItem('kaapfi_loggedIn');
    if (loggedIn === 'manager' || loggedIn === 'true') { setIsLoggedIn(true); setStaffMode(false); }
    else if (loggedIn === 'staff') { setIsLoggedIn(true); setStaffMode(true); }
    
    // Check if this is the dedicated menu hostname OR URL param
    const urlParams = new URLSearchParams(window.location.search);
    const tabParam = urlParams.get('tab');
    const h = window.location.hostname;
    const isMenuHost = h === 'menukaapfi.vercel.app' || h === 'menu-kaapfi.vercel.app' || h === 'kaapfi-menu.vercel.app';
    if (tabParam === 'publicmenu' || isMenuHost) {
      setActiveTab('publicmenu');
      setIsPublicMenuMode(true);
      const tableParam = urlParams.get('table');
      if (tableParam) {
        const t = tableParam === 'TA' ? 'T/A' : parseInt(tableParam);
        setSelectedTable(t);
        setLockedTable(t); // LOCK — customer cannot change this
      }
    }
  }, [setupReady]); // eslint-disable-line

  // REAL-TIME SYNC — Firebase onSnapshot listeners. No polling, no delay.
  // Data arrives instantly when anything changes in Firebase.
  useEffect(() => {
    if (!isLoggedIn) return;

    setSyncStatus('syncing');

    // ── Menu images from localStorage ──────────────────────────────────────
    try {
      const stored = JSON.parse(localStorage.getItem('menuItemImages') || '{}');
      setMenuItemImages(stored);
    } catch (e) {}

    const todayISO = () => { const d = new Date(); d.setHours(0,0,0,0); return d.toISOString(); };

    // ── ORDERS: real-time listener — fires instantly on any order change ───
    const ordersQuery = query(collection(db, 'orders'), where('timestamp', '>=', todayISO()));
    const unsubOrders = onSnapshot(ordersQuery, { includeMetadataChanges: true },
      (snap) => {
        const todayOrders = [];
        snap.forEach(d => todayOrders.push({ id: d.id, ...d.data(), firebaseDocId: d.id }));
        todayOrders.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
        ordersLoadedRef.current = true;
        setOrders(prev => {
          const start = todayISO();
          return [...todayOrders, ...prev.filter(o => (o.timestamp || '') < start)];
        });

        const activeTableNums = new Set(
          todayOrders.filter(o => (o.status || '') !== 'delivered' && o.tableNumber && o.tableNumber !== 'T/A' && o.tableNumber !== 'WAIT')
                     .map(o => String(o.tableNumber))
        );
        activeTablesRef.current = activeTableNums;
        setTableStatus(prev => {
          const next = { ...prev };
          for (let n = 1; n <= (tableCountRef.current || 10); n++) {
            next[n] = activeTableNums.has(String(n)) ? (prev[n] === 'available' ? 'occupied' : prev[n]) : 'available';
          }
          return next;
        });

        setSyncStatus(!snap.metadata.fromCache ? 'connected' : navigator.onLine ? 'syncing' : 'offline');
        try { localStorage.setItem('kaapfi_ordersCache', JSON.stringify({ orders: todayOrders, at: Date.now() })); } catch (e) {}
      },
      (err) => {
        console.error('[Sync] Orders listener error:', err);
        setSyncStatus('offline');
        try {
          const cache = JSON.parse(localStorage.getItem('kaapfi_ordersCache') || 'null');
          if (cache && Array.isArray(cache.orders) && cache.orders.length > 0) setOrders(cache.orders);
        } catch (ce) {}
      }
    );

    // ── MENU: real-time listener ──────────────────────────────────────────
    const unsubMenu = onSnapshot(doc(db, 'appData', 'menu'), (snap) => {
      if (snap.exists()) {
        const cloudItems = snap.data().items || [];
        if (cloudItems.length > 0) {
          setMenuItems(cloudItems); // the saved menu is the menu: a deleted item must stay deleted
        } else setMenuItems(defaultMenu);
      } else setMenuItems(defaultMenu);
    }, () => {});

    // ── SETTINGS: real-time listener ─────────────────────────────────────
    const unsubSettings = onSnapshot(doc(db, 'appData', 'settings'), (snap) => {
      if (snap.exists() && snap.data().data) setSettings({ ...defaultSettings, ...snap.data().data });
    }, () => {});

    // ── INVENTORY: real-time listener ────────────────────────────────────
    const unsubInventory = onSnapshot(doc(db, 'appData', 'inventory'), (snap) => {
      if (snap.exists()) setInventory(snap.data().items?.length > 0 ? snap.data().items : defaultInventory);
      else setInventory(defaultInventory);
    }, () => {});

    // ── EXPENSES: real-time listener ──────────────────────────────────────
    const unsubExpenses = onSnapshot(doc(db, 'appData', 'expenses'), (snap) => {
      if (snap.exists() && snap.data().items) setExpenses(snap.data().items);
    }, () => {});

    // ── PROMOS: real-time listener ────────────────────────────────────────
    const unsubPromos = onSnapshot(doc(db, 'appData', 'promos'), (snap) => {
      if (snap.exists() && snap.data().items) setPromoCodes(snap.data().items);
    }, () => {});

    // ── CATEGORIES: real-time listener ────────────────────────────────────
    const defaultCats = [...new Set(defaultMenu.map(i => i.category))];
    const unsubCategories2 = onSnapshot(doc(db, 'appData', 'categories'), (snap) => {
      if (snap.exists() && snap.data().items) {
        const merged = [...new Set([...defaultCats, ...snap.data().items])];
        setCustomCategories(merged);
        localStorage.setItem('customCategories', JSON.stringify(merged));
      } else setCustomCategories(defaultCats);
    }, () => {});

    // ── KOT COUNTER: real-time listener ──────────────────────────────────
    // Read-only on purpose: a listener that writes back lets two devices overwrite each other forever.
    // The daily reset happens in getNextKOTNumber when the first order of the day is placed.
    const unsubKot = onSnapshot(doc(db, 'appData', 'kotCounter'), (snap) => {
      const d = snap.exists() ? snap.data() : null;
      setKotDailyCounter(d && d.date === getISTDateStr() ? (d.count || 0) : 0);
    }, () => {});

    // ── SOPs: real-time listener ──────────────────────────────────────────
    const unsubSops = onSnapshot(doc(db, 'appData', 'sops'), (snap) => {
      if (snap.exists() && snap.data().data) setMenuSOPs(snap.data().data);

    }, () => {});

    // ── TABLE STATUS: real-time listener ─────────────────────────────────
    const unsubTableStatus2 = onSnapshot(doc(db, 'appData', 'tableStatus'), (snap) => {
      // A saved "occupied" only counts while the table still has an open order (e.g. not after its bill was removed)
      if (snap.exists() && snap.data().data) setTableStatus(prev => {
        const next = { ...prev };
        Object.entries(snap.data().data).forEach(([n, status]) => {
          next[n] = status === 'occupied' && !activeTablesRef.current.has(String(n)) ? 'available' : status;
        });
        return next;
      });
    }, () => {});

    // ── WAITING QUEUE: real-time listener ────────────────────────────────
    const unsubWaitingQueue = onSnapshot(doc(db, 'appData', 'waitingQueue'), (snap) => {
      if (snap.exists() && snap.data().tokens) setWaitingQueue(snap.data().tokens);
    }, () => {});

    // ── UPSELL: real-time listener ────────────────────────────────────────
    const unsubUpsellAdmin = onSnapshot(doc(db, 'appData', 'upsellItems'), (snap) => {
      if (snap.exists() && snap.data().items) setUpsellItems(snap.data().items);
    }, () => {});
    const unsubUpsellSettingsAdmin = onSnapshot(doc(db, 'appData', 'upsellSettings'), (snap) => {
      if (snap.exists()) setUpsellSettings(prev => ({ ...prev, ...snap.data() }));
    }, () => {});

    return () => {
      unsubOrders(); unsubMenu(); unsubSettings(); unsubInventory();
      unsubExpenses(); unsubPromos(); unsubCategories2(); unsubKot();
      unsubSops(); unsubTableStatus2(); unsubWaitingQueue();
      unsubUpsellAdmin(); unsubUpsellSettingsAdmin();
    };
  }, [isLoggedIn, dayKey]); // eslint-disable-line

  // Re-subscribe at midnight so a device left open overnight shows the new day's orders
  useEffect(() => {
    const t = setInterval(() => setDayKey(k => { const now = new Date().toDateString(); return k === now ? k : now; }), 60000);
    return () => clearInterval(t);
  }, []);

  // One-time device setup check, and ask the browser to never evict the on-device data
  useEffect(() => {
    if (IS_PUBLIC_MENU) return;
    requestPersistence();
    getSetup().then(async (s) => {
      if (s && s.done) { await repairPlaceholderMenu().catch(() => {}); await runMenuChanges(); }
      setSetupState(s && s.done ? 'done' : 'needed');
    }).catch(() => setSetupState('needed'));
  }, []);

  // Summary tab on a past date: read that day's orders from the device. The main `orders` list stays today-only
  // because the kitchen, tables and alerts all treat it as "live" orders.
  const [historyVersion, setHistoryVersion] = useState(0);
  const [pastDayOrders, setPastDayOrders] = useState([]);
  useEffect(() => {
    if (IS_PUBLIC_MENU || !isLoggedIn || summaryDate === getISTDateStr()) { setPastDayOrders([]); return; }
    const from = new Date(new Date(summaryDate + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const to = new Date(new Date(summaryDate + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    let current = true;
    getDocs(query(collection(db, 'orders'), where('timestamp', '>=', from))).then(snap => {
      const list = [];
      snap.forEach(d => { const o = { id: d.id, ...d.data(), firebaseDocId: d.id }; if ((o.timestamp || '') < to) list.push(o); });
      if (current) setPastDayOrders(list);
    }).catch(() => {});
    return () => { current = false; };
  }, [isLoggedIn, summaryDate, historyVersion]);

  // The only cloud traffic the POS makes: today's figures at 2, 5, 8 and 10:30 PM, and a one-time download of past history
  const runReportSync = React.useCallback(async (force = false) => {
    setReportSync(p => ({ ...p, busy: true }));
    const last = await syncReports({ force });
    const uploads = await getUploadStatus().catch(() => ({}));
    setReportSync({ busy: false, last, uploads });
    return last;
  }, []);
  useEffect(() => {
    if (IS_PUBLIC_MENU || ownerMode || !setupReady) return;
    const tick = () => {
      importHistory().then(done => { if (done) setHistoryVersion(v => v + 1); }).catch(() => {});
      repairReports().catch(() => {});
      runReportSync();
    };
    tick();
    const t = setInterval(tick, 5 * 60000);
    window.addEventListener('online', tick);
    return () => { clearInterval(t); window.removeEventListener('online', tick); };
  }, [setupReady, ownerMode, runReportSync]);

  // Automatic backup to a folder on the computer (survives uninstalling the app)
  const refreshFolderBackup = React.useCallback(async () => {
    setFolderBackup({ state: await backupState().catch(() => 'none'), last: lastBackupAt() });
  }, []);
  useEffect(() => {
    if (IS_PUBLIC_MENU || ownerMode || !setupReady) return;
    refreshFolderBackup();
    return startAutoBackup(refreshFolderBackup);
  }, [setupReady, ownerMode, refreshFolderBackup]);
  const turnOnFolderBackup = async () => {
    try {
      if (folderBackup.state === 'needs-permission') { // browser needs a click to re-allow the same folder
        if (!(await regrantBackupPermission())) alert('Backup was not allowed. Tap again and choose "Allow".');
      } else {
        const name = await chooseBackupFolder();
        alert(`✅ Automatic backup is on.\n\nEverything is now saved to the folder "${name}" within a minute of every change. If the app is ever uninstalled, reinstall it and choose "Restore from backup folder".`);
      }
    } catch (e) { if (e.name !== 'AbortError') alert('❌ Could not set up the backup folder: ' + (e.message || e)); }
    refreshFolderBackup();
  };

  useEffect(() => {
    if (IS_PUBLIC_MENU) return;
    cloudUser().then(u => setCloudAccount(u || null)).catch(() => setCloudAccount(null));
  }, []);

  // PUBLIC MENU MODE - real-time Firebase listeners (no login needed)
  useEffect(() => {
    if (!isPublicMenuMode) return;
    const unsubMenu = onSnapshot(doc(db, "appData", "menu"), (snap) => {
      if (snap.exists()) setMenuItems(snap.data().items || defaultMenu);
    });
    const unsubSettings = onSnapshot(doc(db, "appData", "settings"), (snap) => {
      if (snap.exists()) setSettings(s => ({ ...s, ...snap.data().data }));
    });
    const unsubTableStatus = onSnapshot(doc(db, "appData", "tableStatus"), (snap) => {
      if (snap.exists()) setTableStatus(snap.data().data || { 1: 'available', 2: 'available', 3: 'available', 4: 'available' });
    });
    const unsubUpsell = onSnapshot(doc(db, "appData", "upsellItems"), (snap) => {
      if (snap.exists()) setUpsellItems(snap.data().items || []);
    });
    const unsubUpsellSettings = onSnapshot(doc(db, "appData", "upsellSettings"), (snap) => {
      if (snap.exists()) setUpsellSettings(prev => ({ ...prev, ...snap.data() }));
    });
    // Feature 13 + 16: Watch active session for locked table
    const urlParams2 = new URLSearchParams(window.location.search);
    const tParam = urlParams2.get('table');
    const tLocked = tParam ? (tParam === 'TA' ? 'T/A' : parseInt(tParam)) : null;
    let unsubSession = () => {};
    if (tLocked && tLocked !== 'T/A') {
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
      unsubSession = onSnapshot(query(collection(db, "orders"), where("timestamp", ">=", dayStart.toISOString())), (snap) => {
        const active = [];
        snap.forEach(d => {
          const o = d.data();
          if (String(o.tableNumber) === String(tLocked) && (o.status || '') !== 'delivered' && (o.paymentStatus || '') !== 'paid') {
            active.push({ ...o, firebaseDocId: d.id });
          }
        });
        setActiveTableSession(active.length > 0 ? active : null);
      });
    }
    return () => { unsubMenu(); unsubSettings(); unsubTableStatus(); unsubUpsell(); unsubUpsellSettings(); unsubSession(); unsubCategories(); };
  }, [isPublicMenuMode]);

  // Load customers when tab opened
  useEffect(() => {
    if (activeTab === 'customers' && isLoggedIn) loadAllCustomers();
  }, [activeTab, isLoggedIn]);

  // Auto-populate custom categories from menu if empty (also persists to Firestore)
  useEffect(() => {
    if (setupReady && customCategories.length === 0 && menuItems.length > 0) {
      const cats = [...new Set(menuItems.map(i => (i.category || '').trim()).filter(Boolean))];
      if (cats.length > 0) { setCustomCategories(cats); localStorage.setItem('customCategories', JSON.stringify(cats)); saveCategoriesToCloud(cats); }
    }
  }, [menuItems, setupReady]); // eslint-disable-line

  // Keep syncStatusRef current so health monitor reads it without re-running
  useEffect(() => { syncStatusRef.current = syncStatus; }, [syncStatus]);

  // Keep tableCountRef current and expand tableStatus when table count changes
  useEffect(() => {
    const n = settings.tableCount || 10;
    tableCountRef.current = n;
    setTableStatus(prev => {
      const next = { ...prev };
      for (let i = 1; i <= n; i++) { if (!next[i]) next[i] = 'available'; }
      return next;
    });
  }, [settings.tableCount]);

  // ── DATAGUARD: Health monitor — runs every 30s ───────────────────────
  useEffect(() => {
    if (!isLoggedIn) return;
    const runHealthCheck = async () => {
      const now = new Date().toISOString();
      const issues = [];

      // CHECK 1: Menu integrity — fewer than half the built-in items means lost data, not a trimmed menu
      const minExpected = Math.floor(defaultMenu.length * 0.5);
      if (menuItems.length < minExpected) {
        issues.push({ type: 'MENU_INTEGRITY', severity: 'critical', message: `Only ${menuItems.length} menu items (expected ${defaultMenu.length}+). Possible data loss.` });
        if (!isRecoveringRef.current) {
          isRecoveringRef.current = true;
          try {
            const backup = await restoreMenuFromBackup();
            const existingIds = new Set(backup.items.map(i => String(i.id)));
            const merged = [...backup.items];
            defaultMenu.forEach(item => { if (!existingIds.has(String(item.id))) merged.push(item); });
            setMenuItems(merged);
            if (syncStatusRef.current === 'connected') {
              await saveMenuToCloud(merged);
              await logIncident('MENU_AUTO_RESTORED', `Auto-restored ${merged.length} menu items from backup (${backup.date})`, 'critical', { restored: merged.length, source: backup.date });
            }
          } catch (e) { console.error('[DataGuard] Auto-restore failed:', e); }
          finally { isRecoveringRef.current = false; }
        }
      }

      // CHECK 2: Take hourly backup when menu is healthy AND online
      if (menuItems.length >= minExpected && syncStatusRef.current === 'connected') {
        const nowMs = Date.now();
        if (!lastMenuBackupRef.current || nowMs - lastMenuBackupRef.current > 3600000) {
          lastMenuBackupRef.current = nowMs;
          await backupMenuSnapshot(menuItems, 'health_monitor_hourly');
        }
      }

      // CHECK 3: Stuck orders (> 60 min not delivered)
      const stuckOrders = orders.filter(o => {
        if ((o.status || '') === 'delivered' || (o.status || '') === 'ready' || (o.status || '') === 'served') return false;
        const ageMin = (Date.now() - new Date(o.timestamp || 0).getTime()) / 60000;
        return ageMin > 60;
      });
      if (stuckOrders.length > 0) {
        issues.push({ type: 'STUCK_ORDERS', severity: 'warning', message: `${stuckOrders.length} order(s) open for 60+ minutes` });
      }

      // CHECK 4: Sync status (read from ref to avoid re-running on every sync change)
      if (syncStatusRef.current === 'offline') {
        issues.push({ type: 'SYNC_OFFLINE', severity: 'critical', message: 'Firebase sync is offline — orders may not be saving' });
      }

      // CHECK 5: Offline queue — orders waiting to sync
      try {
        const qLen = JSON.parse(localStorage.getItem('kaapfi_offlineQueue') || '[]').length;
        if (qLen > 0) issues.push({ type: 'OFFLINE_QUEUE', severity: 'warning', message: `${qLen} order(s) in offline queue — will sync when online` });
      } catch (e) {}

      const status = issues.some(i => i.severity === 'critical') ? 'critical'
                   : issues.some(i => i.severity === 'warning') ? 'degraded'
                   : 'healthy';
      setSystemHealth(prev => ({
        ...prev, status, menuCount: menuItems.length,
        lastCheck: now, incidentCount: issues.length,
      }));
    };
    runHealthCheck();
    const interval = setInterval(runHealthCheck, 30000);
    return () => clearInterval(interval);
  }, [isLoggedIn, menuItems.length, orders.length]); // eslint-disable-line

  // ── AUTOBIRAIN: self-driving maintenance — runs every 3 minutes ───────
  useEffect(() => {
    if (!isLoggedIn) return;

    const addBrainEntry = (action, detail, severity = 'info') => {
      const entry = { time: new Date().toISOString(), action, detail, severity };
      setBrainLog(prev => {
        const next = [entry, ...prev].slice(0, 80);
        try { localStorage.setItem('kaapfi_brainLog', JSON.stringify(next)); } catch(e) {}
        return next;
      });
    };

    const runAutoBrain = async () => {
      setBrainStatus('running');
      setLastBrainRun(new Date().toISOString());
      let fixes = 0;

      // ── FIX 1: Auto-flush offline queue if online ──────────────────
      if (navigator.onLine) {
        const { synced, remaining } = await flushOrderQueue();
        if (synced > 0) {
          addBrainEntry('QUEUE_FLUSH', `Auto-flushed ${synced} offline order(s) — ${remaining} remaining`, 'info');
          fixes++;
        }
      }

      // ── CHECK 2: Duplicate orders (same table, within 8 min, same items count) ──
      try {
        const now = Date.now();
        const recent = orders.filter(o => now - new Date(o.timestamp||0).getTime() < 8 * 60000);
        const seen = {};
        const dupes = [];
        recent.forEach(o => {
          const key = `${o.tableNumber}|${(o.items||[]).length}`;
          if (seen[key]) dupes.push(o.id);
          else seen[key] = o.id;
        });
        if (dupes.length > 0) {
          addBrainEntry('DUPLICATE_ALERT', `Possible duplicate orders detected: IDs ${dupes.join(', ')} — same table+item count within 8 min`, 'warn');
        }
      } catch(e) {}

      // ── CHECK 3: Stuck orders (45+ min, not delivered or paid) ──────
      try {
        const stuck45 = orders.filter(o => {
          const paid = (o.paymentStatus||'') === 'paid';
          const done = ['delivered','served','ready'].includes(o.status||'');
          if (paid || done) return false;
          return (Date.now() - new Date(o.timestamp||0).getTime()) > 45 * 60000;
        });
        if (stuck45.length > 0) {
          stuck45.forEach(o => {
            const ageMin = Math.round((Date.now() - new Date(o.timestamp||0).getTime()) / 60000);
            addBrainEntry('STUCK_ORDER', `Order #${o.kotNumber||o.id} on ${o.tableNumber} is ${ageMin} min old with no payment`, 'warn');
          });
        }
      } catch(e) {}

      // ── CHECK 4: Orders with missing KOT numbers ──────────────────
      try {
        const missingKot = orders.filter(o => !o.kotNumber && (o.paymentStatus||'') !== 'paid');
        if (missingKot.length > 0) {
          addBrainEntry('MISSING_KOT', `${missingKot.length} active order(s) missing KOT number — may cause print errors`, 'warn');
        }
      } catch(e) {}

      // ── CHECK 5: Device storage ───────────────────────────────────
      try {
        const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
        if (est && est.quota && est.usage / est.quota > 0.8) {
          addBrainEntry('STORAGE_LOW', `Device storage for the app is ${Math.round(est.usage / est.quota * 100)}% full — download a backup and free up space`, 'critical');
        }
      } catch(e) {}

      // ── CHECK 6: WaitingQueue stale slots (older than 2 hours) ────
      try {
        const staleWait = waitingQueue.filter(w => w && (Date.now() - new Date(w.joinedAt||0).getTime()) > 2 * 3600000);
        if (staleWait.length > 0) {
          addBrainEntry('WAITING_STALE', `${staleWait.length} waiting token(s) sitting for 2+ hours — consider seating or removing`, 'warn');
        }
      } catch(e) {}

      setBrainStatus(fixes > 0 ? 'fixed' : 'idle');
      setTimeout(() => setBrainStatus('idle'), 8000);
    };

    runAutoBrain();
    const brainInterval = setInterval(runAutoBrain, 3 * 60000);
    return () => clearInterval(brainInterval);
  }, [isLoggedIn, orders.length, waitingQueue.length]); // eslint-disable-line

  // ── OFFLINE QUEUE: flush queued orders when internet returns ─────────
  const [queueCount, setQueueCount] = React.useState(0);
  const flushOfflineQueue = React.useCallback(async () => {
    const { synced, remaining } = await flushOrderQueue();
    setQueueCount(remaining);
    if (synced > 0) console.log(`[OfflineQueue] Synced ${synced} queued order(s) to Firebase`);
  }, []);

  useEffect(() => {
    // Seed queue count on load
    try { setQueueCount(JSON.parse(localStorage.getItem('kaapfi_offlineQueue') || '[]').length); } catch (e) {}
    // Flush when browser comes back online
    const onOnline = () => { if (IS_PUBLIC_MENU) setSyncStatus('syncing'); flushOfflineQueue(); };
    const onOffline = () => { if (IS_PUBLIC_MENU) setSyncStatus('offline'); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    // Drains any orders an older version of the app left in its queue
    const qi = setInterval(() => { if (!IS_PUBLIC_MENU || navigator.onLine) flushOfflineQueue(); }, 60000);
    return () => { window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); clearInterval(qi); };
  }, [flushOfflineQueue]); // eslint-disable-line

  // ── DATAGUARD: Incidents real-time listener ───────────────────────────
  useEffect(() => {
    if (!isLoggedIn) return;
    try {
      // No orderBy — avoids requiring a Firestore composite index
      const unsubIncidents = onSnapshot(
        collection(db, "incidents"),
        (snap) => {
          const inc = [];
          snap.forEach(d => inc.push({ id: d.id, ...d.data() }));
          // Sort client-side (newest first) to avoid index requirement
          inc.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
          setRecentIncidents(inc.slice(0, 30));
        },
        () => {} // silently ignore errors
      );
      return () => unsubIncidents();
    } catch (e) {}
  }, [isLoggedIn]);

  // Housekeeping: hourly menu snapshots older than a week are thinned out (the daily snapshot for each day is kept forever).
  useEffect(() => {
    if (!isLoggedIn) return;
    for (let d = 8; d <= 30; d++) {
      const date = new Date(Date.now() - d * 86400000).toISOString().split('T')[0];
      for (let h = 0; h < 24; h++) deleteDoc(doc(db, "backups", `menu_${date}_h${h}`)).catch(() => {});
    }
  }, [isLoggedIn]); // eslint-disable-line

  // Removed bills (archive)
  const [deletedOrders, setDeletedOrders] = useState([]);
  useEffect(() => {
    if (IS_PUBLIC_MENU || !isLoggedIn) return;
    return onSnapshot(collection(db, "deletedOrders"), (snap) => {
      const list = [];
      snap.forEach(d => list.push({ ...d.data(), firebaseDocId: d.id }));
      list.sort((x, y) => ((x.deletedAt || '') < (y.deletedAt || '') ? 1 : -1));
      setDeletedOrders(list);
    }, () => {});
  }, [isLoggedIn]);

  // Countdown ticker for upsell popup
  useEffect(() => {
    if (upsellCountdown === null || upsellCountdown <= 0) {
      if (upsellCountdown === 0) { setShowUpsellPopup(false); upsellDismissCount.current += 1; setUpsellCountdown(null); }
      return;
    }
    const t = setTimeout(() => setUpsellCountdown(c => c - 1), 1000);
    return () => clearTimeout(t);
  }, [upsellCountdown]);

  // Detect new public-menu orders and show notification
  useEffect(() => {
    const pending = orders.filter(o => o.source === 'public_menu' && o.status === 'pending_acceptance');
    if (knownOrderIdsRef.current === null) {
      knownOrderIdsRef.current = new Set(pending.map(o => String(o.id)));
      return;
    }
    const truly_new = pending.filter(o => !knownOrderIdsRef.current.has(String(o.id)));
    if (truly_new.length > 0) {
      setNewMenuOrders(prev => {
        const existingIds = new Set(prev.map(o => String(o.id)));
        return [...prev, ...truly_new.filter(o => !existingIds.has(String(o.id)))];
      });
      truly_new.forEach(o => knownOrderIdsRef.current.add(String(o.id)));
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        [0, 150, 300].forEach(delay => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.frequency.value = 880;
          gain.gain.setValueAtTime(0.3, ctx.currentTime + delay / 1000);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delay / 1000 + 0.2);
          osc.start(ctx.currentTime + delay / 1000);
          osc.stop(ctx.currentTime + delay / 1000 + 0.2);
        });
      } catch (e) {}
    }
  }, [orders]);

  const playKOTSound = () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const playBeep = (freq, start, dur) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.frequency.value = freq;
        o.type = 'sine';
        g.gain.setValueAtTime(0.3, ctx.currentTime + start);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
        o.start(ctx.currentTime + start);
        o.stop(ctx.currentTime + start + dur + 0.01);
      };
      playBeep(880, 0, 0.12);
      playBeep(1100, 0.15, 0.12);
      playBeep(880, 0.30, 0.18);
    } catch(e) {}
  };

  // Kitchen alert — play sound + auto-print KOT when new orders arrive
  const prevOrderCountRef = useRef(0);
  const autoPrintedRef = useRef(null); // null = not yet seeded (initial load)
  const ordersLoadedRef = useRef(false);
  useEffect(() => {
    const activeOrders = orders.filter(o => o.status === 'new' || o.status === 'in_progress' || (!o.status && o.paymentStatus === 'pending'));
    const activeCount = activeOrders.length;

    if (!ordersLoadedRef.current) return; // today's orders have not been read from the device yet
    if (autoPrintedRef.current === null) {
      // Seed on first load — don't auto-print orders that already exist
      autoPrintedRef.current = new Set(activeOrders.map(o => o.id));
    } else {
      // Wait for the KOT number (it is assigned a moment after the order is saved) so the slip never prints "KOT #—"
      const newOrders = activeOrders.filter(o => !autoPrintedRef.current.has(o.id) && o.kotNumber != null);
      newOrders.forEach(o => autoPrintedRef.current.add(o.id));
      if (newOrders.length > 0) {
        if (activeTab !== 'kitchen') { setKitchenAlertActive(true); }
        playKOTSound();
        if (settings.autoPrintKOT) { newOrders.forEach(o => printKOT(o)); }
      }
    }
    prevOrderCountRef.current = activeCount;
  }, [orders]); // eslint-disable-line

  const handleLogin = async (role = 'manager') => {
    if (role === 'manager') {
      const result = await checkManagerPassword(loginInput);
      if (result !== 'wrong') {
        setIsLoggedIn(true); setStaffMode(false);
        localStorage.setItem('kaapfi_loggedIn', 'manager');
        setLoginError(''); setLoginInput('');
        if (result === 'ok-must-change') setMustChangePassword(true);
      } else { setLoginError('❌ Wrong manager password'); }
    } else {
      const pin = settings.staffPin || '1234';
      if (loginInput === pin) {
        setIsLoggedIn(true); setStaffMode(true);
        localStorage.setItem('kaapfi_loggedIn', 'staff');
        setLoginError(''); setLoginInput('');
      } else { setLoginError('❌ Wrong staff PIN'); }
    }
  };
  // A discount approval covers one order only: emptying the cart (paying, switching table) locks it again
  useEffect(() => {
    if (currentOrder.length === 0) { setDiscountUnlocked(false); setManualDiscountValue(0); }
  }, [currentOrder.length]);

  // In staff mode, money-changing actions need the manager's password typed on the spot.
  const requireManager = (reason) => staffMode ? new Promise(resolve => setManagerGate({ reason, resolve })) : Promise.resolve(true);
  const actor = () => (staffMode ? 'staff, approved by manager' : 'manager');

  const unlockManager = async () => {
    const result = await checkManagerPassword(managerPinInput);
    setManagerPinInput('');
    if (result === 'wrong') { alert('Wrong password'); return; }
    setStaffMode(false); setShowManagerPinDialog(false);
    if (result === 'ok-must-change') setMustChangePassword(true);
  };
  const handleLogout = () => { setIsLoggedIn(false); localStorage.removeItem('kaapfi_loggedIn'); setCurrentOrder([]); };

  // Manual refresh - forces fresh data from Firebase
  const forceRefresh = () => {
    // Simply reload the page — cleanest way to re-establish all Firebase listeners
    window.location.reload();
  };

  const loadAllCustomers = async () => { const customers = await getAllCustomers(); setAllCustomers(customers); };

  const performLookup = async () => {
    if (lookupPhone.length < 10) { alert('Enter 10-digit phone'); return; }
    setLookupLoading(true);
    const c = await getCustomer(lookupPhone);
    setLookupCustomer(c);
    if (c) { const co = await getCustomerOrders(lookupPhone); setLookupOrders(co); setLookupAI(getAIRecommendation(co, menuItems)); }
    else { setLookupOrders([]); setLookupAI(null); }
    setLookupLoading(false);
  };

  const handlePhoneChange = async (phone) => {
    setCustomerPhone(phone);
    if (phone.length >= 10) {
      const c = await getCustomer(phone);
      setCustomerData(c);
      if (c) { setCustomerName(c.name || ''); const co = await getCustomerOrders(phone); setCustomerOrders(co); }
      else { setCustomerOrders([]); }
    } else { setCustomerData(null); setCustomerOrders([]); }
  };

  const checkStockAvailability = (orderItems) => {
    const requiredStock = {};
    orderItems.forEach(item => {
      const sop = menuSOPs[item.name] || [];
      sop.forEach(ing => { requiredStock[ing.ingredient] = (requiredStock[ing.ingredient] || 0) + (ing.quantity * item.quantity); });
    });
    const insufficient = [];
    Object.entries(requiredStock).forEach(([ingName, needed]) => {
      const inv = inventory.find(i => i.name === ingName);
      if (inv && inv.quantity < needed) insufficient.push({ ingredient: ingName, needed, available: inv.quantity, unit: inv.unit });
    });
    return { sufficient: insufficient.length === 0, insufficient, requiredStock };
  };

  const deductInventory = async (orderItems) => {
    const newInventory = [...inventory];
    orderItems.forEach(item => {
      const sop = menuSOPs[item.name] || [];
      sop.forEach(ing => {
        const invIndex = newInventory.findIndex(i => i.name === ing.ingredient);
        if (invIndex !== -1) newInventory[invIndex] = { ...newInventory[invIndex], quantity: Math.max(0, newInventory[invIndex].quantity - (ing.quantity * item.quantity)) };
      });
    });
    await saveInventoryToCloud(newInventory);
  };

  const [variantPick, setVariantPick] = useState(null); // { name, options: [{ label, price, nonVeg, add }] } waiting for a choice
  const addToOrder = (menuItem, variant) => {
    if (menuItem.groupOptions) {
      setVariantPick({ name: menuItem.name, options: menuItem.groupOptions.map(o => ({ label: o.label, price: o.item.price, nonVeg: isNonVeg(o.item), item: o.item })) });
      return;
    }
    const options = menuItem.requiresVariant ? (menuItem.variantOptions || []) : [];
    if (options.length > 0 && !variant) {
      setVariantPick({ name: menuItem.name, options: options.map(opt => ({ label: opt, price: menuItem.price, nonVeg: isNonVeg({ name: menuItem.name, variant: opt }), item: menuItem, variant: opt })) });
      return;
    }
    // Each option is its own line on the order, KOT and bill, e.g. "Chicken Chatpata Sandwich"
    const item = variant ? { ...menuItem, id: `${menuItem.id}-${variant}`, menuId: menuItem.id, name: `${variant} ${menuItem.name}`, variant } : menuItem;
    const existing = currentOrder.find(o => o.id === item.id);
    if (existing) setCurrentOrder(currentOrder.map(o => o.id === item.id ? { ...o, quantity: o.quantity + 1 } : o));
    else setCurrentOrder([...currentOrder, { ...item, quantity: 1 }]);
  };
  const removeFromOrder = (id) => setCurrentOrder(currentOrder.filter(o => o.id !== id));
  const updateQuantity = (id, qty) => { if (qty <= 0) removeFromOrder(id); else setCurrentOrder(currentOrder.map(o => o.id === id ? { ...o, quantity: qty } : o)); };

  const billItems = withParcel(currentOrder, selectedTable); // what is billed: for takeaway this includes the parcel charge
  const parcelLine = billItems.find(i => i.parcel);
  const parcelTotal = parcelLine ? parcelLine.price * parcelLine.quantity : 0;
  const subtotal = billItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
  const foodSubtotal = subtotal - parcelTotal; // discounts are on the food, never on the parcel charge
  // An unpaid open bill on the selected table: new items join it, and Complete & Paid settles all of it
  const pendingTableBill = selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT'
    ? orders.find(o => String(o.tableNumber) === String(selectedTable) && (o.status || '') !== 'delivered' && o.paymentStatus !== 'paid' && o.firebaseDocId)
    : null;
  const pendingTableBillTotal = pendingTableBill ? (pendingTableBill.items || []).reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0) : 0;
  const manualDiscount = manualDiscountType === 'flat' ? parseFloat(manualDiscountValue) || 0 : (foodSubtotal * (parseFloat(manualDiscountValue) || 0) / 100);
  const promoDiscount = appliedPromo ? (appliedPromo.discountType === 'flat' ? appliedPromo.discountValue : (foodSubtotal * appliedPromo.discountValue / 100)) : 0;
  const loyaltyRedemption = (parseInt(redeemPoints) || 0) * settings.loyaltyPointValue;
  const specialCheck = customerData ? checkSpecialLoyalty(customerData, settings) : { eligible: false };
  const specialDiscount = specialCheck.eligible ? (foodSubtotal * specialCheck.discountValue / 100) : 0;
  const totalDiscount = manualDiscount + promoDiscount + loyaltyRedemption + specialDiscount;
  const afterDiscount = Math.max(parcelTotal, subtotal - totalDiscount);
  const tax = afterDiscount * (settings.taxRate / 100);
  const total = afterDiscount + tax;

  const applyPromo = () => {
    const p = promoCodes.find(pc => pc.code === promoCode.toUpperCase());
    if (!p) { alert('❌ Invalid code'); return; }
    if (p.activationDate && new Date(p.activationDate) > new Date()) { alert(`❌ Activates on ${new Date(p.activationDate).toLocaleDateString()}`); return; }
    if (new Date(p.expiryDate) < new Date()) { alert('❌ Expired'); return; }
    if (p.usedCount >= p.usageLimit) { alert('❌ Usage limit reached'); return; }
    setAppliedPromo(p);
    alert(`✅ Applied!`);
  };

  const buildOrderObject = (paidStatus) => {
    const now = new Date();
    return {
      id: Date.now(), items: billItems, subtotal, manualDiscount, promoDiscount, loyaltyRedemption, specialDiscount, totalDiscount,
      afterDiscount, tax, total, paymentMethod,
      customerName: customerName || 'Walk-in', customerPhone: customerPhone || '',
      timestamp: now.toISOString(),
      date: getISTDateStr(),
      time: now.toLocaleTimeString(),
      displayDate: now.toLocaleDateString('en-IN'),
      status: 'new',
      startTime: Date.now(),
      tableNumber: selectedTable || null,
      paymentStatus: paidStatus,
      specialInstructions: specialInstructions || '',
      ...(totalDiscount > 0 ? { discountBy: actor() } : {}),
    };
  };

  const clearOrderForm = () => {
    setCurrentOrder([]); setCustomerName(''); setCustomerPhone(''); setCustomerData(null);
    setCustomerOrders([]); setPaymentMethod('cash'); setManualDiscountValue(0);
    setPromoCode(''); setAppliedPromo(null); setRedeemPoints(0); setDiscountUnlocked(false);
    setSelectedTable(null); setSpecialInstructions('');
  };

  // Helper: merge new items into an existing order document (for occupied tables)
  const mergeItemsIntoExistingOrder = async (existingOrder, newItems, paymentStatus) => {
    // Merge: combine existing items and new items, incrementing quantity for duplicates
    const merged = [...existingOrder.items];
    newItems.forEach(newItem => {
      const idx = merged.findIndex(m => m.name === newItem.name && m.price === newItem.price && !(m.servedQty > 0)); // a line already being served stays as it is
      if (idx >= 0) { merged[idx] = { ...merged[idx], quantity: (merged[idx].quantity || 1) + (newItem.quantity || 1) }; }
      else { merged.push({ ...newItem }); }
    });
    const newSubtotal = merged.reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0);
    const newTax = Math.round(newSubtotal * (settings.taxRate || 0) / 100);
    const newTotal = newSubtotal + newTax;
    await apiWrite('update', 'orders/' + existingOrder.firebaseDocId, {
      items: merged,
      subtotal: newSubtotal,
      tax: newTax,
      total: newTotal,
      status: 'in_progress',
      kitchenDone: false,
      paymentStatus: paymentStatus === 'paid' ? 'paid' : existingOrder.paymentStatus || 'pending',
      lastUpdated: new Date().toISOString(),
    });
    return true;
  };

  const isTodayOrder = (o) => {
    if (!o.timestamp) return false;
    const d = new Date(o.timestamp);
    const now = new Date();
    return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) === now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  };

  const completeOrder = async () => {
    if (billItems.length === 0) { alert('Add items to the order first'); return; }
    if (isSubmittingOrder) return;
    setIsSubmittingOrder(true);
    setSyncStatus('syncing');
    const itemsSnapshot = [...currentOrder];
    try {
      // Add to the table's open bill only while it is unpaid. Once a bill is paid it is closed for money:
      // anything ordered after that becomes a new, separate pending bill for the same table.
      const existingTableOrder = selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT'
        ? orders.find(o => String(o.tableNumber) === String(selectedTable) && (o.status || '') !== 'delivered' && o.paymentStatus !== 'paid' && o.firebaseDocId && isTodayOrder(o))
        : null;
      if (existingTableOrder) {
        // Merge path — still needs to await to know it succeeded
        await mergeItemsIntoExistingOrder(existingTableOrder, itemsSnapshot, 'paid');
        // Fire-and-forget background tasks
        if (customerPhone.length >= 10) saveCustomer(customerPhone, existingTableOrder);
      } else {
        // Start KOT + token counter fetch in parallel while we build the order
        const kotNumPromise = getNextKOTNumber();
        const tokenNumPromise = (selectedTable === 'T/A' || selectedTable === 'WAIT') ? getNextTokenNumber() : Promise.resolve(null);
        // Save order with a temp KOT number immediately so kitchen sees it fast
        const tempOrder = { ...buildOrderObject('paid'), kotNumber: null };
        const firebaseDocId = await saveOrderToFirebase(tempOrder);
        if (!firebaseDocId) {
          setSyncStatus('offline');
          alert('❌ Order could not be saved. Check your internet and try again.');
          return;
        }
        // Paid, but the food is still in the kitchen: the table stays occupied until the kitchen marks it delivered.
        if (selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT') {
          const u = { ...tableStatus, [selectedTable]: 'occupied' }; setTableStatus(u); saveTableStatusToCloud(u);
        }
        const billOrderForPrint = { ...tempOrder, firebaseDocId };
        clearOrderForm();
        setSyncStatus('connected');
        if (settings.autoPrintBill) { printBill(billOrderForPrint); }
        else if (window.confirm('Print bill?')) { printBill(billOrderForPrint); }
        // Background: update with real KOT number + token number
        Promise.all([kotNumPromise, tokenNumPromise]).then(([kotNum, tokenNum]) => {
          const upd = { kotNumber: kotNum };
          if (tokenNum) upd.tokenNumber = tokenNum;
          apiWrite('update', 'orders/' + firebaseDocId, upd).catch(() => {});
        });
        if (customerPhone.length >= 10) saveCustomer(customerPhone, billOrderForPrint);
        if (appliedPromo) {
          const updatedPromos = promoCodes.map(p => p.code === appliedPromo.code ? { ...p, usedCount: (p.usedCount || 0) + 1 } : p);
          savePromosToCloud(updatedPromos);
        }
        deductInventory(itemsSnapshot);
        return;
      }
      if (selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT') {
        const u = { ...tableStatus, [selectedTable]: 'occupied' }; setTableStatus(u); saveTableStatusToCloud(u);
      }
      clearOrderForm();
      setSyncStatus('connected');
      if (settings.autoPrintBill) { printBill(); }
      else if (window.confirm('Print bill?')) { printBill(); }
    } catch (e) {
      console.error('completeOrder error:', e);
      alert('❌ Something went wrong saving the order. Please try again.');
      setSyncStatus('connected');
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  const placeOrderPending = async () => {
    if (billItems.length === 0) { alert('Add items to the order first'); return; }
    if (isSubmittingOrder) return;
    setIsSubmittingOrder(true);
    setSyncStatus('syncing');
    const itemsSnapshot = [...currentOrder];
    try {
      // Add to the table's open bill only while it is unpaid. Once a bill is paid it is closed for money:
      // anything ordered after that becomes a new, separate pending bill for the same table.
      const existingTableOrder = selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT'
        ? orders.find(o => String(o.tableNumber) === String(selectedTable) && (o.status || '') !== 'delivered' && o.paymentStatus !== 'paid' && o.firebaseDocId && isTodayOrder(o))
        : null;
      if (existingTableOrder) {
        await mergeItemsIntoExistingOrder(existingTableOrder, itemsSnapshot, 'pending');
        // KOT for add-on: only the NEW items, clearly labelled so kitchen isn't confused
        printKOT({
          ...existingTableOrder,
          items: itemsSnapshot,
          kotNumber: `${existingTableOrder.kotNumber || '?'}-ADD`,
        });
      } else {
        const kotNumPromise = getNextKOTNumber();
        const tokenNumPromise = (selectedTable === 'T/A' || selectedTable === 'WAIT') ? getNextTokenNumber() : Promise.resolve(null);
        const tempOrder = { ...buildOrderObject('pending'), kotNumber: null };
        const firebaseDocId = await saveOrderToFirebase(tempOrder);
        if (!firebaseDocId) {
          setSyncStatus('offline');
          alert('❌ Order could not be saved. Check your internet and try again.');
          return;
        }
        // Order saved — kitchen sees it. Update table and clear form immediately.
        if (selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT') {
          const u = { ...tableStatus, [selectedTable]: 'occupied' }; setTableStatus(u); saveTableStatusToCloud(u);
        }
        clearOrderForm();
        setSyncStatus('connected');
        // Background tasks
        Promise.all([kotNumPromise, tokenNumPromise]).then(([kotNum, tokenNum]) => {
          const upd = { kotNumber: kotNum };
          if (tokenNum) upd.tokenNumber = tokenNum;
          apiWrite('update', 'orders/' + firebaseDocId, upd).catch(() => {});
        });
        if (appliedPromo) {
          const updatedPromos = promoCodes.map(p => p.code === appliedPromo.code ? { ...p, usedCount: (p.usedCount || 0) + 1 } : p);
          savePromosToCloud(updatedPromos);
        }
        deductInventory(itemsSnapshot);
        return;
      }
      if (selectedTable && selectedTable !== 'T/A') {
        const u = { ...tableStatus, [selectedTable]: 'occupied' }; setTableStatus(u); saveTableStatusToCloud(u);
      }
      clearOrderForm();
      setSyncStatus('connected');
    } catch (e) {
      console.error('placeOrderPending error:', e);
      alert('❌ Something went wrong saving the order. Please try again.');
      setSyncStatus('connected');
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  const bulkDeleteBills = async () => {
    if (!(await isManagerPassword(deletePassword))) { alert('❌ Wrong password!'); return; }
    if (selectedBills.length === 0) { alert('Select bills'); return; }
    for (const id of selectedBills) { const order = orders.find(o => o.id === id); if (order?.firebaseDocId) await deleteOrderFromFirebase(order.firebaseDocId); }
    setSelectedBills([]); setShowDeletePassword(null); setDeletePassword('');
    alert(`✅ ${selectedBills.length} bill(s) removed from sales. They are kept in Monitor → Removed bills and can be restored.`);
  };

  const bulkDeletePromos = async () => {
    if (!(await isManagerPassword(deletePassword))) { alert('❌ Wrong password!'); return; }
    if (selectedPromos.length === 0) { alert('Select codes'); return; }
    const filtered = promoCodes.filter((_, i) => !selectedPromos.includes(i));
    await savePromosToCloud(filtered);
    setSelectedPromos([]); setShowDeletePassword(null); setDeletePassword('');
    alert(`✅ ${selectedPromos.length} codes deleted!`);
  };

  const bulkDeleteMenu = async () => {
    if (!(await isManagerPassword(deletePassword))) { alert('❌ Wrong password!'); return; }
    if (selectedMenuItems.length === 0) { alert('Select items'); return; }
    const filtered = menuItems.filter(m => !selectedMenuItems.includes(m.id));
    // Keep a copy of every removed menu item
    for (const item of menuItems.filter(m => selectedMenuItems.includes(m.id))) {
      await addDoc(collection(db, "deletedMenuItems"), { ...item, deletedAt: new Date().toISOString() });
    }
    await saveMenuToCloud(filtered);
    setSelectedMenuItems([]); setShowDeletePassword(null); setDeletePassword('');
    alert(`✅ ${selectedMenuItems.length} items deleted!`);
  };

  const toggleBill = (id) => setSelectedBills(selectedBills.includes(id) ? selectedBills.filter(x => x !== id) : [...selectedBills, id]);
  const togglePromo = (i) => setSelectedPromos(selectedPromos.includes(i) ? selectedPromos.filter(x => x !== i) : [...selectedPromos, i]);
  const toggleMenuItem = (id) => setSelectedMenuItems(selectedMenuItems.includes(id) ? selectedMenuItems.filter(x => x !== id) : [...selectedMenuItems, id]);
  const selectAllBills = () => setSelectedBills(selectedBills.length === todayOrders.length ? [] : todayOrders.map(o => o.id));
  const selectAllPromos = () => setSelectedPromos(selectedPromos.length === promoCodes.length ? [] : promoCodes.map((_, i) => i));
  const selectAllMenu = () => setSelectedMenuItems(selectedMenuItems.length === menuItems.length ? [] : menuItems.map(m => m.id));

  const downloadSelectedBills = () => { const selected = todayOrders.filter(o => selectedBills.includes(o.id)); if (selected.length === 0) { alert('Select bills'); return; } downloadCSV(selected, `kaapfi-selected.csv`); };
  const downloadByDateRange = () => {
    const start = new Date(csvStartDate); const end = new Date(csvEndDate); end.setHours(23, 59, 59);
    const filtered = orders.filter(o => { const d = new Date(o.timestamp || o.date); return d >= start && d <= end; });
    if (filtered.length === 0) { alert('No orders in range'); return; }
    downloadCSV(filtered, `kaapfi-${csvStartDate}-to-${csvEndDate}.csv`);
  };
  const downloadByPhone = async () => {
    if (csvPhone.length < 10) { alert('Enter 10-digit phone'); return; }
    const list = await getCustomerOrders(csvPhone);
    if (list.length === 0) { alert('No orders'); return; }
    downloadCSV(list, `kaapfi-customer-${csvPhone}.csv`);
  };
  const downloadSingleBill = (order) => downloadCSV([order], `kaapfi-bill-${order.id}.csv`);
  const downloadTodayAll = () => { if (todayOrders.length === 0) { alert('No orders today'); return; } downloadCSV(todayOrders, `kaapfi-today.csv`); };

  // ── Hidden iframe print — works on phones, no popup needed ──────────────
  const printWithIframe = (html) => {
    const old = document.getElementById('kpf');
    if (old) old.remove();
    const f = document.createElement('iframe');
    f.id = 'kpf';
    f.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;border:none;';
    document.body.appendChild(f);
    const doc = f.contentDocument || f.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    setTimeout(() => {
      try { f.contentWindow.focus(); f.contentWindow.print(); } catch(e) {}
      setTimeout(() => { if (f.parentNode) f.parentNode.removeChild(f); }, 4000);
    }, 600);
  };

  const PRINT_CSS = `
    @page { size: 80mm auto; margin: 1mm 2mm; }
    html, body { margin: 0; padding: 0; width: 76mm; font-family: 'Courier New', monospace; color: #000; }
  `;

  // historicalOrder = null → print current live order; pass an order object → reprint from history
  const printBill = (historicalOrder = null) => {
    const bItems      = historicalOrder ? (historicalOrder.items || []) : billItems;
    const bSubtotal   = historicalOrder ? (historicalOrder.subtotal || bItems.reduce((s,i)=>s+(i.price||0)*(i.quantity||1),0)) : subtotal;
    const bTotal      = historicalOrder ? (historicalOrder.total || bSubtotal) : total;
    const bTax        = historicalOrder ? (historicalOrder.tax || 0) : tax;
    const bDiscount   = historicalOrder ? (historicalOrder.totalDiscount || 0) : totalDiscount;
    const bPayment    = historicalOrder ? (historicalOrder.paymentMethod || 'cash') : paymentMethod;
    const bCustName   = historicalOrder ? (historicalOrder.customerName || '') : customerName;
    const bCustPhone  = historicalOrder ? (historicalOrder.customerPhone || '') : customerPhone;
    const now         = historicalOrder ? new Date(historicalOrder.timestamp || Date.now()) : new Date();

    if (bItems.length === 0) { alert('No items'); return; }
    const billNo = `K90-${now.getFullYear().toString().slice(2)}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}-${String(todayOrders.length + 1).padStart(3,'0')}`;
    const totalItems = foodLines(bItems).reduce((sum, i) => sum + (i.quantity||1), 0);

    // Direct BT/USB path — plain text, no dialog, instant print
    if (btConnected || printerConnected) {
      const W = 32;
      const rpad = (a, b, tot) => {
        const s = `${a}${b}`;
        return s.length >= tot ? s : a + ' '.repeat(tot - a.length - String(b).length) + b;
      };
      const lines = [
        { text: settings.cafeName, center: true, bold: true },
        { text: settings.address, center: true },
        { text: settings.phone, center: true },
        { divider: true },
        { text: rpad(`Bill: ${billNo}`, '', W) },
        { text: rpad('Date:', now.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}), W) },
        { text: rpad('Time:', now.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:true}), W) },
        ...(bCustName  ? [{ text: rpad('Name:',  bCustName,  W) }] : []),
        ...(bCustPhone ? [{ text: rpad('Phone:', bCustPhone, W) }] : []),
        { divider: true },
        ...bItems.map(i => ({ text: rpad(`${i.quantity||1}x ${i.name}${vegTag(i)}`, `Rs${(i.price||0) * (i.quantity||1)}`, W) })),
        { divider: true },
        { text: rpad(`Items: ${totalItems}   Subtotal:`, `Rs${bSubtotal}`, W) },
        ...(bDiscount > 0 ? [{ text: rpad('Discount:', `-Rs${bDiscount.toFixed(0)}`, W) }] : []),
        ...(bTax > 0 ? [{ text: rpad('Tax:', `Rs${bTax.toFixed(0)}`, W) }] : []),
        { divider: true },
        { text: rpad('TOTAL:', `Rs${bTotal.toFixed(0)}`, W), bold: true },
        { divider: true },
        { text: `Payment: ${bPayment.toUpperCase()}`, center: true },
        { text: settings.tagline || '', center: true },
        { text: 'Thank you! Visit again', center: true },
        { text: 'IG: @kaapfi90s', center: true },
      ];
      sendToAnyPrinter(buildPrintBytes(lines));
      return;
    }

    // Fallback: browser print dialog (desktop or no BT)
    const itemsHTML = bItems.map(i =>
      `<tr><td style="padding:3px 0;">${i.quantity}</td><td style="padding:3px 0;">${i.name}${vegTag(i)}</td><td style="padding:3px 0;text-align:right;">₹${i.price}</td><td style="padding:3px 0;text-align:right;">₹${i.price * i.quantity}</td></tr>`
    ).join('');
    printWithIframe(`<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
      ${PRINT_CSS}
      body { font-size: 11px; }
      .hdr { text-align:center; padding:5px 0 3px; border-bottom:1px dashed #000; }
      .hdr h1 { font-family:Georgia,serif; font-size:20px; margin:0; font-weight:bold; }
      .hdr p { font-size:9px; margin:2px 0 0; }
      .info { font-size:10px; padding:3px 0; border-bottom:1px dashed #000; }
      .row { display:flex; justify-content:space-between; padding:1px 0; }
      table { width:100%; border-collapse:collapse; font-size:10px; margin:2px 0; }
      .th td { border-bottom:1px dashed #000; padding:3px 0; font-weight:bold; }
      .sub { border-top:1px dashed #000; padding-top:3px; font-size:10px; }
      .tot { border-top:2px solid #000; padding:4px 0; font-size:13px; font-weight:bold; }
      .ftr { text-align:center; border-top:1px dashed #000; padding:4px 0 2px; font-size:10px; }
    </style></head><body>
    <div class="hdr"><h1>${settings.cafeName}</h1><p>${settings.address} · ${settings.phone}</p></div>
    <div class="info">
      <div class="row"><span>Bill No:</span><span>${billNo}</span></div>
      <div class="row"><span>Date:</span><span>${now.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'})}</span></div>
      <div class="row"><span>Time:</span><span>${now.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:true})}</span></div>
      ${bCustName  ? `<div class="row"><span>Customer:</span><span>${bCustName}</span></div>` : ''}
      ${bCustPhone ? `<div class="row"><span>Phone:</span><span>${bCustPhone}</span></div>` : ''}
    </div>
    <table><tr class="th"><td>Qt</td><td>Item</td><td style="text-align:right">Rate</td><td style="text-align:right">Amt</td></tr>${itemsHTML}</table>
    <div class="sub">
      <div class="row"><span>Items: ${totalItems}</span><span>Subtotal: ₹${bSubtotal}</span></div>
      ${bDiscount > 0 ? `<div class="row"><span>Discount:</span><span>-₹${bDiscount.toFixed(0)}</span></div>` : ''}
      ${bTax > 0 ? `<div class="row"><span>Tax:</span><span>₹${bTax.toFixed(0)}</span></div>` : ''}
    </div>
    <div class="tot"><div class="row"><span>TOTAL</span><span>₹${bTotal.toFixed(0)}</span></div></div>
    <div style="text-align:center;font-size:10px;padding:2px 0;">Payment: ${bPayment.toUpperCase()}</div>
    <div class="ftr"><i>${settings.tagline}</i><br>जो है, काफी है।<br>Thank you, come again! · IG: @kaapfi90s</div>
    </body></html>`);
  };

  const printKOT = (order) => {
    const items = foodLines(order.items); // the kitchen does not need the parcel charge
    const kotNum = order.kotNumber || '—';
    const tableLabel = !order.tableNumber ? '' : order.tableNumber === 'T/A' ? (settings.takeawayLabel || 'TAKEAWAY').toUpperCase() : (settings.tableNames?.[order.tableNumber] || `TABLE ${order.tableNumber}`);
    const now = new Date(order.timestamp || Date.now());
    const timeStr = now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    const dateStr = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

    // Direct BT/USB path — plain text, no dialog, instant print
    if (btConnected || printerConnected) {
      const lines = [
        { divider: true },
        { text: settings.cafeName, center: true, bold: true },
        { text: `KOT #${kotNum}`, center: true, bold: true },
        ...(tableLabel ? [{ text: tableLabel, center: true, bold: true }] : []),
        ...(order.tokenNumber ? [{ text: `TOKEN #${order.tokenNumber}`, center: true, bold: true, large: true }] : []),
        ...(order.customerName ? [{ text: order.customerName, center: true }] : []),
        { text: `${dateStr}  ${timeStr}`, center: true },
        { divider: true },
        ...items.flatMap(i => {
          const sops = (menuSOPs[i.name] || []);
          const sopText = sops.length > 0 ? sops.map(r => `  ${r.ingredient} ${r.quantity * (i.quantity || 1)}`).join(' ') : null;
          return [
            { text: `x${i.quantity || 1}  ${i.name}${vegTag(i)}`, bold: true, large: true },
            ...(sopText ? [{ text: sopText }] : []),
          ];
        }),
        { divider: true },
        ...(order.specialInstructions ? [{ text: `NOTE: ${order.specialInstructions}`, bold: true }, { divider: true }] : []),
        { text: '- kitchen copy -', center: true },
      ];
      sendToAnyPrinter(buildPrintBytes(lines));
      return;
    }

    // Fallback: browser print dialog (desktop or no BT)
    const itemsHTML = items.map(i => {
      const sops = (menuSOPs[i.name] || []);
      const sopLine = sops.length > 0
        ? `<div style="font-size:9px;color:#444;margin-top:1px;">${sops.map(r=>`${r.ingredient} ${r.quantity*(i.quantity||1)}`).join(' · ')}</div>`
        : '';
      return `<div style="display:flex;align-items:flex-start;gap:6px;padding:4px 0;border-bottom:1px dashed #999;">
        <div style="min-width:26px;font-size:19px;font-weight:900;text-align:center;line-height:1;">×${i.quantity||1}</div>
        <div style="font-size:16px;font-weight:700;line-height:1.2;flex:1;">${i.name}${vegTag(i)}${sopLine}</div>
      </div>`;
    }).join('');
    printWithIframe(`<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
      ${PRINT_CSS}
      body { font-size:12px; }
      .top { text-align:center; border-bottom:2px dashed #000; padding-bottom:4px; margin-bottom:4px; }
      .footer { text-align:center; font-size:10px; margin-top:4px; padding-bottom:2px; }
    </style></head><body>
    <div class="top">
      <div style="font-size:12px;font-weight:bold;">${settings.cafeName}</div>
      <div style="font-size:26px;font-weight:900;margin:1px 0;line-height:1.1;">KOT #${kotNum}</div>
      ${tableLabel ? `<div style="font-size:15px;font-weight:900;margin:2px 0;">${tableLabel}</div>` : ''}
      ${order.customerName ? `<div style="font-size:10px;">${order.customerName}</div>` : ''}
      <div style="font-size:10px;">${dateStr} &nbsp; ${timeStr}</div>
    </div>
    ${itemsHTML}
    ${order.specialInstructions ? `<div style="font-size:11px;font-weight:700;margin-top:4px;border:1px dashed #000;padding:3px 5px;">NOTE: ${order.specialInstructions}</div>` : ''}
    <div class="footer">— kitchen copy —</div>
    </body></html>`);
  };

  const sendWhatsApp = () => {
    if (currentOrder.length === 0) { alert('No items'); return; }
    const text = `*${settings.cafeName}*\n\n*Order:*\n${billItems.map(i => `• ${i.name} x${i.quantity} - ₹${i.price * i.quantity}`).join('\n')}\n\n*Total:* ₹${total.toFixed(0)}`;
    window.open(`https://wa.me/${customerPhone ? '91' + customerPhone : ''}?text=${encodeURIComponent(text)}`, '_blank');
  };

  const sharePromoWhatsApp = (promo) => {
    const text = `🎁 *${settings.cafeName}*\n\nPromo Code: *${promo.code}*\n\n${promo.discountType === 'flat' ? '₹' : ''}${promo.discountValue}${promo.discountType === 'percent' ? '%' : ''} OFF\n\nValid: ${new Date(promo.activationDate).toLocaleDateString()} - ${new Date(promo.expiryDate).toLocaleDateString()}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
  };
  const copyPromoCode = (code) => { navigator.clipboard.writeText(code); alert(`✅ Copied: ${code}`); };

  const addMenuItem = async () => {
    if (!newItem.name || !newItem.price) { alert('Fill fields'); return; }
    const id = Math.max(...menuItems.map(m => m.id), 0) + 1;
    const updated = [...menuItems, { ...newItem, id, price: parseFloat(newItem.price) }];
    await saveMenuToCloud(updated);
    setNewItem({ name: '', price: '', category: 'Kaapfi Hot', emoji: '☕' });
  };
  const updateMenuItem = async () => { 
    const updated = menuItems.map(m => m.id === editingItem.id ? editingItem : m);
    await saveMenuToCloud(updated);
    setEditingItem(null);
  };

  const resetMenuToDefault = async () => {
    if (window.confirm('Reset menu to Kaapfi default?')) { 
      await saveMenuToCloud(defaultMenu); 
      alert('✅ Menu reset & synced!'); 
    }
  };

  const generatePromos = async () => {
    if (promoCount < 1) { alert('At least 1 code'); return; }
    const newCodes = [];
    for (let i = 0; i < promoCount; i++) {
      newCodes.push({ code: generatePromoCode(), discountType: promoType, discountValue: parseFloat(promoValue), activationDate: new Date(promoActivationDate).toISOString(), expiryDate: new Date(promoExpiryDate).toISOString(), usageLimit: parseInt(promoUsageLimit), usedCount: 0, createdAt: new Date().toISOString() });
    }
    await savePromosToCloud([...promoCodes, ...newCodes]);
    alert(`✅ Generated ${promoCount} code${promoCount > 1 ? 's' : ''}!`);
  };

  // Tap an item in the kitchen to mark one more piece of it served; tapping a fully served item resets it.
  // When every piece of every item is served the order becomes "Served" by itself.
  const toggleItemServed = async (order, idx) => {
    if (!order?.firebaseDocId) return;
    const items = (order.items || []).map((it, k) => {
      if (k !== idx) return it;
      const qty = it.quantity || 1;
      const next = ((it.servedQty || 0) + 1) % (qty + 1);
      return { ...it, servedQty: next };
    });
    const allServed = items.every(it => (it.servedQty || 0) >= (it.quantity || 1));
    const anyServed = items.some(it => (it.servedQty || 0) > 0);
    const status = allServed ? 'served' : (order.status === 'served' || (order.status || 'new') === 'new') && anyServed ? 'in_progress' : (order.status || 'new');
    try { await apiWrite('update', 'orders/' + order.firebaseDocId, { items, status }); } catch (e) { console.error('Serve update failed:', e); }
  };

  // Kitchen is finished with this order: hide it from the kitchen screen only.
  // Guests are usually still eating, so the bill stays open and the table stays busy.
  const clearFromKitchen = async (order) => {
    if (!order?.firebaseDocId) return;
    try {
      await apiWrite('update', 'orders/' + order.firebaseDocId, {
        kitchenDone: true, status: 'served',
        items: (order.items || []).map(it => ({ ...it, servedQty: it.quantity || 1 })),
      });
    } catch (e) { console.error('Kitchen clear failed:', e); }
  };

  // Guests have left: close the table's paid bills and free it. Unpaid bills need the manager.
  const freeUpTable = async (t) => {
    const open = orders.filter(o => String(o.tableNumber) === String(t) && (o.status || 'new') !== 'delivered');
    const unpaid = open.filter(o => o.paymentStatus !== 'paid');
    if (unpaid.length > 0 && !(await requireManager('free a table that still has an unpaid bill'))) return;
    if (unpaid.length === 0 && open.length > 0 && !window.confirm(`Guests have left ${tName(t)}? This closes its paid bill and frees the table.`)) return;
    for (const o of open.filter(o => o.paymentStatus === 'paid' && o.firebaseDocId)) {
      try { await apiWrite('update', 'orders/' + o.firebaseDocId, { status: 'delivered', kitchenDone: true, closedAt: new Date().toISOString() }); } catch (e) { console.error('Close bill failed:', e); }
    }
    const u = { ...tableStatus, [t]: 'available' }; setTableStatus(u); saveTableStatusToCloud(u);
  };

  // A table is freed only when the bill being closed was its last open bill
  const freeTableIfNoOpenBills = (closedOrder) => {
    const t = closedOrder.tableNumber;
    if (!t || t === 'T/A' || t === 'WAIT') return;
    const stillOpen = orders.some(o => o.id !== closedOrder.id && String(o.tableNumber) === String(t) && (o.status || 'new') !== 'delivered');
    if (stillOpen) return;
    const updated = { ...tableStatus, [t]: 'available' };
    setTableStatus(updated);
    saveTableStatusToCloud(updated);
  };

  const updateOrderStatus = async (orderId, status) => {
    const order = orders.find(o => o.id === orderId);
    if (order?.firebaseDocId) {
      try {
        await apiWrite('update', 'orders/' + order.firebaseDocId, {
          status,
          ...(status === 'ready' ? { readyTime: Date.now() } : {}),
          ...(status === 'served' ? { items: (order.items || []).map(it => ({ ...it, servedQty: it.quantity || 1 })) } : {}),
        });
        // Free the table when order is marked done
        if (status === 'delivered' && order.tableNumber && order.tableNumber !== 'T/A') {
          freeTableIfNoOpenBills(order);
        }
      } catch (e) { console.error('Status update failed:', e); }
    }
  };

  const markPaymentPaid = async (orderId) => {
    const order = orders.find(o => o.id === orderId);
    if (order?.firebaseDocId) {
      try {
        await apiWrite('update', 'orders/' + order.firebaseDocId, { paymentStatus: 'paid', paymentTime: new Date().toISOString() });
      } catch (e) { console.error('Payment update failed:', e); }
    }
  };

  // ── CART REVENUE ENGINE ────────────────────────────────────────────────────
  const COMPLEMENT_MAP = {
    'Kaapfi Hot':      ['Idli', 'Malabar Paratha', 'snacks', 'breakfast'],
    'Cold Brew':       ['Idli', 'Malabar Paratha', 'Kaapfi Hot', 'snacks'],
    'Iced Filter':     ['Idli', 'Malabar Paratha', 'Kaapfi Hot', 'snacks'],
    'Idli':            ['Kaapfi Hot', 'Cold Brew', 'Iced Filter', 'beverage'],
    'Malabar Paratha': ['Kaapfi Hot', 'Cold Brew', 'Iced Filter', 'beverage'],
  };

  const getRelevanceScore = (item, cartCategories, cartTagSet) => {
    const itemTags = (item.tags || item.category || '').toLowerCase().split(/[,\s]+/).filter(Boolean);
    let score = 0;
    if (cartCategories.has(item.category)) score += 50;
    cartCategories.forEach(cat => {
      const complements = COMPLEMENT_MAP[cat] || [];
      if (complements.some(c => c.toLowerCase() === (item.category || '').toLowerCase())) score += 40;
      if (itemTags.some(t => complements.some(c => c.toLowerCase().includes(t)))) score += 20;
    });
    cartTagSet.forEach(t => { if (itemTags.includes(t)) score += 15; });
    return Math.min(score, 100);
  };

  const getUpsellSuggestions = (cart) => {
    const threshold = upsellSettings.cartThreshold || 200;
    const maxItems  = upsellSettings.maxItems || 3;
    const cartTotal = cart.reduce((s, i) => s + (i.price * i.quantity), 0);
    if (cartTotal >= threshold || upsellDismissCount.current >= 2 || upsellItems.length === 0) return [];
    const cartCategories = new Set(cart.map(i => i.category));
    const cartTagSet     = new Set(cart.flatMap(i => (i.tags || i.category || '').toLowerCase().split(/[,\s]+/).filter(Boolean)));
    const cartIds        = new Set(cart.map(i => String(i.id)));
    return upsellItems
      .filter(u => u.isActive !== false && !cartIds.has(String(u.id)))
      .map(u => {
        const mScore = (u.marginScore || u.margin || 50) * 0.4;
        const pScore = (u.popularityScore || 50) * 0.3;
        const rScore = getRelevanceScore(u, cartCategories, cartTagSet) * 0.3;
        return { ...u, _score: mScore + pScore + rScore };
      })
      .sort((a, b) => b._score - a._score)
      .slice(0, maxItems);
  };

  const handlePublicAddToCart = (item) => {
    const newCart = customerMenuOrder.find(i => i.id === item.id)
      ? customerMenuOrder.map(i => i.id === item.id ? { ...i, quantity: i.quantity + 1 } : i)
      : [...customerMenuOrder, { ...item, quantity: 1 }];
    setCustomerMenuOrder(newCart);
    const total     = newCart.reduce((s, i) => s + (i.price * i.quantity), 0);
    const threshold = upsellSettings.cartThreshold || 200;
    if (total < threshold && !upsellShownRef.current && upsellDismissCount.current < 2) {
      setTimeout(() => {
        const suggestions = getUpsellSuggestions(newCart);
        if (suggestions.length > 0) {
          setUpsellOffers(suggestions);
          setShowUpsellPopup(true);
          upsellShownRef.current = true;
          if (upsellSettings.showCountdown !== false) setUpsellCountdown(upsellSettings.countdownSeconds || 30);
          trackUpsellEvent(upsellSessionId.current, 'upsell_shown', null, total);
        }
      }, 500);
    }
  };


  // INVENTORY FUNCTIONS - ALL CLOUD SYNC
  const addInventoryItem = async () => {
    if (!newInventoryItem.name || !newInventoryItem.quantity) { alert('Fill name & quantity'); return; }
    const id = Math.max(...inventory.map(i => i.id), 0) + 1;
    const updated = [...inventory, { ...newInventoryItem, id, quantity: parseFloat(newInventoryItem.quantity), threshold: parseFloat(newInventoryItem.threshold) || 0 }];
    await saveInventoryToCloud(updated);
    setNewInventoryItem({ name: '', quantity: '', unit: 'g', threshold: '' });
    alert('✅ Added & synced!');
  };

  const deleteInventoryItem = async (id) => {
    if (window.confirm('Delete this ingredient?')) {
      const updated = inventory.filter(i => i.id !== id);
      await saveInventoryToCloud(updated);
    }
  };

  const updateInventoryItem = async () => {
    if (!editingInventoryItem) return;
    const updated = inventory.map(i => i.id === editingInventoryItem.id ? editingInventoryItem : i);
    await saveInventoryToCloud(updated);
    setEditingInventoryItem(null);
  };

  const adjustInventoryQuantity = async (id, change) => {
    const updated = inventory.map(i => i.id === id ? { ...i, quantity: Math.max(0, i.quantity + change) } : i);
    await saveInventoryToCloud(updated);
  };

  const resetInventoryToDefault = async () => {
    if (window.confirm('⚠️ This will REPLACE all current inventory with default Kaapfi inventory.\n\nAll custom items and quantities will be lost. Continue?')) {
      await saveInventoryToCloud(defaultInventory);
      alert('✅ Inventory reset to Kaapfi defaults!\n\nAll 10 ingredients loaded:\n- Filter Coffee Powder 2000g\n- Milk 10000ml\n- Paneer 5000g\n- And 7 more...');
    }
  };

  const quickAddCommonItems = async () => {
    if (window.confirm('Add common Kaapfi ingredients to inventory?\n\nWill add these (if not already there):\n• Filter Coffee Powder\n• Milk\n• Paneer\n• Gravy Base\n• Paratha\n• Cold Brew Concentrate\n• Ice\n• Idli Batter\n• Chicken\n• Onion')) {
      const existingNames = inventory.map(i => i.name.toLowerCase());
      const toAdd = defaultInventory.filter(d => !existingNames.includes(d.name.toLowerCase()));
      if (toAdd.length === 0) { alert('All common items already exist!'); return; }
      const maxId = Math.max(...inventory.map(i => i.id), 0);
      const newItems = toAdd.map((item, idx) => ({ ...item, id: maxId + idx + 1 }));
      await saveInventoryToCloud([...inventory, ...newItems]);
      alert(`✅ Added ${newItems.length} new items!`);
    }
  };

  // SOP FUNCTIONS - ALL CLOUD SYNC
  const openSOPEditor = (itemName) => {
    setEditingSOP(itemName);
    setSopEditing(menuSOPs[itemName] ? [...menuSOPs[itemName]] : []);
  };

  const saveSOP = async () => {
    const filtered = sopEditing.filter(s => s.ingredient && s.quantity > 0);
    const updated = { ...menuSOPs, [editingSOP]: filtered };
    await saveSOPsToCloud(updated);
    setEditingSOP(null);
    setSopEditing([]);
    alert('✅ SOP saved & synced!');
  };

  const addSOPRow = () => setSopEditing([...sopEditing, { ingredient: '', quantity: 0 }]);
  const removeSOPRow = (index) => setSopEditing(sopEditing.filter((_, i) => i !== index));
  const updateSOPRow = (index, field, value) => {
    const updated = [...sopEditing];
    updated[index] = { ...updated[index], [field]: field === 'quantity' ? parseFloat(value) || 0 : value };
    setSopEditing(updated);
  };

  // EXPENSES - CLOUD SYNC
  const addExpense = async () => {
    if (!newExpense.description || !newExpense.amount) { alert('Fill fields'); return; }
    const now = new Date();
    const newExp = { 
      ...newExpense, 
      id: Date.now(), 
      amount: parseFloat(newExpense.amount), 
      date: now.toISOString().split('T')[0],
      displayDate: now.toLocaleDateString(),
      time: now.toLocaleTimeString(), 
      timestamp: now.toISOString() 
    };
    await saveExpensesToCloud([...expenses, newExp]);
    setNewExpense({ description: '', amount: '', category: 'General', paidBy: 'cash' });
    alert('✅ Added & synced!');
  };

  const deleteExpense = async (id) => { 
    if (window.confirm('Delete expense?')) {
      const updated = expenses.filter(e => e.id !== id);
      await saveExpensesToCloud(updated);
    }
  };

  // SETTINGS - CLOUD SYNC
  const updateSettings = async (newSettings) => {
    setSettings(newSettings);
    await saveSettingsToCloud(newSettings);
  };

  const getRemainingServings = (itemName) => {
    const sop = menuSOPs[itemName] || [];
    if (sop.length === 0) return Infinity;
    const possibleServings = sop.map(ing => {
      const inv = inventory.find(i => i.name === ing.ingredient);
      if (!inv || ing.quantity === 0) return Infinity;
      return Math.floor(inv.quantity / ing.quantity);
    });
    return Math.min(...possibleServings);
  };

  const categories = ['All', ...menuItems.reduce((acc, item) => { const c = (item.category || '').trim(); if (c && !acc.some(x => x.toLowerCase() === c.toLowerCase())) acc.push(c); return acc; }, [])];
  const filteredItems = menuItems.filter(item => {
    const q = menuSearch.trim().toLowerCase();
    if (q) return item.name.toLowerCase().includes(q) || (item.category || '').toLowerCase().includes(q);
    return selectedCategory === 'All' || item.category === selectedCategory;
  });
  
  // Use ISO date for consistent comparison across devices
  const getISODate = (dateInput) => {
    if (!dateInput) return '';
    try {
      const d = typeof dateInput === 'string' && dateInput.includes('/') 
        ? new Date(dateInput.split('/').reverse().join('-'))
        : new Date(dateInput);
      return d.toISOString().split('T')[0];
    } catch (e) { return ''; }
  };
  
  const todayISO = getISTDateStr();
  const todayOrders = useMemo(() => orders.filter(o => {
    const savedDate = o.date || '';
    const istDate = toISTDate(o.timestamp);
    return savedDate === todayISO || istDate === todayISO;
  }), [orders, todayISO]);
  const todayRevenue = useMemo(() => todayOrders.reduce((sum, o) => sum + o.total, 0), [todayOrders]);
  const aiRec = customerOrders.length > 0 ? getAIRecommendation(customerOrders, menuItems) : null;

  const selectedDateOrders = (summaryDate === todayISO ? orders : pastDayOrders).filter(o => {
    const orderDateISO = getISODate(o.timestamp) || getISODate(o.date);
    return orderDateISO === summaryDate;
  });
  const selectedDateExpenses = expenses.filter(e => {
    const expDateISO = getISODate(e.timestamp) || getISODate(e.date);
    return expDateISO === summaryDate;
  });
  const cashReceived = selectedDateOrders.filter(o => o.paymentMethod === 'cash').reduce((s, o) => s + o.total, 0);
  const upiReceived = selectedDateOrders.filter(o => o.paymentMethod === 'upi').reduce((s, o) => s + o.total, 0);
  const cardReceived = selectedDateOrders.filter(o => o.paymentMethod === 'card').reduce((s, o) => s + o.total, 0);
  const totalReceived = cashReceived + upiReceived + cardReceived;
  const cashExpenses = selectedDateExpenses.filter(e => e.paidBy === 'cash').reduce((s, e) => s + e.amount, 0);
  const upiExpenses = selectedDateExpenses.filter(e => e.paidBy === 'upi').reduce((s, e) => s + e.amount, 0);
  const totalExpenses = selectedDateExpenses.reduce((s, e) => s + e.amount, 0);
  const netCashInHand = cashReceived - cashExpenses;
  const netProfit = totalReceived - totalExpenses;

  // Dynamic table list — used everywhere instead of hardcoded [1,2,3,4]
  const tableNumbers = useMemo(() => Array.from({ length: settings.tableCount || 10 }, (_, i) => i + 1), [settings.tableCount]);
  // Custom name for any table number (falls back to T{n})
  const tName = (t) => t === 'T/A' ? (settings.takeawayLabel || 'Takeaway') : t === 'WAIT' ? 'Waiting' : ((settings.tableNames || {})[t] || `T${t}`);

  if (ownerMode) {
    return <OwnerReports exitLabel="Back to the billing app"
      onExit={() => { localStorage.removeItem('kaapfi_deviceRole'); setOwnerMode(false); }} />;
  }
  if (setupState === 'checking') return <div style={{ minHeight: '100vh', background: '#FC8019' }} />;
  if (setupState === 'needed') {
    return <SetupScreen autoStart={!!localStorage.getItem('kaapfi_loggedIn')} onDone={async () => { await repairPlaceholderMenu().catch(() => {}); await runMenuChanges(); setSetupState('done'); }}
      onOwner={() => { localStorage.setItem('kaapfi_deviceRole', 'owner'); setOwnerMode(true); }} />;
  }

  if (!isLoggedIn && !isPublicMenuMode) {
    return (
      <div style={{ minHeight: '100vh', background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui, sans-serif', padding: '20px' }}>
        <div style={{ background: '#fff', padding: '48px 40px', borderRadius: '16px', maxWidth: '420px', width: '100%', textAlign: 'center' }}>
          <div style={{ fontSize: '64px', marginBottom: '16px' }}>☕</div>
          <h1 style={{ margin: '0 0 8px', fontSize: '28px', color: '#000', fontWeight: '700' }}>{settings.cafeName}</h1>
          <p style={{ margin: '0 0 32px', fontSize: '14px', color: '#000' }}>{settings.tagline}</p>
          <input type="password" placeholder="Password / Staff PIN" value={loginInput} onChange={(e) => setLoginInput(e.target.value)} onKeyPress={(e) => e.key === 'Enter' && handleLogin('manager')} style={{ width: '100%', padding: '14px', fontSize: '16px', border: '2px solid #e0e0e0', borderRadius: '8px', marginBottom: '12px', boxSizing: 'border-box' }} />
          {loginError && <div style={{ color: '#E64A19', fontSize: '14px', marginBottom: '12px' }}>{loginError}</div>}
          <div style={{ display: 'flex', gap: '10px', marginBottom: '8px' }}>
            <button onClick={() => handleLogin('manager')} style={{ flex: 1, padding: '14px', fontSize: '15px', fontWeight: '700', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer' }}>Manager →</button>
            <button onClick={() => handleLogin('staff')} style={{ flex: 1, padding: '14px', fontSize: '15px', fontWeight: '700', background: '#1a1a2e', color: '#fff', border: '2px solid #555', borderRadius: '8px', cursor: 'pointer' }}>Staff →</button>
          </div>
          <p style={{ fontSize: '11px', color: '#aaa', margin: '8px 0 0' }}>Manager = full access &nbsp;·&nbsp; Staff = order + KOT + bills only</p>
          <button onClick={() => setOwnerMode(true)} style={{ marginTop: '14px', background: 'none', border: 'none', color: '#E64A19', fontSize: '13px', fontWeight: '700', cursor: 'pointer', textDecoration: 'underline' }}>📊 Owner reports</button>
          <p style={{ marginTop: '16px', fontSize: '12px', color: '#666' }}>Developed by Telzon Marketing</p>
          <p style={{ marginTop: '4px', fontSize: '11px', color: '#999' }}>{buildInfo.label}</p>
        </div>
      </div>
    );
  }

  const ViewBillModal = () => {
    if (!viewBillOrder) return null;
    const o = viewBillOrder;
    const isPaid = o.paymentStatus === 'paid';
    const orderTotal = o.total || (o.items || []).reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0);
    return (
      <div onClick={() => setViewBillOrder(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200, padding: '16px' }}>
        <div onClick={e => e.stopPropagation()} style={{ background: '#0d1f35', borderRadius: '16px', width: '100%', maxWidth: '440px', maxHeight: '90vh', overflowY: 'auto', border: '2px solid rgba(252,128,25,0.5)', boxShadow: '0 20px 60px rgba(0,0,0,0.6)' }}>
          {/* Modal header */}
          <div style={{ padding: '18px 20px 14px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <div style={{ fontSize: '18px', fontWeight: '900', color: '#FC8019' }}>🧾 Bill #{o.id.toString().slice(-5)}</div>
              <div style={{ fontSize: '12px', color: '#c8e0f4', marginTop: '3px' }}>
                {o.tableNumber === 'T/A' ? `📦 ${tName('T/A')}` : o.tableNumber === 'WAIT' ? `🎫 Waiting` : o.tableNumber ? `🪑 ${tName(o.tableNumber)}` : ''}{o.customerName ? `  ·  ${o.customerName}` : ''}
              </div>
              <div style={{ fontSize: '11px', color: 'rgba(200,224,244,0.5)', marginTop: '2px' }}>{o.date} · {o.time}</div>
            </div>
            <button onClick={() => setViewBillOrder(null)} style={{ background: 'rgba(255,255,255,0.08)', border: 'none', color: '#fff', borderRadius: '8px', width: '36px', height: '36px', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
          </div>
          {/* Items list */}
          <div style={{ padding: '16px 20px' }}>
            {(o.items || []).map((item, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <div style={{ fontSize: '28px', width: '36px', textAlign: 'center' }}>{item.emoji || '🍽️'}</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '14px', fontWeight: '800', color: '#fff' }}>{item.name}</div>
                  <div style={{ fontSize: '12px', color: 'rgba(200,224,244,0.6)', marginTop: '2px' }}>₹{item.price} × {item.quantity}</div>
                </div>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#FC8019' }}>₹{(item.price || 0) * (item.quantity || 1)}</div>
              </div>
            ))}
          </div>
          {/* Footer total */}
          <div style={{ padding: '14px 20px 20px', borderTop: '2px solid rgba(252,128,25,0.3)', background: 'rgba(0,0,0,0.2)' }}>
            {(o.manualDiscount || 0) > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#69F0AE', marginBottom: '6px' }}>
                <span>Discount</span><span>−₹{o.manualDiscount}</span>
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div>
                <div style={{ fontSize: '11px', color: 'rgba(200,224,244,0.5)', letterSpacing: '1px', marginBottom: '2px' }}>GRAND TOTAL</div>
                <div style={{ fontSize: '28px', fontWeight: '900', color: '#FC8019' }}>₹{orderTotal.toFixed(0)}</div>
                <div style={{ fontSize: '11px', color: '#c8e0f4', textTransform: 'uppercase' }}>{o.paymentMethod || 'Cash'}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                {isPaid
                  ? <div style={{ background: '#1B5E20', color: '#A5D6A7', padding: '10px 20px', borderRadius: '10px', fontWeight: '900', fontSize: '15px' }}>✅ PAID</div>
                  : <button onClick={() => { if(window.confirm(`Confirm ₹${orderTotal.toFixed(0)} received?`)) { markPaymentPaid(o.id); setViewBillOrder(null); } }}
                      style={{ background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '10px', padding: '12px 22px', fontWeight: '900', cursor: 'pointer', fontSize: '15px' }}>
                      ✔ Received<br/>Payment
                    </button>
                }
              </div>
            </div>
            <button onClick={() => setViewBillOrder(null)} style={{ width: '100%', padding: '11px', background: 'rgba(255,255,255,0.07)', color: '#c8e0f4', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}>Close</button>
          </div>
        </div>
      </div>
    );
  };

  // Editing a bill that carries the automatic parcel charge: the charge is left out of the list and worked out again
  // from what remains. Takeaway bills made before the charge existed are edited without it.
  const hasAutoParcel = (o) => !!o && (o.items || []).some(i => i.parcel);
  const editableItems = (o) => (hasAutoParcel(o) ? foodLines(o.items) : [...(o.items || [])]);
  const editingOrder = editingOrderId ? orders.find(o => o.id === editingOrderId) : null;
  const editedBillItems = hasAutoParcel(editingOrder) ? withParcel(editingOrderItems, editingOrder.tableNumber) : editingOrderItems;
  const editedParcel = editedBillItems.find(i => i.parcel);
  const ModifyCartModal = () => editingOrderId && (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }}>
      <div style={{ background: '#fff', padding: '24px', borderRadius: '14px', minWidth: '340px', maxWidth: '480px', width: '90%' }}>
        <h3 style={{ margin: '0 0 4px', color: '#E64A19', fontSize: '16px', fontWeight: '800' }}>✏️ Modify Cart</h3>
        <p style={{ margin: '0 0 10px', fontSize: '12px', color: '#666', fontWeight: '600' }}>Order #{String(editingOrderId).slice(-5)} — add, remove or change quantities</p>
        <input value={editSearch} onChange={(e) => setEditSearch(e.target.value)} placeholder="➕ Add item — type a name (e.g. coffee)"
          style={{ width: '100%', padding: '10px', border: '2px solid #FC8019', borderRadius: '8px', boxSizing: 'border-box', fontSize: '14px', marginBottom: '6px', color: '#000', background: '#fff' }} />
        {editSearch.trim().length > 0 && (() => {
          const q = editSearch.trim().toLowerCase();
          const choices = [];
          [...todaySpecial.items, ...menuItems].filter(m => !m.outOfStock).forEach(m => {
            const opts = m.requiresVariant ? (m.variantOptions || []) : [];
            if (opts.length) opts.forEach(v => choices.push({ ...m, id: `${m.id}-${v}`, menuId: m.id, name: `${v} ${m.name}`, variant: v }));
            else choices.push(m);
          });
          const found = choices.filter(c => c.name.toLowerCase().includes(q)).slice(0, 8);
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginBottom: '10px', maxHeight: '180px', overflowY: 'auto' }}>
              {found.length === 0 && <div style={{ fontSize: '12px', color: '#999', padding: '6px' }}>No item found</div>}
              {found.map(c => (
                <button key={c.id} onClick={() => {
                  const k = editingOrderItems.findIndex(i => i.id === c.id && !(i.servedQty > 0));
                  setEditingOrderItems(k >= 0 ? editingOrderItems.map((i, j) => j === k ? { ...i, quantity: (i.quantity || 1) + 1 } : i) : [...editingOrderItems, { ...c, quantity: 1 }]);
                  setEditSearch('');
                }} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 10px', background: '#e8f5e9', border: '1px solid #81C784', borderRadius: '6px', cursor: 'pointer', fontSize: '13px', fontWeight: '700', color: '#1b5e20', textAlign: 'left' }}>
                  <span>➕ {c.emoji || ''} {c.name}{vegTag(c)}</span><span>₹{c.price}</span>
                </button>
              ))}
            </div>
          );
        })()}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '320px', overflowY: 'auto', marginBottom: '16px' }}>
          {editingOrderItems.map((item, idx) => (
            <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 12px', background: '#f9f9f9', borderRadius: '8px', border: '1px solid #eee' }}>
              <div style={{ fontSize: '22px' }}>{item.emoji || '🍽️'}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: '700', fontSize: '13px', color: '#000' }}>{item.name}</div>
                <div style={{ fontSize: '11px', color: '#666' }}>₹{item.price} each</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button onClick={() => setEditingOrderItems(editingOrderItems.map((i,k) => k===idx ? {...i, quantity: Math.max(1, i.quantity-1)} : i))} style={{ width: '26px', height: '26px', background: '#f0f0f0', border: '1px solid #ddd', borderRadius: '4px', cursor: 'pointer', fontWeight: '700', fontSize: '16px' }}>−</button>
                <span style={{ fontWeight: '700', minWidth: '20px', textAlign: 'center', fontSize: '14px' }}>{item.quantity}</span>
                <button onClick={() => setEditingOrderItems(editingOrderItems.map((i,k) => k===idx ? {...i, quantity: i.quantity+1} : i))} style={{ width: '26px', height: '26px', background: '#f0f0f0', border: '1px solid #ddd', borderRadius: '4px', cursor: 'pointer', fontWeight: '700', fontSize: '16px' }}>+</button>
              </div>
              <button onClick={() => setEditingOrderItems(editingOrderItems.filter((_,k) => k!==idx))} style={{ padding: '4px 8px', background: '#ffebee', color: '#c62828', border: '1px solid #f44336', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: '700' }}>Remove</button>
            </div>
          ))}
          {editingOrderItems.length === 0 && <div style={{ textAlign: 'center', color: '#999', fontSize: '13px', padding: '20px' }}>No items left — save to cancel order</div>}
        </div>
        {editingOrderItems.length > 0 && (
          <div style={{ background: '#fff3e0', borderRadius: '8px', padding: '8px 12px', marginBottom: '12px', fontSize: '13px', fontWeight: '700', color: '#E64A19' }}>
            {editedParcel && <div style={{ fontWeight: '600' }}>📦 Parcel Charge (₹{PARCEL_CHARGE} × {editedParcel.quantity}): ₹{editedParcel.price * editedParcel.quantity}</div>}
            New Total: ₹{editedBillItems.reduce((s,i)=>s+(i.price*i.quantity),0)}
          </div>
        )}
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => { setEditingOrderId(null); setEditingOrderItems([]); setEditSearch(''); }} style={{ flex: 1, padding: '10px', background: '#999', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700' }}>Cancel</button>
          <button onClick={async () => {
            const order = orders.find(o => o.id === editingOrderId);
            if (!order?.firebaseDocId) { alert('Could not find order'); return; }
            if (editingOrderItems.length === 0) { if (!window.confirm('Remove all items — this will delete the order. Continue?')) return; }
            // Anyone can add or remove; every change is kept in editHistory with who made it
            const qtyOf = (list) => { const m = {}; list.forEach(i => { m[i.id] = (m[i.id] || 0) + (i.quantity || 1); }); return m; };
            const before = qtyOf(editableItems(order)), after = qtyOf(editingOrderItems);
            const reduced = Object.keys(before).some(id => (after[id] || 0) < before[id]);
            // what was added, once per item, for the kitchen ticket
            const newItems = Object.keys(after).filter(id => after[id] > (before[id] || 0))
              .map(id => ({ ...editingOrderItems.find(i => i.id === id), quantity: after[id] - (before[id] || 0), servedQty: 0 }));
            const newTotal = editedBillItems.reduce((s,i)=>s+(i.price*i.quantity),0);
            try {
              if (editingOrderItems.length === 0) {
                await deleteOrderFromFirebase(order.firebaseDocId);
              } else {
                // Keep what the bill looked like before the edit
                const editHistory = [...(order.editHistory || []), { at: new Date().toISOString(), items: order.items || [], total: order.total || 0, afterItems: editedBillItems, afterTotal: newTotal, by: staffMode ? 'staff' : 'manager', removed: reduced }];
                await apiWrite('update', 'orders/' + order.firebaseDocId, {
                  items: editedBillItems, subtotal: newTotal, total: newTotal, editHistory,
                  // new items go back to the kitchen
                  ...(newItems.length > 0 && (order.status || 'new') !== 'delivered' ? { status: 'in_progress', kitchenDone: false } : {}),
                });
                if (newItems.length > 0 && window.confirm('Order updated. Print KOT for the new items?')) printKOT({ ...order, items: newItems });
              }
              if (!newItems.length) alert('✅ Order updated!');
            } catch (e) { alert('❌ Update failed'); }
            setEditingOrderId(null); setEditingOrderItems([]); setEditSearch('');
          }} style={{ flex: 1, padding: '10px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700' }}>Save Changes</button>
        </div>
      </div>
    </div>
  );

  const DeleteModal = () => showDeletePassword && (
    <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
      <div style={{ background: '#fff', padding: '24px', borderRadius: '12px', minWidth: '320px' }}>
        <h3 style={{ margin: '0 0 12px', color: '#E64A19' }}>🔒 Password Required</h3>
        <input type="password" autoFocus value={deletePassword} onChange={(e) => setDeletePassword(e.target.value)} style={{ width: '100%', padding: '10px', border: '2px solid #E64A19', borderRadius: '6px', boxSizing: 'border-box', fontSize: '14px', marginBottom: '12px' }} />
        <div style={{ display: 'flex', gap: '8px' }}>
          <button onClick={() => { setShowDeletePassword(null); setDeletePassword(''); }} style={{ flex: 1, padding: '10px', background: '#999', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer' }}>Cancel</button>
          <button onClick={() => { if (showDeletePassword === 'bills') bulkDeleteBills(); else if (showDeletePassword === 'promos') bulkDeletePromos(); else if (showDeletePassword === 'menu') bulkDeleteMenu(); }} style={{ flex: 1, padding: '10px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>Delete</button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="adm" style={{ minHeight: '100vh', background: '#0D1B2E', fontFamily: 'system-ui, sans-serif' }}>
      <style>{`
        /* ═══ ADMIN DARK THEME ═══ */
        .adm { background: #0D1B2E; color: #fff; }
        .adm h1, .adm h2, .adm h3, .adm h4, .adm h5 { color: #fff !important; }
        .adm p { color: #c0d8ec !important; }
        .adm label { color: #c8e0f4 !important; font-weight: 700 !important; }
        .adm strong { color: #fff !important; }
        .adm li { color: #c0d8ec !important; }
        /* Admin inputs — dark bg, white text */
        .adm input:not([type=checkbox]):not([type=radio]),
        .adm select,
        .adm textarea {
          background: #1a3a5c !important;
          color: #fff !important;
          border-color: rgba(255,255,255,0.2) !important;
          font-weight: 600 !important;
        }
        .adm input::placeholder { color: rgba(255,255,255,0.4) !important; font-weight: 500 !important; }
        .adm select option { background: #1a3a5c; color: #fff; }
        /* Admin card surfaces */
        .adm .ac { background: #122B45 !important; border-color: rgba(255,255,255,0.1) !important; }
        .adm .ac2 { background: #0F2236 !important; border-color: rgba(255,255,255,0.08) !important; }
        .adm .ac3 { background: #1a3a5c !important; border-color: rgba(255,255,255,0.15) !important; }
        /* Scrollbar */
        .adm ::-webkit-scrollbar { height: 4px; width: 4px; }
        .adm ::-webkit-scrollbar-track { background: #0D1B2E; }
        .adm ::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 2px; }
        /* Checkbox accent */
        .adm input[type=checkbox] { accent-color: #FC8019; }
        /* Table */
        .adm table { border-collapse: collapse; width: 100%; }
        .adm th { background: #0F2236 !important; color: #fff !important; padding: 10px 12px; font-size: 12px; font-weight: 800; text-align: left; border-bottom: 2px solid rgba(255,255,255,0.1); }
        .adm td { padding: 10px 12px; font-size: 13px; color: #c8e0f4; border-bottom: 1px solid rgba(255,255,255,0.06); font-weight: 600; }
        .adm tr:hover td { background: rgba(255,255,255,0.04); }
        @keyframes slideIn {
          from { transform: translateX(120%); opacity: 0; }
          to { transform: translateX(0); opacity: 1; }
        }
      `}</style>
      <DeleteModal />
      <ViewBillModal />
      {ModifyCartModal()}
      {variantPick && (
        <div onClick={() => setVariantPick(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1200 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', padding: '24px', borderRadius: '14px', width: '90%', maxWidth: '380px', textAlign: 'center' }}>
            <div style={{ fontSize: '18px', fontWeight: '800', color: '#000' }}>{variantPick.name}</div>
            <div style={{ fontSize: '13px', color: '#666', margin: '4px 0 16px' }}>Choose one</div>
            <div style={{ display: 'flex', gap: '10px' }}>
              {variantPick.options.map(opt => (
                <button key={opt.label} onClick={() => { addToOrder(opt.item, opt.variant); setVariantPick(null); }}
                  style={{ flex: 1, padding: '18px 8px', fontSize: '17px', fontWeight: '800', color: '#fff', border: 'none', borderRadius: '10px', cursor: 'pointer', background: opt.nonVeg ? '#C62828' : '#2E7D32' }}>
                  {opt.label}
                  <div style={{ fontSize: '11px', fontWeight: '700', opacity: 0.9 }}>{opt.nonVeg ? 'Non-Veg' : 'Veg'} · ₹{opt.price}</div>
                </button>
              ))}
            </div>
            <button onClick={() => setVariantPick(null)} style={{ marginTop: '14px', background: 'none', border: 'none', color: '#666', fontSize: '13px', cursor: 'pointer' }}>Cancel</button>
          </div>
        </div>
      )}

      {/* New order notifications from public menu */}
      {newMenuOrders.length > 0 && (
        <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 9999, display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '360px' }}>
          {newMenuOrders.map(order => (
            <div key={order.id} style={{ background: '#E64A19', color: '#fff', borderRadius: '14px', padding: '16px', boxShadow: '0 8px 32px rgba(0,0,0,0.35)', animation: 'slideIn 0.3s ease' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <span style={{ fontWeight: '800', fontSize: '15px' }}>🔔 New Order #{String(order.id).slice(-5)}</span>
                <button onClick={() => setNewMenuOrders(prev => prev.filter(o => o.id !== order.id))} style={{ background: 'rgba(255,255,255,0.25)', border: 'none', color: '#fff', borderRadius: '50%', width: '24px', height: '24px', cursor: 'pointer', fontSize: '14px', lineHeight: 1 }}>✕</button>
              </div>
              <div style={{ fontSize: '13px', marginBottom: '6px', opacity: 0.9 }}>
                👤 {order.customerName} {order.tableNumber ? `• ${order.tableNumber === 'T/A' ? `📦 ${tName('T/A')}` : tName(order.tableNumber)}` : ''}
              </div>
              <div style={{ fontSize: '12px', marginBottom: '10px', opacity: 0.85 }}>
                {(order.items || []).map(i => `${i.name} x${i.quantity}`).join(', ')}
              </div>
              <div style={{ fontSize: '18px', fontWeight: '800', marginBottom: '10px' }}>₹{order.total?.toFixed(0)}</div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button onClick={async () => {
                  try {
                    const snap = await getDocs(query(collection(db, 'orders'), where('id', '==', order.id)));
                    if (!snap.empty) await updateDoc(snap.docs[0].ref, { status: 'in_progress' });
                  } catch (e) {}
                  setNewMenuOrders(prev => prev.filter(o => o.id !== order.id));
                  setActiveTab('kitchen');
                }} style={{ flex: 1, padding: '8px', background: '#fff', color: '#E64A19', border: 'none', borderRadius: '8px', fontWeight: '800', cursor: 'pointer', fontSize: '13px' }}>
                  ✅ Accept
                </button>
                <button onClick={() => { setActiveTab('kitchen'); setNewMenuOrders(prev => prev.filter(o => o.id !== order.id)); }} style={{ flex: 1, padding: '8px', background: 'rgba(255,255,255,0.2)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)', borderRadius: '8px', fontWeight: '700', cursor: 'pointer', fontSize: '13px' }}>
                  👨‍🍳 Kitchen
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Update pop-up: appears only between orders (never over a half-entered order); "Later" waits 30 minutes */}
      {!isPublicMenuMode && updateAvailable && currentOrder.length === 0 && !editingOrderId && Date.now() > updateSnoozeUntil && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2300, padding: '16px' }}>
          <div style={{ background: '#0A1929', border: '2px solid #42A5F5', borderRadius: '16px', padding: '28px', width: '100%', maxWidth: '380px', textAlign: 'center' }}>
            <div style={{ fontSize: '40px' }}>🔄</div>
            <div style={{ fontSize: '19px', fontWeight: '900', color: '#fff', margin: '6px 0' }}>New update available</div>
            <div style={{ fontSize: '14px', color: '#90CAF9', marginBottom: '6px' }}>{updateAvailable.label}</div>
            <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.55)', marginBottom: '18px' }}>Takes a few seconds. Your orders and data stay as they are.</div>
            <button onClick={async () => {
              try { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); } catch (e) {}
              window.location.reload();
            }} style={{ width: '100%', padding: '14px', background: '#1E88E5', color: '#fff', border: 'none', borderRadius: '10px', fontWeight: '900', fontSize: '16px', cursor: 'pointer' }}>Update now</button>
            <button onClick={() => setUpdateSnoozeUntil(Date.now() + 30 * 60000)} style={{ marginTop: '10px', background: 'none', border: 'none', color: 'rgba(255,255,255,0.6)', fontSize: '13px', cursor: 'pointer', textDecoration: 'underline' }}>Later (remind me in 30 minutes)</button>
          </div>
        </div>
      )}
      {!isPublicMenuMode && (folderBackup.state === 'none' || folderBackup.state === 'needs-permission') && (
        <button onClick={turnOnFolderBackup} style={{ display: 'block', width: '100%', padding: '10px 16px', background: '#B71C1C', color: '#fff', border: 'none', fontSize: '13px', fontWeight: '800', cursor: 'pointer', textAlign: 'center' }}>
          {folderBackup.state === 'none'
            ? '⚠ Automatic backup is OFF — data is only inside this app. Tap here to choose a backup folder on this computer.'
            : '⚠ Automatic backup is paused — tap here and choose "Allow" to resume saving to the backup folder.'}
        </button>
      )}
      {!isPublicMenuMode && <header style={{ background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', padding: '16px 24px', position: 'sticky', top: 0, zIndex: 100 }}>
        <div style={{ maxWidth: '1400px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ fontSize: '32px' }}>☕</div>
            <div>
              <h1 style={{ margin: 0, fontSize: '22px', color: '#fff', fontWeight: '700' }}>{settings.cafeName}</h1>
              <p style={{ margin: 0, fontSize: '11px', color: '#ffe0d6' }}>{settings.tagline}</p>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ background: 'rgba(255,255,255,0.25)', padding: '6px 12px', borderRadius: '16px', color: '#fff', fontSize: '12px', fontWeight: '800' }}>
                🧾 {todayOrders.length} orders · ₹{todayRevenue.toFixed(0)}
              </div>
              {Object.values(tableStatus).filter(v => v === 'occupied').length > 0 && (
                <div style={{ background: 'rgba(230,74,25,0.5)', padding: '6px 12px', borderRadius: '16px', color: '#fff', fontSize: '12px', fontWeight: '800' }}>
                  🪑 {Object.values(tableStatus).filter(v => v === 'occupied').length}/{Object.keys(tableStatus).length} tables
                </div>
              )}
              {orders.filter(o => (o.status || '') !== 'delivered' && (o.status || '') !== 'ready').length > 0 && (
                <button onClick={() => { setActiveTab('kitchen'); setKitchenAlertActive(false); }} style={{ background: kitchenAlertActive ? '#fff' : 'rgba(255,255,255,0.2)', color: kitchenAlertActive ? '#E64A19' : '#fff', border: kitchenAlertActive ? '2px solid #E64A19' : 'none', padding: '6px 12px', borderRadius: '16px', fontSize: '12px', fontWeight: '800', cursor: 'pointer' }}>
                  👨‍🍳 {orders.filter(o => (o.status || '') !== 'delivered' && !o.kitchenDone).length} in kitchen{kitchenAlertActive ? ' 🔔' : ''}
                </button>
              )}
            </div>
            {/* Sync status dot */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(255,255,255,0.15)', padding: '6px 12px', borderRadius: '16px' }}>
              <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: syncStatus === 'connected' ? '#69F0AE' : syncStatus === 'syncing' ? '#FFD54F' : '#EF5350', boxShadow: syncStatus === 'connected' ? '0 0 6px #69F0AE' : syncStatus === 'offline' ? '0 0 6px #EF5350' : 'none' }} />
              <span style={{ fontSize: '11px', fontWeight: '700', color: '#fff' }}>{syncStatus === 'connected' ? (IS_PUBLIC_MENU ? 'Live' : 'On device') : syncStatus === 'syncing' ? 'Syncing…' : 'Offline'}</span>
              {queueCount > 0 && <span style={{ fontSize: '10px', fontWeight: '800', background: '#FF7043', color: '#fff', borderRadius: '8px', padding: '1px 6px', marginLeft: '2px' }} title="Orders saved locally — will sync when online">{queueCount} queued</span>}
            </div>
            {/* DataGuard + AutoBrain health badge */}
            <button onClick={() => { setActiveTab('monitor'); }} title="DataGuard + AutoBrain — click to open Monitor" style={{ background: systemHealth.status === 'healthy' ? 'rgba(105,240,174,0.2)' : systemHealth.status === 'critical' ? 'rgba(239,83,80,0.3)' : 'rgba(255,213,79,0.2)', border: 'none', padding: '6px 10px', borderRadius: '16px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px' }}>
              <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: systemHealth.status === 'healthy' ? '#69F0AE' : systemHealth.status === 'critical' ? '#EF5350' : '#FFD54F', boxShadow: systemHealth.status !== 'healthy' ? '0 0 8px currentColor' : 'none' }} />
              <span style={{ fontSize: '10px', fontWeight: '800', color: '#fff' }}>
                {systemHealth.status === 'healthy' ? '🛡🧠' : systemHealth.status === 'critical' ? '🚨 Alert' : '⚠ Watch'}
              </span>
              {brainStatus === 'running' && <span style={{ fontSize: '9px', color: '#CE93D8', fontWeight: '800' }}>scanning…</span>}
              {brainStatus === 'fixed' && <span style={{ fontSize: '9px', color: '#69F0AE', fontWeight: '800' }}>fixed!</span>}
            </button>
            {syncStatus === 'offline' && (
              <button onClick={forceRefresh} style={{ background: '#EF5350', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: '16px', cursor: 'pointer', fontSize: '11px', fontWeight: '800' }}>↺ Retry</button>
            )}
            <button onClick={handleLogout} style={{ background: 'rgba(255,255,255,0.2)', color: '#fff', border: '1px solid rgba(255,255,255,0.4)', padding: '6px 14px', borderRadius: '16px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>Logout</button>
          </div>
        </div>
      </header>}

      {mustChangePassword && <ChangeManagerPassword forced onDone={() => setMustChangePassword(false)} />}
      {managerGate && <ManagerApproval reason={managerGate.reason} onResult={(ok) => { managerGate.resolve(ok); setManagerGate(null); }} />}
      {/* Manager PIN unlock dialog */}
      {showManagerPinDialog && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000 }}>
          <div style={{ background: '#0A1929', border: '2px solid #FC8019', borderRadius: '16px', padding: '32px', width: '300px', textAlign: 'center' }}>
            <div style={{ fontSize: '32px', marginBottom: '8px' }}>🔒</div>
            <div style={{ fontSize: '18px', fontWeight: '900', color: '#fff', marginBottom: '4px' }}>Manager Access</div>
            <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginBottom: '20px' }}>Enter manager password</div>
            <input type="password" value={managerPinInput} onChange={e => setManagerPinInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { unlockManager(); } }}
              placeholder="Password" autoFocus
              style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1.5px solid rgba(255,255,255,0.2)', background: '#122B45', color: '#fff', fontSize: '16px', textAlign: 'center', boxSizing: 'border-box', marginBottom: '12px' }} />
            <div style={{ display: 'flex', gap: '10px' }}>
              <button onClick={() => { setShowManagerPinDialog(false); setManagerPinInput(''); }} style={{ flex: 1, padding: '12px', borderRadius: '8px', border: '1.5px solid rgba(255,255,255,0.2)', background: 'transparent', color: '#fff', fontWeight: '700', cursor: 'pointer', fontSize: '14px' }}>Cancel</button>
              <button onClick={() => { unlockManager(); }} style={{ flex: 1, padding: '12px', borderRadius: '8px', border: 'none', background: '#FC8019', color: '#fff', fontWeight: '800', cursor: 'pointer', fontSize: '14px' }}>Unlock</button>
            </div>
          </div>
        </div>
      )}

      {!isPublicMenuMode && <nav style={{ background: '#0A1929', display: 'flex', borderBottom: '2px solid rgba(255,255,255,0.08)', padding: '0 12px', overflowX: 'auto', gap: '4px', boxShadow: '0 2px 12px rgba(0,0,0,0.4)', alignItems: 'center' }}>
        {[
          { id: 'order', icon: '🛒', label: 'New Order', staffVisible: true },
          { id: 'kitchen', icon: '👨‍🍳', label: 'Kitchen', staffVisible: true },
          { id: 'bills', icon: '🧾', label: 'Bills', staffVisible: true },
          { id: 'stockmessage', icon: '📲', label: 'Stock Message', staffVisible: true },
          { id: 'summary', icon: '💼', label: 'Summary', staffVisible: false },
          { id: 'menu', icon: '🍽️', label: 'Menu', staffVisible: false },
          { id: 'customers', icon: '👥', label: 'Customers', staffVisible: false },
          { id: 'monitor', icon: '🔍', label: 'Monitor', staffVisible: false },
          { id: 'settings', icon: '⚙️', label: 'Settings', staffVisible: false },
        ].filter(tab => !staffMode || tab.staffVisible).map(tab => {
          const pendingCount = tab.id === 'kitchen'
            ? orders.filter(o => (o.status || 'new') !== 'delivered' && (o.status || 'new') !== 'served').length
            : 0;
          return (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)} style={{ padding: '14px 18px', border: 'none', background: activeTab === tab.id ? 'rgba(252,128,25,0.12)' : 'transparent', color: activeTab === tab.id ? '#FC8019' : 'rgba(255,255,255,0.65)', cursor: 'pointer', fontSize: staffMode ? '14px' : '12px', fontWeight: activeTab === tab.id ? '800' : '600', borderBottom: activeTab === tab.id ? '3px solid #FC8019' : '3px solid transparent', borderRadius: '4px 4px 0 0', whiteSpace: 'nowrap', position: 'relative', transition: 'all 0.15s' }}>
              {tab.icon} {tab.label}
              {pendingCount > 0 && (
                <span style={{ position: 'absolute', top: '8px', right: '4px', background: '#E64A19', color: '#fff', borderRadius: '50%', width: '18px', height: '18px', fontSize: '10px', fontWeight: '800', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{pendingCount}</span>
              )}
            </button>
          );
        })}
        {/* View mode toggle + Manager mode toggle */}
        <div style={{ marginLeft: 'auto', flexShrink: 0, paddingLeft: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
          <div style={{ display: 'flex', border: '1.5px solid rgba(255,255,255,0.15)', borderRadius: '8px', overflow: 'hidden' }}>
            {[['mobile','📱'],['desktop','🖥️'],['auto','⚡']].map(([mode, icon]) => (
              <button key={mode} onClick={() => setViewMode(mode)} title={mode === 'auto' ? 'Auto (follows screen size)' : `Force ${mode} view`} style={{ padding: '6px 10px', border: 'none', background: viewModeOverride === mode ? '#FC8019' : 'transparent', color: viewModeOverride === mode ? '#fff' : 'rgba(255,255,255,0.45)', cursor: 'pointer', fontSize: '13px' }}>{icon}</button>
            ))}
          </div>
          {staffMode
            ? <>
                <span style={{ fontSize: '11px', fontWeight: '700', color: '#FFD54F', padding: '4px 8px', background: 'rgba(255,213,79,0.1)', borderRadius: '6px', border: '1px solid rgba(255,213,79,0.3)' }}>👤 Staff</span>
                <button onClick={() => setShowManagerPinDialog(true)} style={{ padding: '8px 14px', border: '1.5px solid rgba(255,255,255,0.2)', background: 'transparent', color: 'rgba(255,255,255,0.45)', borderRadius: '8px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap' }}>🔒 Manager</button>
              </>
            : <>
                <span style={{ fontSize: '11px', fontWeight: '700', color: '#69F0AE', padding: '4px 8px', background: 'rgba(105,240,174,0.1)', borderRadius: '6px', border: '1px solid rgba(105,240,174,0.3)' }}>🔓 Manager</span>
                <button onClick={() => { setStaffMode(true); if (!['order','kitchen','bills','stockmessage'].includes(activeTab)) setActiveTab('order'); }} style={{ padding: '8px 14px', border: '1.5px solid rgba(255,255,255,0.2)', background: 'transparent', color: 'rgba(255,255,255,0.45)', borderRadius: '8px', fontSize: '12px', fontWeight: '700', cursor: 'pointer', whiteSpace: 'nowrap' }}>Staff Mode</button>
              </>
          }
        </div>
      </nav>}

      {!isPublicMenuMode && <StockReminder hidden={activeTab === 'stockmessage'} onOpen={() => setActiveTab('stockmessage')} />}

      <div style={{ maxWidth: isPublicMenuMode ? '100%' : '1400px', margin: '0 auto', padding: isPublicMenuMode ? '0' : isMobile ? '12px' : '24px', boxSizing: 'border-box' }}>

        {activeTab === 'order' && (
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'minmax(0, 1fr) 420px', gap: '24px', paddingBottom: isMobile ? '90px' : '0' }}>
            <div>
              {/* ── FEATURE 12: HIGH-VISIBILITY ADD TO ACTIVE TABLE ── */}
              {Object.entries(tableStatus).some(([,v]) => v === 'occupied') && (
                <div style={{ background: 'linear-gradient(135deg, #E64A19, #FC8019)', borderRadius: '14px', padding: '14px 18px', marginBottom: '18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px', boxShadow: '0 4px 16px rgba(230,74,25,0.35)' }}>
                  <div>
                    <div style={{ fontSize: '16px', fontWeight: '900', color: '#fff' }}>➕ Add Items to Active Table</div>
                    <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.85)', fontWeight: '700', marginTop: '2px' }}>Tap a table button to load order and add items</div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {tableNumbers.filter(t => tableStatus[t] === 'occupied').map(t => (
                      <button key={t} onClick={() => {
                        setSelectedTable(t);
                        setCurrentOrder([]);
                      }} style={{ padding: '8px 18px', background: '#fff', color: '#E64A19', border: 'none', borderRadius: '8px', fontWeight: '900', fontSize: '15px', cursor: 'pointer', boxShadow: '0 2px 6px rgba(0,0,0,0.2)' }}>
                        🔴 {tName(t)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* TABLE STATUS GRID */}
              <div style={{ display: 'flex', gap: '10px', marginBottom: '10px', flexWrap: 'wrap' }}>
                {tableNumbers.map(t => {
                  const occupied = tableStatus[t] === 'occupied';
                  const isSelected = selectedTable === t;
                  return (
                    <div key={t} onClick={() => {
                      if (isSelected) { setSelectedTable(null); setCurrentOrder([]); }
                      else { setSelectedTable(t); setCurrentOrder([]); }
                    }}
                      style={{ flex: '1', minWidth: '90px', background: isSelected ? '#FC8019' : occupied ? '#1a0a00' : '#0d1f0d', border: `2px solid ${isSelected ? '#fff' : occupied ? '#FC8019' : '#4CAF50'}`, borderRadius: '12px', padding: '12px 8px', textAlign: 'center', cursor: 'pointer', transition: 'all 0.15s', position: 'relative' }}>
                      <div style={{ fontSize: '22px', marginBottom: '4px' }}>{isSelected ? '✅' : occupied ? '🔴' : '🟢'}</div>
                      <div style={{ fontSize: '14px', fontWeight: '900', color: '#fff' }}>{tName(t)}</div>
                      {occupied && !isSelected ? (() => {
                        const openBills = orders.filter(o => String(o.tableNumber) === String(t) && (o.status||'new') !== 'delivered');
                        const sumOf = (o) => (o.items||[]).reduce((s,i)=>s+(i.price||0)*(i.quantity||1),0);
                        const billTotal = openBills.reduce((s, o) => s + sumOf(o), 0);
                        const due = openBills.filter(o => o.paymentStatus !== 'paid').reduce((s, o) => s + sumOf(o), 0);
                        return (
                          <>
                            <div style={{ fontSize: '13px', fontWeight: '900', color: '#FC8019', marginTop: '2px' }}>₹{billTotal}</div>
                            {due > 0 && due < billTotal && <div style={{ fontSize: '10px', fontWeight: '800', color: '#FF8A80' }}>₹{due} due</div>}
                            {due === 0 && billTotal > 0 && <div style={{ fontSize: '10px', fontWeight: '800', color: '#69F0AE' }}>paid</div>}
                            <div style={{ fontSize: '10px', fontWeight: '700', color: 'rgba(255,255,255,0.5)', marginTop: '1px' }}>tap to add</div>
                          </>
                        );
                      })() : (
                        <div style={{ fontSize: '11px', fontWeight: '700', color: isSelected ? 'rgba(255,255,255,0.9)' : '#69F0AE', marginTop: '2px' }}>{isSelected ? 'Ordering' : 'Free'}</div>
                      )}
                      {occupied && !isSelected && (
                        <button onClick={(e) => { e.stopPropagation(); freeUpTable(t); }}
                          style={{ marginTop: '6px', fontSize: '9px', fontWeight: '800', background: 'rgba(230,74,25,0.3)', color: '#FC8019', border: '1px solid #FC8019', borderRadius: '4px', padding: '2px 8px', cursor: 'pointer' }}>
                          Free Up
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              {/* TAKEAWAY + WAITING ROW */}
              <div style={{ display: 'flex', gap: '10px', marginBottom: '16px' }}>
                <div onClick={() => setSelectedTable(selectedTable === 'T/A' ? null : 'T/A')}
                  style={{ flex: '1', background: selectedTable === 'T/A' ? '#FC8019' : 'rgba(33,150,243,0.12)', border: `2px solid ${selectedTable === 'T/A' ? '#E64A19' : '#2196F3'}`, borderRadius: '10px', padding: '10px', textAlign: 'center', cursor: 'pointer' }}>
                  <div style={{ fontSize: '18px' }}>{selectedTable === 'T/A' ? '✅' : '📦'}</div>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>{tName('T/A')}</div>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: selectedTable === 'T/A' ? '#fff' : '#90CAF9' }}>{selectedTable === 'T/A' ? 'Selected' : 'Token'}</div>
                </div>
                <div onClick={() => setSelectedTable(selectedTable === 'WAIT' ? null : 'WAIT')}
                  style={{ flex: '1', background: selectedTable === 'WAIT' ? '#9C27B0' : 'rgba(156,39,176,0.12)', border: `2px solid ${selectedTable === 'WAIT' ? '#7B1FA2' : '#CE93D8'}`, borderRadius: '10px', padding: '10px', textAlign: 'center', cursor: 'pointer' }}>
                  <div style={{ fontSize: '18px' }}>{selectedTable === 'WAIT' ? '✅' : '🎫'}</div>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>Waiting</div>
                  <div style={{ fontSize: '11px', fontWeight: '700', color: selectedTable === 'WAIT' ? '#fff' : '#CE93D8' }}>{selectedTable === 'WAIT' ? 'Selected' : 'Token'}</div>
                </div>
              </div>

              {/* ── WAITING QUEUE PANEL ── */}
              {(() => {
                const MAX_WAIT = 5;
                const slots = Array.from({ length: MAX_WAIT }, (_, i) => waitingQueue.find(w => w.tokenNum === i + 1) || null);
                const addToWaiting = (tokenNum) => {
                  const name = window.prompt(`Customer name for Token #${tokenNum} (optional)`) ?? '';
                  if (name === null) return;
                  const entry = { id: Date.now(), tokenNum, name: name.trim(), joinedAt: new Date().toISOString() };
                  const next = [...waitingQueue.filter(w => w.tokenNum !== tokenNum), entry];
                  setWaitingQueue(next); saveWaitingQueueToCloud(next);
                };
                const removeFromWaiting = (tokenNum) => {
                  const next = waitingQueue.filter(w => w.tokenNum !== tokenNum);
                  setWaitingQueue(next); saveWaitingQueueToCloud(next);
                };
                const seatCustomer = (entry) => {
                  const tableChoice = window.prompt(`Seat Token #${entry.tokenNum}${entry.name ? ' (' + entry.name + ')' : ''} at which table? (Enter table number)`);
                  if (!tableChoice) return;
                  removeFromWaiting(entry.tokenNum);
                  const t = parseInt(tableChoice);
                  if (t) setSelectedTable(t);
                };
                return (
                  <div style={{ marginBottom: '16px', background: '#0d1f35', border: '1.5px solid rgba(156,39,176,0.4)', borderRadius: '12px', padding: '12px 14px' }}>
                    <div style={{ fontSize: '13px', fontWeight: '900', color: '#CE93D8', marginBottom: '10px' }}>🎫 Waiting Queue</div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      {slots.map((entry, i) => {
                        const tokenNum = i + 1;
                        const mins = entry ? Math.floor((Date.now() - new Date(entry.joinedAt)) / 60000) : 0;
                        return entry ? (
                          <div key={tokenNum} style={{ flex: '1', minWidth: '80px', background: 'rgba(156,39,176,0.15)', border: '1.5px solid #9C27B0', borderRadius: '10px', padding: '8px', textAlign: 'center' }}>
                            <div style={{ fontSize: '16px', fontWeight: '900', color: '#CE93D8' }}>#{tokenNum}</div>
                            <div style={{ fontSize: '11px', fontWeight: '700', color: '#fff', marginTop: '2px', maxWidth: '80px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.name || 'Guest'}</div>
                            <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.45)', marginTop: '2px' }}>{mins}m wait</div>
                            <button onClick={() => seatCustomer(entry)} style={{ marginTop: '5px', width: '100%', padding: '4px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '5px', fontSize: '10px', fontWeight: '800', cursor: 'pointer' }}>Seat 🪑</button>
                            <button onClick={() => removeFromWaiting(tokenNum)} style={{ marginTop: '3px', width: '100%', padding: '3px', background: 'rgba(244,67,54,0.2)', color: '#ef9a9a', border: '1px solid #f44336', borderRadius: '5px', fontSize: '10px', fontWeight: '700', cursor: 'pointer' }}>Remove</button>
                          </div>
                        ) : (
                          <div key={tokenNum} onClick={() => addToWaiting(tokenNum)} style={{ flex: '1', minWidth: '80px', background: 'rgba(255,255,255,0.04)', border: '1.5px dashed rgba(156,39,176,0.3)', borderRadius: '10px', padding: '8px', textAlign: 'center', cursor: 'pointer' }}>
                            <div style={{ fontSize: '20px', color: 'rgba(206,147,216,0.3)' }}>+</div>
                            <div style={{ fontSize: '11px', fontWeight: '700', color: 'rgba(206,147,216,0.4)', marginTop: '2px' }}>Token {tokenNum}</div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* ── CURRENT BILL PANEL — shown when an occupied table is selected ── */}
              {selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT' && tableStatus[selectedTable] === 'occupied' && (() => {
                const openBills = orders.filter(o => String(o.tableNumber) === String(selectedTable) && (o.status || '') !== 'delivered')
                  .sort((a, b) => (a.timestamp || '') < (b.timestamp || '') ? -1 : 1);
                if (openBills.length === 0) return null;
                const hasUnpaid = openBills.some(o => o.paymentStatus !== 'paid');
                return (
                  <div style={{ background: '#0d1f35', border: '2px solid #FC8019', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px' }}>
                    <div style={{ fontSize: '14px', fontWeight: '900', color: '#FC8019', marginBottom: '10px' }}>📋 Current Bill — {tName(selectedTable)}</div>
                    {openBills.map((bill, n) => {
                      const billTotal = (bill.items || []).reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0);
                      const paid = bill.paymentStatus === 'paid';
                      return (
                        <div key={bill.id} style={{ borderTop: n > 0 ? '1px dashed rgba(255,255,255,0.15)' : 'none', paddingTop: n > 0 ? '10px' : 0, marginTop: n > 0 ? '10px' : 0 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                            <div style={{ fontSize: '12px', fontWeight: '800', color: 'rgba(255,255,255,0.7)' }}>
                              {openBills.length > 1 ? (n === 0 ? 'Bill 1' : `Bill ${n + 1} · added later`) : 'Bill'}{bill.kotNumber ? ` · KOT #${bill.kotNumber}` : ''}
                              {(bill.editHistory || []).length > 0 && <span style={{ color: '#FFD54F', marginLeft: '6px' }}>· ✏️ updated</span>}
                            </div>
                            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                              {!paid && <button onClick={() => { setEditingOrderId(bill.id); setEditingOrderItems(editableItems(bill)); }} style={{ padding: '4px 12px', background: 'rgba(33,150,243,0.2)', color: '#90CAF9', border: '1px solid rgba(33,150,243,0.5)', borderRadius: '6px', fontSize: '12px', fontWeight: '800', cursor: 'pointer' }}>✏️ Edit Items</button>}
                              <div style={{ fontSize: '13px', fontWeight: '900', color: '#fff', background: paid ? '#1B5E20' : '#B71C1C', padding: '3px 12px', borderRadius: '20px' }}>
                                {paid ? '✅ PAID' : '🔴 PENDING'} · ₹{billTotal}
                              </div>
                            </div>
                          </div>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                            {(bill.items || []).map((item, idx) => (
                              <span key={idx} style={{ background: 'rgba(252,128,25,0.12)', border: '1px solid rgba(252,128,25,0.3)', borderRadius: '8px', padding: '4px 10px', fontSize: '12px', fontWeight: '700', color: '#c8e0f4' }}>
                                {item.emoji} {item.name} ×{item.quantity}{(item.servedQty || 0) >= (item.quantity || 1) ? ' ✓' : ''}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    <div style={{ marginTop: '10px', fontSize: '11px', color: 'rgba(255,255,255,0.45)', fontWeight: '600' }}>
                      ➕ {hasUnpaid ? 'Select new items below to add to the pending bill' : 'Bill is paid — new items below will go on a separate pending bill'}
                    </div>
                  </div>
                );
              })()}

              <div style={{ position: 'relative', marginBottom: '14px' }}>
                <span style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', fontSize: '18px', pointerEvents: 'none' }}>🔍</span>
                <input
                  type="text"
                  value={menuSearch}
                  onChange={e => setMenuSearch(e.target.value)}
                  placeholder="Search item..."
                  style={{ width: '100%', padding: '14px 14px 14px 44px', borderRadius: '12px', border: '2px solid rgba(255,255,255,0.12)', background: '#122B45', color: '#fff', fontSize: '16px', fontWeight: '600', boxSizing: 'border-box', outline: 'none' }}
                />
                {menuSearch && (
                  <button onClick={() => setMenuSearch('')} style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: '50%', width: '26px', height: '26px', color: '#fff', fontSize: '14px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
                )}
              </div>
              <TodaySpecialBand special={todaySpecial} search={menuSearch} group={groupMenuOptions} order={currentOrder} onAdd={addToOrder} askManager={requireManager} isMobile={isMobile} />
              {!menuSearch && <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', flexWrap: 'wrap' }}>
                {categories.map(cat => (
                  <button key={cat} onClick={() => setSelectedCategory(cat)} style={{ padding: '8px 16px', borderRadius: '20px', border: selectedCategory === cat ? 'none' : '1.5px solid rgba(255,255,255,0.2)', background: selectedCategory === cat ? '#FC8019' : '#122B45', color: selectedCategory === cat ? '#fff' : '#c8e0f4', fontWeight: '800', fontSize: '13px', cursor: 'pointer' }}>{cat}</button>
                ))}
              </div>}
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(150px, 1fr))', gap: isMobile ? '10px' : '12px' }}>
                {groupMenuOptions(filteredItems).map(item => {
                  return (
                    <div key={item.id} onClick={() => addToOrder(item)} style={{ background: item.outOfStock ? 'rgba(18,43,69,0.5)' : '#122B45', padding: isMobile ? '14px 10px' : '16px', borderRadius: '12px', cursor: item.outOfStock ? 'not-allowed' : 'pointer', textAlign: 'center', border: '1px solid rgba(255,255,255,0.08)', opacity: item.outOfStock ? 0.5 : 1, position: 'relative' }}>
                      {isMobile && currentOrder.find(o => o.id === item.id) && <span style={{ position: 'absolute', top: '6px', right: '6px', background: '#FC8019', color: '#fff', borderRadius: '50%', width: '20px', height: '20px', fontSize: '11px', fontWeight: '800', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{currentOrder.find(o => o.id === item.id).quantity}</span>}
                      <div style={{ fontSize: isMobile ? '30px' : '36px', marginBottom: '6px', opacity: item.outOfStock ? 0.4 : 1 }}>{item.emoji}</div>
                      <div style={{ fontSize: isMobile ? '12px' : '13px', fontWeight: '700', color: '#fff', marginBottom: '4px', minHeight: isMobile ? '30px' : '36px' }}>{item.name}{item.outOfStock ? ' 🚫' : ''}</div>
                      {item.groupOptions && <div style={{ fontSize: '10px', fontWeight: '700', color: '#8fb8dc', marginBottom: '2px' }}>{item.groupOptions.map(o => o.label).join(' / ')}</div>}
                      <div style={{ fontSize: '15px', color: '#FC8019', fontWeight: '800' }}>{item.priceLabel || `₹${item.price}`}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Mobile: floating cart button */}
            {isMobile && (
              <button onClick={() => setShowMobileCart(true)} style={{ position: 'fixed', bottom: '16px', left: '16px', right: '16px', zIndex: 500, padding: '16px', background: currentOrder.length > 0 ? 'linear-gradient(135deg,#4CAF50,#2E7D32)' : '#122B45', color: '#fff', border: currentOrder.length > 0 ? 'none' : '2px solid rgba(255,255,255,0.2)', borderRadius: '14px', fontWeight: '900', fontSize: '16px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between', boxShadow: '0 4px 20px rgba(0,0,0,0.5)' }}>
                <span>🛒 {currentOrder.length > 0 ? `${currentOrder.reduce((s,i)=>s+i.quantity,0)} items` : 'Cart'}</span>
                {currentOrder.length > 0 && <span style={{ background: 'rgba(255,255,255,0.2)', padding: '4px 14px', borderRadius: '20px' }}>₹{total.toFixed(0)}</span>}
              </button>
            )}
            <div style={isMobile ? { position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: '#0A1929', zIndex: 600, overflowY: 'auto', display: showMobileCart ? 'block' : 'none' } : { background: '#122B45', borderRadius: '12px', padding: '20px', height: 'fit-content', position: 'sticky', top: '100px', maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' }}>
            {isMobile && <div style={{ background: '#122B45', padding: '16px 20px', display: 'flex', alignItems: 'center', gap: '12px', borderBottom: '1px solid rgba(255,255,255,0.1)', position: 'sticky', top: 0, zIndex: 10, marginBottom: '12px' }}>
              <button onClick={() => setShowMobileCart(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '28px', cursor: 'pointer', padding: '0 4px', lineHeight: 1 }}>←</button>
              <span style={{ fontSize: '18px', fontWeight: '900', color: '#fff', flex: 1 }}>🛒 Order</span>
              {selectedTable && <span style={{ background: selectedTable === 'WAIT' ? '#9C27B0' : '#FC8019', color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '800' }}>{selectedTable === 'T/A' ? '📦 T/A' : selectedTable === 'WAIT' ? '🎫 Waiting' : `🪑 Table ${selectedTable}`}</span>}
            </div>}
            <div style={isMobile ? { padding: '0 16px 100px' } : {}}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '700', color: '#fff' }}>🛒 Current Order ({currentOrder.length})</h3>
                {selectedTable && <span style={{ background: selectedTable === 'WAIT' ? '#9C27B0' : '#FC8019', color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '800' }}>{selectedTable === 'T/A' ? '📦 Takeaway' : selectedTable === 'WAIT' ? '🎫 Waiting' : `🪑 Table ${selectedTable}`}</span>}
              </div>
              {selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT' && tableStatus[selectedTable] === 'occupied' && currentOrder.length > 0 && (
                <div style={{ background: 'rgba(252,128,25,0.12)', border: '1.5px solid #FC8019', borderRadius: '8px', padding: '8px 12px', marginBottom: '10px', fontSize: '12px', fontWeight: '700', color: '#FC8019' }}>
                  ➕ Adding more items to Table {selectedTable} — existing order loaded
                </div>
              )}
              <input type="tel" placeholder="Customer phone" value={customerPhone} onChange={(e) => handlePhoneChange(e.target.value)} style={{ width: '100%', padding: '10px', fontSize: '14px', border: '2px solid #FC8019', borderRadius: '8px', marginBottom: '10px', boxSizing: 'border-box', background: '#1a3a5c', color: '#fff' }} />
              <input type="text" placeholder="Customer name" value={customerName} onChange={(e) => setCustomerName(e.target.value)} style={{ width: '100%', padding: '10px', fontSize: '14px', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', marginBottom: '12px', boxSizing: 'border-box', background: '#1a3a5c', color: '#fff' }} />

              {customerData && (
                <>
                  <div style={{ background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', padding: '12px', borderRadius: '8px', marginBottom: '10px', color: '#fff' }}>
                    <div style={{ fontSize: '14px', fontWeight: '700' }}>👋 {customerData.name || 'Customer'}</div>
                    <div style={{ fontSize: '11px', opacity: 1 }}>📱 {customerData.phone}</div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginBottom: '10px' }}>
                    <div style={{ background: 'rgba(76,175,80,0.15)', padding: '8px', borderRadius: '6px', textAlign: 'center', border: '1px solid rgba(76,175,80,0.3)' }}>
                      <div style={{ fontSize: '10px', color: '#c8e0f4' }}>Points</div>
                      <div style={{ fontSize: '16px', fontWeight: '700', color: '#4CAF50' }}>{customerData.loyaltyPoints || 0}</div>
                    </div>
                    <div style={{ background: 'rgba(33,150,243,0.15)', padding: '8px', borderRadius: '6px', textAlign: 'center', border: '1px solid rgba(33,150,243,0.3)' }}>
                      <div style={{ fontSize: '10px', color: '#c8e0f4' }}>Visits</div>
                      <div style={{ fontSize: '16px', fontWeight: '700', color: '#90CAF9' }}>{customerData.totalOrders}</div>
                    </div>
                    <div style={{ background: 'rgba(252,128,25,0.15)', padding: '8px', borderRadius: '6px', textAlign: 'center', border: '1px solid rgba(252,128,25,0.3)' }}>
                      <div style={{ fontSize: '10px', color: '#c8e0f4' }}>Spent</div>
                      <div style={{ fontSize: '14px', fontWeight: '700', color: '#FC8019' }}>₹{customerData.totalSpent}</div>
                    </div>
                  </div>
                  {aiRec && (
                    <div style={{ background: 'linear-gradient(135deg, #9C27B0 0%, #673AB7 100%)', padding: '10px', borderRadius: '8px', marginBottom: '10px', color: '#fff' }}>
                      <div style={{ fontSize: '10px', fontWeight: '700' }}>🤖 AI SUGGESTION</div>
                      <div style={{ fontSize: '12px', fontWeight: '700', marginTop: '4px' }}>{aiRec.message}</div>
                    </div>
                  )}
                </>
              )}

              <div style={{ maxHeight: '250px', overflowY: 'auto', marginBottom: '12px' }}>
                {currentOrder.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '30px 20px', color: '#c8e0f4' }}>
                    <div style={{ fontSize: '48px' }}>🛒</div>
                    <p style={{ fontSize: '13px' }}>No items yet</p>
                  </div>
                ) : (
                  (parcelLine ? foodLines(currentOrder) : currentOrder).map(item => (
                    <div key={item.id} style={{ padding: '10px', background: '#0F2236', borderRadius: '8px', marginBottom: '6px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                        <span style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>{item.emoji} {item.name}</span>
                        <button onClick={() => removeFromOrder(item.id)} style={{ background: 'none', border: 'none', color: '#E64A19', cursor: 'pointer', fontSize: '18px', fontWeight: '700' }}>×</button>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                          <button onClick={() => updateQuantity(item.id, item.quantity - 1)} style={{ width: '24px', height: '24px', borderRadius: '4px', border: '1px solid #FC8019', background: '#fff', color: '#FC8019', cursor: 'pointer', fontWeight: '700' }}>−</button>
                          <span style={{ minWidth: '20px', textAlign: 'center', fontWeight: '700', fontSize: '14px', color: '#fff' }}>{item.quantity}</span>
                          <button onClick={() => updateQuantity(item.id, item.quantity + 1)} style={{ width: '24px', height: '24px', borderRadius: '4px', border: '1px solid #FC8019', background: '#FC8019', color: '#fff', cursor: 'pointer', fontWeight: '700' }}>+</button>
                        </div>
                        <span style={{ fontWeight: '700', fontSize: '14px', color: '#FC8019' }}>₹{item.price * item.quantity}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
              {parcelLine && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', padding: '10px', background: 'rgba(33,150,243,0.14)', border: '1px solid rgba(33,150,243,0.5)', borderRadius: '8px', marginBottom: '12px', fontSize: '13px', fontWeight: '800', color: '#fff' }}>
                  <span>📦 Parcel Charge (₹{PARCEL_CHARGE} × {parcelLine.quantity})</span><span style={{ color: '#FC8019' }}>₹{parcelTotal}</span>
                </div>
              )}

              {currentOrder.length > 0 && (
                <>
                  <div style={{ marginBottom: '10px', padding: '10px', background: '#0F2236', borderRadius: '8px' }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#FFD54F' }}>💰 Manual Discount</label>
                    {staffMode && !discountUnlocked ? (
                      <button onClick={async () => { if (await requireManager('give a discount')) setDiscountUnlocked(true); }} style={{ display: 'block', width: '100%', marginTop: '4px', padding: '7px', background: 'rgba(255,213,79,0.1)', color: '#FFD54F', border: '1px dashed rgba(255,213,79,0.5)', borderRadius: '4px', fontSize: '12px', fontWeight: '700', cursor: 'pointer' }}>🔒 Discount needs the manager's password</button>
                    ) : (
                    <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                      <select value={manualDiscountType} onChange={(e) => setManualDiscountType(e.target.value)} style={{ padding: '6px', borderRadius: '4px', border: '1px solid rgba(255,255,255,0.2)', fontSize: '12px', background: '#1a3a5c', color: '#fff' }}>
                        <option value="flat">₹</option><option value="percent">%</option>
                      </select>
                      <input type="number" value={manualDiscountValue} onChange={(e) => setManualDiscountValue(e.target.value)} placeholder="0" style={{ flex: 1, padding: '6px', borderRadius: '4px', border: '1px solid rgba(255,255,255,0.2)', fontSize: '12px', background: '#1a3a5c', color: '#fff' }} />
                    </div>
                    )}
                  </div>
                  <div style={{ borderTop: '1px dashed rgba(255,255,255,0.2)', paddingTop: '10px', marginBottom: '12px', fontSize: '12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#c8e0f4' }}><span>Subtotal</span><span>₹{subtotal}</span></div>
                    {totalDiscount > 0 && <div style={{ display: 'flex', justifyContent: 'space-between', color: '#E64A19' }}><span>Discount</span><span>-₹{totalDiscount.toFixed(0)}</span></div>}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '18px', fontWeight: '700', marginTop: '6px', color: '#fff' }}><span>TOTAL</span><span>₹{total.toFixed(0)}</span></div>
                  </div>
                  <div style={{ marginBottom: '10px', padding: '10px', background: '#0F2236', borderRadius: '8px' }}>
                    <label style={{ fontSize: '11px', fontWeight: '700', color: '#FFD54F', display: 'block', marginBottom: '4px' }}>📝 Special Instructions</label>
                    <input type="text" value={specialInstructions} onChange={e => setSpecialInstructions(e.target.value)} placeholder="e.g. Less sugar, extra ice, no onion..." style={{ width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.15)', fontSize: '12px', background: '#1a3a5c', color: '#fff', boxSizing: 'border-box' }} />
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '4px', marginBottom: '10px' }}>
                    {['cash', 'card', 'upi', 'split'].map(m => (
                      <button key={m} onClick={() => { setPaymentMethod(m); setCashReceivedInput(''); setSplitCash(''); setSplitUpi(''); }} style={{ padding: '8px', border: 'none', borderRadius: '6px', background: paymentMethod === m ? '#FC8019' : '#0F2236', color: paymentMethod === m ? '#fff' : '#c8e0f4', fontWeight: '700', cursor: 'pointer', fontSize: '11px', textTransform: 'uppercase' }}>{m === 'split' ? '✂️ Split' : m.toUpperCase()}</button>
                    ))}
                  </div>
                  {/* Change calculator for cash */}
                  {paymentMethod === 'cash' && (
                    <div style={{ marginBottom: '10px', padding: '10px', background: 'rgba(76,175,80,0.12)', borderRadius: '8px', border: '1px solid rgba(76,175,80,0.3)' }}>
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#69F0AE' }}>💵 Cash Received</label>
                      <input type="number" value={cashReceivedInput} onChange={e => setCashReceivedInput(e.target.value)} placeholder={`₹${total.toFixed(0)}`} style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #4CAF50', marginTop: '4px', fontSize: '14px', fontWeight: '700', boxSizing: 'border-box', background: '#1a3a5c', color: '#fff' }} />
                      {cashReceivedInput && parseFloat(cashReceivedInput) >= total && (
                        <div style={{ marginTop: '6px', fontSize: '15px', fontWeight: '800', color: '#2E7D32' }}>💰 Change: ₹{(parseFloat(cashReceivedInput) - total).toFixed(0)}</div>
                      )}
                      {cashReceivedInput && parseFloat(cashReceivedInput) < total && (
                        <div style={{ marginTop: '6px', fontSize: '13px', fontWeight: '700', color: '#E64A19' }}>⚠️ Short by ₹{(total - parseFloat(cashReceivedInput)).toFixed(0)}</div>
                      )}
                    </div>
                  )}
                  {/* Split payment inputs */}
                  {paymentMethod === 'split' && (
                    <div style={{ marginBottom: '10px', padding: '10px', background: 'rgba(252,128,25,0.1)', borderRadius: '8px', border: '1px solid rgba(252,128,25,0.3)' }}>
                      <label style={{ fontSize: '11px', fontWeight: '700', color: '#FC8019' }}>✂️ Split Payment (Total: ₹{total.toFixed(0)})</label>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginTop: '6px' }}>
                        <div>
                          <div style={{ fontSize: '10px', fontWeight: '700', color: '#c8e0f4', marginBottom: '3px' }}>💵 Cash</div>
                          <input type="number" value={splitCash} onChange={e => { setSplitCash(e.target.value); setSplitUpi((total - parseFloat(e.target.value || 0)).toFixed(0)); }} placeholder="0" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #FC8019', fontSize: '14px', fontWeight: '700', boxSizing: 'border-box', background: '#1a3a5c', color: '#fff' }} />
                        </div>
                        <div>
                          <div style={{ fontSize: '10px', fontWeight: '700', color: '#c8e0f4', marginBottom: '3px' }}>📱 UPI</div>
                          <input type="number" value={splitUpi} onChange={e => { setSplitUpi(e.target.value); setSplitCash((total - parseFloat(e.target.value || 0)).toFixed(0)); }} placeholder="0" style={{ width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #FC8019', fontSize: '14px', fontWeight: '700', boxSizing: 'border-box', background: '#1a3a5c', color: '#fff' }} />
                        </div>
                      </div>
                      {splitCash && splitUpi && (
                        <div style={{ marginTop: '6px', fontSize: '12px', fontWeight: '700', color: (parseFloat(splitCash||0)+parseFloat(splitUpi||0)) === total ? '#2E7D32' : '#E64A19' }}>
                          {(parseFloat(splitCash||0)+parseFloat(splitUpi||0)) === total ? '✅ Balanced' : `⚠️ Sum: ₹${(parseFloat(splitCash||0)+parseFloat(splitUpi||0)).toFixed(0)} (need ₹${total.toFixed(0)})`}
                        </div>
                      )}
                    </div>
                  )}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '8px' }}>
                    <button onClick={() => {
                      if (currentOrder.length > 0) { printBill(); return; }
                      // No new items — print the existing running order for this table
                      const runningOrder = selectedTable && selectedTable !== 'T/A' && selectedTable !== 'WAIT'
                        ? orders.find(o => String(o.tableNumber) === String(selectedTable) && (o.status||'') !== 'delivered' && isTodayOrder(o))
                        : null;
                      if (runningOrder) printBill(runningOrder);
                      else alert('No items to print');
                    }} style={{ padding: '10px', background: '#0F2236', color: '#FC8019', border: '2px solid #FC8019', borderRadius: '6px', fontWeight: '700', cursor: 'pointer', fontSize: '12px' }}>🖨️ Print</button>
                    <button onClick={sendWhatsApp} style={{ padding: '10px', background: '#25D366', color: '#fff', border: 'none', borderRadius: '6px', fontWeight: '700', cursor: 'pointer', fontSize: '12px' }}>📱 WhatsApp</button>
                  </div>
                  <button disabled={isSubmittingOrder} style={{ width: '100%', padding: isMobile ? '18px' : '14px', background: isSubmittingOrder ? '#555' : 'linear-gradient(135deg, #4CAF50 0%, #2E7D32 100%)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', cursor: isSubmittingOrder ? 'not-allowed' : 'pointer', fontSize: isMobile ? '17px' : '15px', marginBottom: '8px', opacity: isSubmittingOrder ? 0.7 : 1 }} onClick={() => { completeOrder(); if(isMobile) setShowMobileCart(false); }}>{isSubmittingOrder ? '⏳ Saving...' : pendingTableBill ? `✅ Complete & Paid • ₹${(pendingTableBillTotal + total).toFixed(0)} (₹${pendingTableBillTotal.toFixed(0)} earlier + ₹${total.toFixed(0)} new)` : `✅ Complete & Paid • ₹${total.toFixed(0)}`}</button>
                  <button disabled={isSubmittingOrder} style={{ width: '100%', padding: isMobile ? '16px' : '12px', background: isSubmittingOrder ? '#555' : 'linear-gradient(135deg, #FF9800 0%, #E65100 100%)', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', cursor: isSubmittingOrder ? 'not-allowed' : 'pointer', fontSize: isMobile ? '15px' : '14px', opacity: isSubmittingOrder ? 0.7 : 1 }} onClick={() => { placeOrderPending(); if(isMobile) setShowMobileCart(false); }}>{isSubmittingOrder ? '⏳ Saving...' : `⏳ Place Order — Pay Later • ₹${total.toFixed(0)}`}</button>
                </>
              )}
            </div>{/* end mobile padding wrapper */}
            </div>{/* end order panel */}
          </div>
        )}

        {activeTab === 'summary' && (
          <div>
            <div style={{ background: 'rgba(33,150,243,0.12)', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px', color: '#64B5F6', border: '1px solid rgba(33,150,243,0.25)' }}>
              🔄 <strong style={{ color: '#90CAF9' }}>Real-time sync:</strong> All data syncs across all devices instantly!
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
              <h2 style={{ fontSize: '24px', margin: 0, color: '#fff' }}>💼 Business Summary</h2>
              <input type="date" value={summaryDate} onChange={(e) => setSummaryDate(e.target.value)} style={{ padding: '10px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '14px', fontWeight: '700' }} />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
              <div style={{ background: 'linear-gradient(135deg, #4CAF50 0%, #388E3C 100%)', padding: '20px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '13px', opacity: 1 }}>💰 CASH</div>
                <div style={{ fontSize: '28px', fontWeight: '700' }}>₹{cashReceived.toFixed(0)}</div>
                <div style={{ fontSize: '11px', opacity: 1 }}>{selectedDateOrders.filter(o => o.paymentMethod === 'cash').length} orders</div>
              </div>
              <div style={{ background: 'linear-gradient(135deg, #2196F3 0%, #1976D2 100%)', padding: '20px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '13px', opacity: 1 }}>📱 UPI</div>
                <div style={{ fontSize: '28px', fontWeight: '700' }}>₹{upiReceived.toFixed(0)}</div>
                <div style={{ fontSize: '11px', opacity: 1 }}>{selectedDateOrders.filter(o => o.paymentMethod === 'upi').length} orders</div>
              </div>
              <div style={{ background: 'linear-gradient(135deg, #9C27B0 0%, #673AB7 100%)', padding: '20px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '13px', opacity: 1 }}>💳 CARD</div>
                <div style={{ fontSize: '28px', fontWeight: '700' }}>₹{cardReceived.toFixed(0)}</div>
                <div style={{ fontSize: '11px', opacity: 1 }}>{selectedDateOrders.filter(o => o.paymentMethod === 'card').length} orders</div>
              </div>
              <div style={{ background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', padding: '20px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '13px', opacity: 1 }}>🔥 TOTAL</div>
                <div style={{ fontSize: '28px', fontWeight: '700' }}>₹{totalReceived.toFixed(0)}</div>
                <div style={{ fontSize: '11px', opacity: 1 }}>{selectedDateOrders.length} orders</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
              <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', borderLeft: '4px solid #E64A19' }}>
                <div style={{ fontSize: '13px', color: '#c8e0f4' }}>💸 CASH EXPENSES</div>
                <div style={{ fontSize: '24px', fontWeight: '700', color: '#E64A19' }}>-₹{cashExpenses.toFixed(0)}</div>
              </div>
              <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', borderLeft: '4px solid #FF9800' }}>
                <div style={{ fontSize: '13px', color: '#c8e0f4' }}>💸 UPI EXPENSES</div>
                <div style={{ fontSize: '24px', fontWeight: '700', color: '#FF9800' }}>-₹{upiExpenses.toFixed(0)}</div>
              </div>
              <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', borderLeft: '4px solid #E64A19' }}>
                <div style={{ fontSize: '13px', color: '#c8e0f4' }}>📉 TOTAL EXPENSES</div>
                <div style={{ fontSize: '24px', fontWeight: '700', color: '#E64A19' }}>-₹{totalExpenses.toFixed(0)}</div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div style={{ background: netCashInHand >= 0 ? 'linear-gradient(135deg, #4CAF50 0%, #2E7D32 100%)' : 'linear-gradient(135deg, #E64A19 0%, #B71C1C 100%)', padding: '24px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '14px', opacity: 1 }}>💵 NET CASH IN HAND</div>
                <div style={{ fontSize: '36px', fontWeight: '700' }}>₹{netCashInHand.toFixed(0)}</div>
                <div style={{ fontSize: '12px', opacity: 1 }}>Cash ₹{cashReceived.toFixed(0)} - Expenses ₹{cashExpenses.toFixed(0)}</div>
              </div>
              <div style={{ background: netProfit >= 0 ? 'linear-gradient(135deg, #2196F3 0%, #0D47A1 100%)' : 'linear-gradient(135deg, #E64A19 0%, #B71C1C 100%)', padding: '24px', borderRadius: '12px', color: '#fff' }}>
                <div style={{ fontSize: '14px', opacity: 1 }}>📊 NET PROFIT</div>
                <div style={{ fontSize: '36px', fontWeight: '700' }}>₹{netProfit.toFixed(0)}</div>
                <div style={{ fontSize: '12px', opacity: 1 }}>Revenue - Expenses</div>
              </div>
            </div>
            {selectedDateExpenses.length > 0 && (
              <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginTop: '20px' }}>
                <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#fff' }}>📋 Expenses on {new Date(summaryDate).toLocaleDateString()}</h3>
                {selectedDateExpenses.map(e => (
                  <div key={e.id} style={{ padding: '10px', background: '#0F2236', borderRadius: '6px', marginBottom: '6px', display: 'flex', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>{e.description}</div>
                      <div style={{ fontSize: '11px', color: '#c8e0f4' }}>{e.category} • {e.paidBy.toUpperCase()} • {e.time}</div>
                    </div>
                    <div style={{ fontSize: '16px', fontWeight: '700', color: '#E64A19' }}>-₹{e.amount}</div>
                  </div>
                ))}
              </div>
            )}

            {/* ── BILLS TO REVIEW: edits, discounts and removed bills for this day ── */}
            {(() => {
              const edited = selectedDateOrders.filter(o => (o.editHistory || []).length > 0);
              const discounted = selectedDateOrders.filter(o => (o.totalDiscount || 0) > 0);
              const removed = deletedOrders.filter(o => getISODate(o.timestamp) === summaryDate);
              const t = (iso) => iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : '';
              const label = (o) => `${o.kotNumber ? `KOT #${o.kotNumber}` : 'Bill'}${o.tableNumber ? ` · ${tName(o.tableNumber)}` : ''}`;
              const rows = [
                ...edited.flatMap(o => editSteps(o).map(h => ({ key: o.id + h.at, at: h.at, text: `${label(o)} — ${h.change} · ₹${h.before} → ₹${h.after}`, by: h.by }))),
                ...discounted.map(o => ({ key: o.id + 'd', at: o.timestamp, text: `${label(o)} — discount ₹${Math.round(o.totalDiscount)} on ₹${Math.round(o.subtotal || 0)}`, by: o.discountBy })),
                ...removed.map(o => ({ key: o.firebaseDocId, at: o.deletedAt, text: `${label(o)} — bill of ₹${Math.round(o.total || 0)} removed from sales`, by: '' })),
              ].sort((a, b) => (a.at || '') < (b.at || '') ? 1 : -1);
              return (
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginTop: '20px', border: rows.length ? '1px solid rgba(255,213,79,0.5)' : 'none' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FFD54F' }}>🔎 Bills to review ({rows.length})</h3>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', marginBottom: '10px' }}>Every bill that was changed, discounted or removed on this day.</div>
                  {rows.length === 0 ? <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)' }}>Nothing changed, discounted or removed.</div> : rows.map(r => (
                    <div key={r.key} style={{ padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.06)', fontSize: '13px', color: '#fff' }}>
                      {r.text}
                      <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.45)' }}>{t(r.at)}{r.by ? ` · by ${r.by}` : ''}</div>
                    </div>
                  ))}
                </div>
              );
            })()}

            {/* ── DAY-END CLOSING REPORT ── */}
            {(() => {
              const dateLabel = new Date(summaryDate).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
              const cashOrders = selectedDateOrders.filter(o => o.paymentMethod === 'cash').length;
              const upiOrders = selectedDateOrders.filter(o => o.paymentMethod === 'upi').length;
              const cardOrders = selectedDateOrders.filter(o => o.paymentMethod === 'card').length;
              const dineIn = selectedDateOrders.filter(o => o.tableNumber && o.tableNumber !== 'T/A' && o.tableNumber !== 'WAIT').length;
              const takeaway = selectedDateOrders.filter(o => o.tableNumber === 'T/A').length;
              const waiting = selectedDateOrders.filter(o => o.tableNumber === 'WAIT').length;

              // Category breakdown
              const catMap = {};
              selectedDateOrders.forEach(o => (o.items||[]).forEach(item => {
                const cat = item.category || 'Other';
                catMap[cat] = (catMap[cat] || 0) + (item.price * item.quantity);
              }));
              const topCats = Object.entries(catMap).sort((a,b) => b[1]-a[1]).slice(0, 5);

              const msg =
`🏪 *Kaapfi 90's — Day-End Report*
📅 ${dateLabel}
${'─'.repeat(28)}
💰 *REVENUE*
  Cash   : ₹${cashReceived.toFixed(0)} (${cashOrders} orders)
  UPI    : ₹${upiReceived.toFixed(0)} (${upiOrders} orders)
  Card   : ₹${cardReceived.toFixed(0)} (${cardOrders} orders)
  *Total  : ₹${totalReceived.toFixed(0)} (${selectedDateOrders.length} orders)*
${'─'.repeat(28)}
🍽️ *ORDER TYPE*
  Dine-In  : ${dineIn}
  Takeaway : ${takeaway}
  Waiting  : ${waiting}
${'─'.repeat(28)}
💸 *EXPENSES*
  Cash : ₹${cashExpenses.toFixed(0)}
  UPI  : ₹${upiExpenses.toFixed(0)}
  *Total: ₹${totalExpenses.toFixed(0)}*
${'─'.repeat(28)}
📊 *CLOSING SUMMARY*
  Net Cash in Hand : ₹${netCashInHand.toFixed(0)}
  *Net Profit       : ₹${netProfit.toFixed(0)}*
${'─'.repeat(28)}
${topCats.length > 0 ? `📦 *TOP CATEGORIES*\n${topCats.map(([c,v])=>`  ${c}: ₹${v.toFixed(0)}`).join('\n')}\n${'─'.repeat(28)}\n` : ''}✅ Day closed by manager`;

              const sendWhatsApp = () => {
                window.open(`https://wa.me/919307189776?text=${encodeURIComponent(msg)}`, '_blank');
              };

              return (
                <div style={{ background: '#0d1f35', border: '2px solid #FC8019', borderRadius: '14px', padding: '20px', marginTop: '20px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
                    <div style={{ fontSize: '16px', fontWeight: '900', color: '#FC8019' }}>📊 Day-End Closing Report</div>
                    <div style={{ display: 'flex', gap: '10px' }}>
                      <button onClick={sendWhatsApp} style={{ padding: '10px 20px', background: '#25D366', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', cursor: 'pointer', fontSize: '14px' }}>📲 Send WhatsApp</button>
                      <button disabled={reportSync.busy} onClick={async () => {
                        const r = await runReportSync(true);
                        alert(r.status === 'ok' ? (r.uploaded.length ? `✅ Report uploaded for: ${r.uploaded.join(', ')}` : '✅ Already up to date — nothing new to upload')
                          : r.status === 'not-connected' ? '☁️ This device is not signed in to the cloud. Sign in under Monitor → Cloud account, then upload again.'
                          : r.status === 'offline' ? '📵 No internet. The report will upload by itself when the device is online.'
                          : `❌ Upload failed (${r.error || r.status}). It will retry automatically.`);
                      }} style={{ padding: '10px 20px', background: '#1976D2', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', cursor: 'pointer', fontSize: '14px', opacity: reportSync.busy ? 0.6 : 1 }}>{reportSync.busy ? 'Uploading…' : '☁️ Upload report now'}</button>
                    </div>
                  </div>
                  <div style={{ fontSize: '12px', color: '#8fb8dc', marginBottom: '12px' }}>
                    {(reportSync.uploads[summaryDate] && reportSync.uploads[summaryDate].at)
                      ? `☁️ Owner report for this day uploaded at ${new Date(reportSync.uploads[summaryDate].at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`
                      : '☁️ Owner report for this day is not uploaded yet. It uploads automatically at 2 PM, 5 PM, 8 PM and 10:30 PM when the device has internet.'}
                  </div>
                  <pre style={{ background: '#0A1929', borderRadius: '10px', padding: '16px', fontSize: '12px', color: '#c8e0f4', fontFamily: 'monospace', whiteSpace: 'pre-wrap', lineHeight: '1.7', margin: 0 }}>{msg}</pre>
                </div>
              );
            })()}
          </div>
        )}

        {activeTab === 'expenses' && (
          <div>
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '800' }}>💸 Expenses</h2>
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '700' }}>➕ Add Expense</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px', marginBottom: '10px' }}>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Description</label><input placeholder="Milk purchase" value={newExpense.description} onChange={(e) => setNewExpense({ ...newExpense, description: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Amount ₹</label><input type="number" placeholder="500" value={newExpense.amount} onChange={(e) => setNewExpense({ ...newExpense, amount: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Category</label><select value={newExpense.category} onChange={(e) => setNewExpense({ ...newExpense, category: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }}><option>General</option><option>Groceries</option><option>Milk/Dairy</option><option>Coffee Beans</option><option>Cleaning</option><option>Utilities</option><option>Staff</option><option>Rent</option><option>Equipment</option><option>Marketing</option><option>Transport</option><option>Other</option></select></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Paid By</label><select value={newExpense.paidBy} onChange={(e) => setNewExpense({ ...newExpense, paidBy: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }}><option value="cash">💵 Cash</option><option value="upi">📱 UPI</option><option value="card">💳 Card</option></select></div>
              </div>
              <button onClick={addExpense} style={{ width: '100%', padding: '12px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>💸 Add Expense</button>
            </div>
            {expenses.length === 0 ? (
              <div style={{ background: '#122B45', padding: '40px', borderRadius: '12px', textAlign: 'center', color: '#c8e0f4' }}><div style={{ fontSize: '48px' }}>💸</div><p>No expenses yet</p></div>
            ) : (
              <div>
                <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px', marginBottom: '12px' }}>
                  <div style={{ fontSize: '14px', color: '#c8e0f4' }}>Total Expenses (All Time)</div>
                  <div style={{ fontSize: '28px', fontWeight: '700', color: '#E64A19' }}>₹{expenses.reduce((s, e) => s + e.amount, 0).toFixed(0)}</div>
                </div>
                <div style={{ display: 'grid', gap: '8px' }}>
                  {expenses.slice().reverse().map(e => (
                    <div key={e.id} style={{ background: '#122B45', padding: '14px', borderRadius: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <div style={{ fontSize: '14px', fontWeight: '700', color: '#fff' }}>{e.description}</div>
                        <div style={{ fontSize: '11px', color: '#c8e0f4' }}>{e.category} • {e.paidBy.toUpperCase()} • {e.date} • {e.time}</div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <div style={{ fontSize: '18px', fontWeight: '700', color: '#E64A19' }}>-₹{e.amount}</div>
                        <button onClick={() => deleteExpense(e.id)} style={{ padding: '6px 10px', background: '#0F2236', color: '#E64A19', border: '1px solid #E64A19', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}>🗑️</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'stockmessage' && <StockMessage cafeName={settings.cafeName} />}

        {activeTab === 'inventory' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
              <h2 style={{ fontSize: '24px', margin: 0, color: '#fff' }}>📦 Inventory</h2>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button onClick={quickAddCommonItems} style={{ padding: '10px 16px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}>⚡ Quick Add Common Items</button>
                <button onClick={resetInventoryToDefault} style={{ padding: '10px 16px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}>🔄 Reset to Kaapfi Default</button>
              </div>
            </div>

            {inventory.length === 0 && (
              <div style={{ background: 'rgba(230,74,25,0.1)', padding: '20px', borderRadius: '12px', marginBottom: '20px', textAlign: 'center', border: '1px solid rgba(230,74,25,0.3)' }}>
                <div style={{ fontSize: '48px' }}>📦</div>
                <h3 style={{ margin: '8px 0', color: '#FC8019' }}>No inventory items yet!</h3>
                <p style={{ fontSize: '13px', color: '#c8e0f4', marginBottom: '12px' }}>Click "Quick Add Common Items" above to load default Kaapfi inventory (Coffee, Milk, Paneer, etc.)</p>
                <button onClick={quickAddCommonItems} style={{ padding: '12px 24px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '14px' }}>⚡ Load Default Inventory Now</button>
              </div>
            )}

            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '700' }}>➕ Add Ingredient</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px', marginBottom: '10px' }}>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Name</label><input placeholder="Cheese" value={newInventoryItem.name} onChange={(e) => setNewInventoryItem({ ...newInventoryItem, name: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Quantity</label><input type="number" placeholder="2000" value={newInventoryItem.quantity} onChange={(e) => setNewInventoryItem({ ...newInventoryItem, quantity: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Unit</label><select value={newInventoryItem.unit} onChange={(e) => setNewInventoryItem({ ...newInventoryItem, unit: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }}><option value="g">g</option><option value="kg">kg</option><option value="ml">ml</option><option value="l">l</option><option value="units">units</option></select></div>
                <div><label style={{ fontSize: '11px', color: '#000' }}>Threshold</label><input type="number" placeholder="200" value={newInventoryItem.threshold} onChange={(e) => setNewInventoryItem({ ...newInventoryItem, threshold: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
              </div>
              <button onClick={addInventoryItem} style={{ width: '100%', padding: '12px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📦 Add</button>
            </div>
            <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px', marginBottom: '12px', display: 'flex', justifyContent: 'space-between' }}>
              <div><div style={{ fontSize: '13px', color: '#c8e0f4' }}>Total Items</div><div style={{ fontSize: '24px', fontWeight: '700', color: '#fff' }}>{inventory.length}</div></div>
              <div><div style={{ fontSize: '13px', color: '#c8e0f4' }}>Low Stock</div><div style={{ fontSize: '24px', fontWeight: '700', color: '#E64A19' }}>{inventory.filter(i => i.quantity < i.threshold).length}</div></div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px' }}>
              {inventory.map(item => {
                const isLow = item.quantity < item.threshold;
                return (
                  <div key={item.id} style={{ background: isLow ? 'rgba(198,40,40,0.2)' : '#122B45', padding: '16px', borderRadius: '12px', border: isLow ? '2px solid #E64A19' : '1px solid rgba(255,255,255,0.1)' }}>
                    {editingInventoryItem && editingInventoryItem.id === item.id ? (
                      <div>
                        <input value={editingInventoryItem.name} onChange={(e) => setEditingInventoryItem({ ...editingInventoryItem, name: e.target.value })} style={{ width: '100%', padding: '6px', marginBottom: '4px', boxSizing: 'border-box' }} />
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px', marginBottom: '4px' }}>
                          <input type="number" value={editingInventoryItem.quantity} onChange={(e) => setEditingInventoryItem({ ...editingInventoryItem, quantity: parseFloat(e.target.value) || 0 })} style={{ padding: '6px' }} />
                          <input type="number" value={editingInventoryItem.threshold} onChange={(e) => setEditingInventoryItem({ ...editingInventoryItem, threshold: parseFloat(e.target.value) || 0 })} style={{ padding: '6px' }} />
                        </div>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          <button onClick={updateInventoryItem} style={{ flex: 1, padding: '6px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Save</button>
                          <button onClick={() => setEditingInventoryItem(null)} style={{ flex: 1, padding: '6px', background: '#999', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                          <div style={{ fontSize: '15px', fontWeight: '700', color: '#fff' }}>{item.name}</div>
                          {isLow && <span style={{ fontSize: '10px', background: '#E64A19', color: '#fff', padding: '2px 8px', borderRadius: '10px' }}>LOW</span>}
                        </div>
                        <div style={{ fontSize: '28px', fontWeight: '700', color: isLow ? '#E64A19' : '#4CAF50' }}>{item.quantity} <span style={{ fontSize: '14px', color: '#c8e0f4' }}>{item.unit}</span></div>
                        <div style={{ fontSize: '11px', color: '#c8e0f4' }}>Alert below: {item.threshold}{item.unit}</div>
                        <div style={{ display: 'flex', gap: '4px', marginTop: '10px' }}>
                          <button onClick={() => adjustInventoryQuantity(item.id, -100)} style={{ flex: 1, padding: '6px', background: '#0F2236', color: '#E64A19', border: '1px solid #E64A19', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>-100</button>
                          <button onClick={() => adjustInventoryQuantity(item.id, -10)} style={{ flex: 1, padding: '6px', background: '#0F2236', color: '#E64A19', border: '1px solid #E64A19', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>-10</button>
                          <button onClick={() => adjustInventoryQuantity(item.id, 10)} style={{ flex: 1, padding: '6px', background: '#0F2236', color: '#4CAF50', border: '1px solid #4CAF50', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>+10</button>
                          <button onClick={() => adjustInventoryQuantity(item.id, 100)} style={{ flex: 1, padding: '6px', background: '#0F2236', color: '#4CAF50', border: '1px solid #4CAF50', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>+100</button>
                        </div>
                        <div style={{ display: 'flex', gap: '4px', marginTop: '6px' }}>
                          <button onClick={() => setEditingInventoryItem({ ...item })} style={{ flex: 1, padding: '6px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>Edit</button>
                          <button onClick={() => deleteInventoryItem(item.id)} style={{ flex: 1, padding: '6px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>Delete</button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'sops' && (
          <div>
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '900' }}>📋 Recipe SOPs</h2>
            {editingSOP ? (
              <div style={{ background: '#122B45', padding: '24px', borderRadius: '14px', border: '1px solid rgba(255,255,255,0.12)' }}>
                <h3 style={{ fontSize: '20px', margin: '0 0 16px', color: '#FC8019', fontWeight: '900' }}>✏️ {editingSOP}</h3>
                <div style={{ background: '#0F2236', borderRadius: '8px', padding: '4px', marginBottom: '16px' }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 100px 60px 36px', gap: '8px', padding: '8px 10px', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: '1px' }}>Ingredient</div>
                    <div style={{ fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: '1px' }}>Qty</div>
                    <div style={{ fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: '1px' }}>Unit</div>
                    <div></div>
                  </div>
                  {sopEditing.map((row, index) => (
                    <div key={index} style={{ display: 'grid', gridTemplateColumns: '1fr 100px 60px 36px', gap: '8px', padding: '8px 10px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <select value={row.ingredient} onChange={(e) => updateSOPRow(index, 'ingredient', e.target.value)} style={{ padding: '8px 10px', background: '#1a3a5c', border: '1.5px solid rgba(255,255,255,0.15)', borderRadius: '6px', color: '#fff', fontWeight: '700', fontSize: '13px' }}>
                        <option value="">— Select —</option>
                        {inventory.map(inv => <option key={inv.id} value={inv.name}>{inv.name} ({inv.unit})</option>)}
                      </select>
                      <input type="number" placeholder="Qty" value={row.quantity} onChange={(e) => updateSOPRow(index, 'quantity', e.target.value)} style={{ padding: '8px 10px', background: '#1a3a5c', border: '1.5px solid rgba(255,255,255,0.15)', borderRadius: '6px', color: '#fff', fontWeight: '700', fontSize: '13px' }} />
                      <div style={{ fontSize: '13px', color: '#FFD54F', fontWeight: '800' }}>{inventory.find(i => i.name === row.ingredient)?.unit || '—'}</div>
                      <button onClick={() => removeSOPRow(index)} style={{ padding: '8px', background: '#c62828', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '900', fontSize: '14px' }}>×</button>
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <button onClick={addSOPRow} style={{ padding: '10px 18px', background: '#1a3a5c', color: '#fff', border: '1.5px solid rgba(255,255,255,0.2)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px' }}>+ Add Row</button>
                  <button onClick={saveSOP} style={{ padding: '10px 18px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '900', fontSize: '13px' }}>✅ Save SOP</button>
                  <button onClick={() => { setEditingSOP(null); setSopEditing([]); }} style={{ padding: '10px 18px', background: 'rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.7)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '13px' }}>Cancel</button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '14px' }}>
                {menuItems.map(item => {
                  const sop = menuSOPs[item.name] || [];
                  const hasSOP = sop.length > 0;
                  return (
                    <div key={item.id} style={{ background: '#122B45', padding: '18px', borderRadius: '14px', border: hasSOP ? '2px solid rgba(76,175,80,0.6)' : '2px solid rgba(230,74,25,0.4)', boxShadow: '0 2px 10px rgba(0,0,0,0.3)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{ fontSize: '28px', lineHeight: '1' }}>{item.emoji}</div>
                          <div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: '#fff' }}>{item.name}</div>
                            <div style={{ fontSize: '12px', color: '#FFD54F', fontWeight: '800', marginTop: '2px' }}>₹{item.price}</div>
                          </div>
                        </div>
                        {hasSOP
                          ? <span style={{ fontSize: '10px', background: '#1B5E20', color: '#fff', padding: '3px 10px', borderRadius: '10px', fontWeight: '900', flexShrink: 0 }}>✓ SOP SET</span>
                          : <span style={{ fontSize: '10px', background: '#B71C1C', color: '#fff', padding: '3px 10px', borderRadius: '10px', fontWeight: '900', flexShrink: 0 }}>NO SOP</span>}
                      </div>
                      {hasSOP && (
                        <div style={{ background: '#0F2236', padding: '12px', borderRadius: '8px', marginBottom: '12px', border: '1px solid rgba(255,255,255,0.08)' }}>
                          {sop.map((row, i) => (
                            <div key={i} style={{ fontSize: '13px', fontWeight: '700', color: '#c8e0f4', marginBottom: '4px', display: 'flex', justifyContent: 'space-between' }}>
                              <span>→ {row.ingredient}</span>
                              <span style={{ color: '#FFD54F', fontWeight: '900' }}>{row.quantity}{inventory.find(inv => inv.name === row.ingredient)?.unit || ''}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      <button onClick={() => openSOPEditor(item.name)} style={{ width: '100%', padding: '10px', background: hasSOP ? 'rgba(252,128,25,0.2)' : '#FC8019', color: hasSOP ? '#FC8019' : '#fff', border: hasSOP ? '1.5px solid #FC8019' : 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '900', fontSize: '13px' }}>{hasSOP ? '✏️ Edit SOP' : '➕ Create SOP'}</button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'kitchen' && (
          <div>
            {/* Kitchen Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h2 style={{ fontSize: '22px', margin: '0 0 4px', color: '#fff', fontWeight: '900' }}>👨‍🍳 Kitchen Display</h2>
                <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.5)' }}>Live KOT feed — all active orders</div>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <div style={{ background: '#122B45', padding: '8px 14px', borderRadius: '10px', fontSize: '12px', fontWeight: '800', color: '#FC8019' }}>
                  🔥 {orders.filter(o => (o.status||'new') !== 'delivered' && !o.kitchenDone).length} Active
                </div>
                <div style={{ background: '#122B45', padding: '8px 14px', borderRadius: '10px', fontSize: '12px', fontWeight: '800', color: '#69F0AE' }}>
                  ✅ {todayOrders.filter(o => o.status === 'delivered' || o.kitchenDone).length} Done Today
                </div>
              </div>
            </div>

            <div style={{ display: 'grid', gap: '14px' }}>
              {orders
                .filter(o => (o.status || 'new') !== 'delivered' && !o.kitchenDone)
                .sort((a, b) => (a.startTime || 0) - (b.startTime || 0))
                .map((order, kitchenIdx) => {
                  const startTime = order.startTime || new Date(order.timestamp).getTime();
                  const elapsed = Math.floor((Date.now() - startTime) / 60000);
                  const isLate = elapsed > 12;
                  const isWarning = elapsed > 7;
                  const isPaid = order.paymentStatus === 'paid';
                  const orderTotal = order.total || (order.items||[]).reduce((s,i)=>s+(i.price||0)*(i.quantity||1),0);
                  const statusColors = {
                    'new': { bg: '#1a3a5c', border: '#2196F3', label: '🆕 New', btnBg: '#1565C0' },
                    'in_progress': { bg: '#2d1b00', border: '#FF9800', label: '🔥 Preparing', btnBg: '#E65100' },
                    'ready': { bg: '#1b3a1b', border: '#4CAF50', label: '✅ Ready', btnBg: '#2E7D32' },
                    'served': { bg: '#1b2e3a', border: '#00BCD4', label: '🍽️ Served', btnBg: '#00838F' },
                  };
                  const sc = statusColors[order.status || 'new'] || statusColors['new'];
                  return (
                    <div key={order.id} style={{ background: sc.bg, borderRadius: '14px', border: `2px solid ${isLate ? '#E64A19' : sc.border}`, overflow: 'hidden', boxShadow: isLate ? '0 0 20px rgba(230,74,25,0.3)' : '0 2px 8px rgba(0,0,0,0.3)' }}>
                      {/* KOT Header */}
                      <div style={{ background: isLate ? '#7f1d1d' : '#0d1f35', padding: '10px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', borderBottom: `1px solid ${sc.border}44` }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <div style={{ background: '#FC8019', color: '#fff', borderRadius: '8px', padding: '4px 12px', fontWeight: '900', fontSize: '16px' }}>
                            KOT #{order.kotNumber || (kitchenIdx + 1)}
                          </div>
                          {order.tableNumber && (
                            <div style={{ background: order.tableNumber === 'T/A' ? 'rgba(33,150,243,0.3)' : 'rgba(156,39,176,0.3)', color: order.tableNumber === 'T/A' ? '#90CAF9' : '#CE93D8', borderRadius: '8px', padding: '4px 12px', fontWeight: '900', fontSize: '14px', border: `1px solid ${order.tableNumber === 'T/A' ? 'rgba(33,150,243,0.5)' : 'rgba(156,39,176,0.5)'}` }}>
                              {order.tableNumber === 'T/A' ? `📦 ${tName('T/A')}` : `🪑 ${tName(order.tableNumber)}`}
                            </div>
                          )}
                          {order.tokenNumber && (
                            <div style={{ background: 'rgba(255,213,79,0.2)', color: '#FFD54F', borderRadius: '8px', padding: '4px 12px', fontWeight: '900', fontSize: '16px', border: '1.5px solid #FFD54F' }}>
                              🎫 Token #{order.tokenNumber}
                            </div>
                          )}
                          <span style={{ fontSize: '13px', color: 'rgba(255,255,255,0.7)', fontWeight: '600' }}>{order.customerName}</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ background: isLate ? '#E64A19' : isWarning ? '#E65100' : '#1B5E20', color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '13px', fontWeight: '900' }}>
                            ⏱ {elapsed}m{isLate ? ' ⚠️ LATE' : ''}
                          </span>
                          <span style={{ background: sc.bg, border: `1.5px solid ${sc.border}`, color: '#fff', padding: '4px 12px', borderRadius: '20px', fontSize: '12px', fontWeight: '800' }}>
                            {sc.label}
                          </span>
                          {isPaid
                            ? <span style={{ background: '#1B5E20', color: '#A5D6A7', padding: '4px 10px', borderRadius: '16px', fontSize: '11px', fontWeight: '900' }}>✅ PAID</span>
                            : <span style={{ background: '#B71C1C', color: '#fff', padding: '4px 10px', borderRadius: '16px', fontSize: '12px', fontWeight: '900' }}>₹{orderTotal}</span>}
                        </div>
                      </div>
                      {/* Items */}
                      <div style={{ padding: '14px 16px' }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: order.specialInstructions ? '8px' : '12px' }}>
                          {(order.items||[]).map((item, idx) => {
                            const qty = item.quantity || 1;
                            const servedQty = item.servedQty || 0;
                            const done = servedQty >= qty;
                            if (isParcelLine(item)) return null;
                            return (
                            <div key={idx} onClick={() => toggleItemServed(order, idx)} title={done ? 'Served — tap to undo' : 'Tap when served'}
                              style={{ background: done ? 'rgba(46,125,50,0.35)' : '#0F2236', borderRadius: '10px', padding: '8px 14px', display: 'flex', alignItems: 'center', gap: '8px', border: `1.5px solid ${done ? '#4CAF50' : 'rgba(255,255,255,0.1)'}`, cursor: 'pointer', opacity: done ? 0.75 : 1 }}>
                              <span style={{ fontSize: '22px' }}>{done ? '✅' : item.emoji}</span>
                              <div>
                                <div style={{ fontSize: '14px', fontWeight: '900', color: '#fff', textDecoration: done ? 'line-through' : 'none' }}>{item.name}</div>
                                <div style={{ fontSize: '10px', fontWeight: '800', color: done ? '#A5D6A7' : servedQty > 0 ? '#FFD54F' : 'rgba(255,255,255,0.45)' }}>
                                  {done ? 'Served' : servedQty > 0 ? `${servedQty} of ${qty} served · tap for next` : 'Tap when served'}
                                </div>
                                {(menuSOPs[item.name]||[]).length > 0 && (
                                  <div style={{ fontSize: '10px', color: '#FFD54F', marginTop: '1px' }}>
                                    {menuSOPs[item.name].map(r=>`${r.ingredient} ${r.quantity * (item.quantity||1)}`).join(' · ')}
                                  </div>
                                )}
                              </div>
                              <div style={{ background: done ? '#2E7D32' : '#FC8019', color: '#fff', borderRadius: '8px', padding: '3px 10px', fontSize: '18px', fontWeight: '900', marginLeft: '4px', minWidth: '32px', textAlign: 'center' }}>
                                ×{qty}
                              </div>
                            </div>
                            );
                          })}
                        </div>
                        {order.specialInstructions && (
                          <div style={{ background: 'rgba(255,213,79,0.1)', border: '1px solid rgba(255,213,79,0.3)', borderRadius: '8px', padding: '7px 12px', marginBottom: '12px', fontSize: '12px', color: '#FFD54F', fontWeight: '700' }}>
                            📝 {order.specialInstructions}
                          </div>
                        )}
                        {/* Action Row */}
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <button onClick={() => updateOrderStatus(order.id, 'in_progress')}
                            style={{ padding: '9px 14px', background: order.status === 'in_progress' ? '#E65100' : 'rgba(255,255,255,0.07)', color: '#fff', border: order.status === 'in_progress' ? 'none' : '1px solid rgba(255,255,255,0.15)', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            🔥 Preparing
                          </button>
                          <button onClick={() => updateOrderStatus(order.id, 'ready')}
                            style={{ padding: '9px 14px', background: order.status === 'ready' ? '#2E7D32' : 'rgba(255,255,255,0.07)', color: '#fff', border: order.status === 'ready' ? 'none' : '1px solid rgba(255,255,255,0.15)', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            ✅ Ready
                          </button>
                          <button onClick={() => updateOrderStatus(order.id, 'served')}
                            style={{ padding: '9px 14px', background: order.status === 'served' ? '#00838F' : 'rgba(255,255,255,0.07)', color: '#fff', border: order.status === 'served' ? 'none' : '1px solid rgba(255,255,255,0.15)', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            🍽️ Served
                          </button>
                          <button onClick={() => clearFromKitchen(order)} title="Removes this order from the kitchen screen. The table stays busy until the bill is closed or the table is freed."
                            style={{ padding: '9px 14px', background: '#1565C0', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            📦 Clear from kitchen
                          </button>
                          <button onClick={() => setViewBillOrder(order)}
                            style={{ padding: '9px 14px', background: 'rgba(252,128,25,0.15)', color: '#FC8019', border: '1.5px solid #FC8019', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            👁 Bill
                          </button>
                          <button onClick={() => printKOT(order)}
                            style={{ padding: '9px 14px', background: 'rgba(105,240,174,0.12)', color: '#69F0AE', border: '1.5px solid #69F0AE', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            🖨️ KOT
                          </button>
                          <button onClick={() => printBill(order)}
                            style={{ padding: '9px 14px', background: 'rgba(105,240,174,0.12)', color: '#69F0AE', border: '1.5px solid #69F0AE', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '800' }}>
                            🖨️ Bill
                          </button>
                          {!isPaid && (
                            <button onClick={async () => {
                              if (order.firebaseDocId) {
                                await apiWrite('update', 'orders/' + order.firebaseDocId, { paymentStatus: 'paid', status: 'delivered', paymentTime: new Date().toISOString() });
                                if (order.tableNumber && order.tableNumber !== 'T/A') {
                                  freeTableIfNoOpenBills(order);
                                }
                              }
                            }} style={{ padding: '9px 14px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '13px', fontWeight: '900' }}>
                              💰 Collect & Close
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              {orders.filter(o => (o.status || 'new') !== 'delivered' && !o.kitchenDone).length === 0 && (
                <div style={{ background: '#122B45', padding: '60px', borderRadius: '16px', textAlign: 'center', border: '2px solid rgba(76,175,80,0.4)' }}>
                  <div style={{ fontSize: '64px', marginBottom: '12px' }}>🎉</div>
                  <div style={{ fontSize: '20px', fontWeight: '900', color: '#fff' }}>Kitchen Clear!</div>
                  <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.5)', marginTop: '6px' }}>No active orders</div>
                  <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.35)', marginTop: '4px' }}>Today: {todayOrders.filter(o => o.status === 'delivered').length} orders completed</div>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'bills' && (() => {
          const today = getISTDateStr();
          const filteredOrders = (() => {
            if (billsFilter === 'today') return orders.filter(o => (o.date === today) || toISTDate(o.timestamp) === today);
            if (billsFilter === 'unpaid') return orders.filter(o => o.paymentStatus !== 'paid');
            return orders;
          })().sort((a, b) => new Date(b.timestamp||0) - new Date(a.timestamp||0));
          const selectAll = () => setSelectedBills(selectedBills.length === filteredOrders.length ? [] : filteredOrders.map(o => o.id));
          return (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
                <h2 style={{ fontSize: '22px', margin: 0, color: '#fff', fontWeight: '800' }}>🧾 Bills</h2>
                <div style={{ display: 'flex', gap: '6px' }}>
                  {[{v:'today',l:'Today'},{v:'unpaid',l:'Unpaid'},{v:'all',l:'All'}].map(f => (
                    <button key={f.v} onClick={() => setBillsFilter(f.v)} style={{ padding: '7px 14px', background: billsFilter === f.v ? '#FC8019' : 'rgba(255,255,255,0.08)', color: billsFilter === f.v ? '#fff' : 'rgba(255,255,255,0.7)', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '800' }}>{f.l}</button>
                  ))}
                </div>
              </div>
              {filteredOrders.length > 0 && (
                <div style={{ background: '#122B45', padding: '12px 16px', borderRadius: '10px', marginBottom: '12px', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                    <input type="checkbox" checked={selectedBills.length === filteredOrders.length && filteredOrders.length > 0} onChange={selectAll} style={{ width: '16px', height: '16px' }} />
                    <span style={{ fontSize: '12px', fontWeight: '700', color: '#fff' }}>Select All ({selectedBills.length}/{filteredOrders.length})</span>
                  </label>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button onClick={downloadTodayAll} style={{ padding: '7px 12px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>📥 Export All</button>
                    {selectedBills.length > 0 && <><button onClick={downloadSelectedBills} style={{ padding: '7px 12px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>📥 Selected</button><button onClick={() => setShowDeletePassword('bills')} style={{ padding: '7px 12px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>🗑️ Delete</button></>}
                  </div>
                </div>
              )}
              {filteredOrders.length === 0 ? (
                <div style={{ background: '#122B45', padding: '60px', borderRadius: '12px', textAlign: 'center', color: '#c8e0f4' }}>
                  <div style={{ fontSize: '48px', marginBottom: '12px' }}>📭</div>
                  <div style={{ fontSize: '16px', fontWeight: '700' }}>{billsFilter === 'today' ? 'No orders today yet' : billsFilter === 'unpaid' ? 'No unpaid orders' : 'No orders found'}</div>
                </div>
              ) : (
                <div style={{ display: 'grid', gap: '10px' }}>
                  {filteredOrders.map(order => {
                    const isPaid = order.paymentStatus === 'paid';
                    const isPublic = order.source === 'public_menu';
                    const orderTotal = order.total || (order.items || []).reduce((s, i) => s + (i.price || 0) * (i.quantity || 1), 0);
                    const statusColor = order.status === 'delivered' ? '#69F0AE' : order.status === 'ready' ? '#64B5F6' : order.status === 'in_progress' ? '#FFB74D' : '#c8e0f4';
                    const statusBg = order.status === 'delivered' ? 'rgba(76,175,80,0.15)' : order.status === 'ready' ? 'rgba(33,150,243,0.15)' : order.status === 'in_progress' ? 'rgba(255,152,0,0.15)' : 'rgba(255,255,255,0.06)';
                    const statusLabel = order.status === 'delivered' ? '📦 Delivered' : order.status === 'ready' ? '✅ Ready' : order.status === 'in_progress' ? '🔥 In Kitchen' : '⏳ Pending';
                    return (
                      <div key={order.id} style={{ background: '#122B45', borderRadius: '12px', border: selectedBills.includes(order.id) ? '2px solid #FC8019' : isPaid ? '1px solid rgba(76,175,80,0.25)' : '2px solid rgba(252,128,25,0.35)', overflow: 'hidden' }}>
                        <div style={{ padding: '12px 16px' }}>
                          <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                            <input type="checkbox" checked={selectedBills.includes(order.id)} onChange={() => toggleBill(order.id)} style={{ width: '16px', height: '16px', marginTop: '4px', flexShrink: 0 }} />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '6px' }}>
                                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                                  <span style={{ fontWeight: '900', color: '#FC8019', fontSize: '14px' }}>#{order.id.toString().slice(-5)}</span>
                                  {order.tableNumber && <span style={{ fontSize: '11px', background: 'rgba(156,39,176,0.3)', color: '#CE93D8', padding: '2px 8px', borderRadius: '10px', fontWeight: '800' }}>{order.tableNumber === 'T/A' ? `📦 ${tName('T/A')}` : `🪑 ${tName(order.tableNumber)}`}</span>}
                                  {isPublic && <span style={{ fontSize: '10px', background: 'rgba(33,150,243,0.25)', color: '#90CAF9', padding: '2px 7px', borderRadius: '10px', fontWeight: '700' }}>🌐 Online</span>}
                                  <span style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '10px', fontWeight: '800', background: statusBg, color: statusColor }}>{statusLabel}</span>
                                </div>
                                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                                  <div style={{ fontSize: '20px', fontWeight: '900', color: isPaid ? '#69F0AE' : '#FC8019' }}>₹{orderTotal.toFixed(0)}</div>
                                  <div style={{ fontSize: '10px', color: '#c8e0f4' }}>{order.paymentMethod || 'cash'} · {order.time || ''}</div>
                                </div>
                              </div>
                              <div style={{ fontSize: '12px', color: '#c8e0f4', margin: '4px 0 8px' }}>{order.customerName}{order.customerPhone ? ` · ${order.customerPhone}` : ''}</div>
                              <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', marginBottom: '8px' }}>
                                {(order.items||[]).slice(0,3).map(i => `${i.name}×${i.quantity||1}`).join(' · ')}{(order.items||[]).length > 3 ? ` +${(order.items||[]).length-3} more` : ''}
                              </div>
                              {(order.editHistory || []).length > 0 && (() => {
                                const steps = editSteps(order); const last = steps[steps.length - 1];
                                return (
                                  <div style={{ fontSize: '11px', color: '#FFD54F', background: 'rgba(255,213,79,0.08)', border: '1px solid rgba(255,213,79,0.3)', borderRadius: '6px', padding: '5px 8px', marginBottom: '8px', fontWeight: '700' }}>
                                    ✏️ Updated {new Date(last.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}{last.by ? ` by ${last.by}` : ''}: {last.change} · ₹{last.before} → ₹{last.after}{steps.length > 1 ? ` (${steps.length} updates)` : ''}
                                  </div>
                                );
                              })()}
                              {/* Payment method selector — only for unpaid orders */}
                              {!isPaid && (() => {
                                const selMethod = billsPayMethod[order.id] || order.paymentMethod || 'cash';
                                const methods = [{ id: 'cash', label: '💵 Cash' }, { id: 'upi', label: '📱 UPI' }, { id: 'credit', label: '💳 Credit' }];
                                return (
                                  <div style={{ display: 'flex', gap: '5px', marginBottom: '8px', flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', fontWeight: '700', alignSelf: 'center', marginRight: '2px' }}>Payment:</span>
                                    {methods.map(m => (
                                      <button key={m.id} onClick={() => setBillsPayMethod(p => ({ ...p, [order.id]: m.id }))}
                                        style={{ padding: '5px 12px', fontSize: '12px', fontWeight: '800', border: 'none', borderRadius: '20px', cursor: 'pointer',
                                          background: selMethod === m.id ? '#FC8019' : 'rgba(255,255,255,0.08)',
                                          color: selMethod === m.id ? '#fff' : 'rgba(255,255,255,0.6)' }}>
                                        {m.label}
                                      </button>
                                    ))}
                                  </div>
                                );
                              })()}
                              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                                <button onClick={() => setViewBillOrder(order)} style={{ padding: '7px 12px', background: 'rgba(252,128,25,0.15)', color: '#FC8019', border: '1.5px solid #FC8019', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '900' }}>👁 View</button>
                                <button onClick={() => printBill(order)} style={{ padding: '7px 10px', background: 'rgba(105,240,174,0.12)', color: '#69F0AE', border: '1.5px solid #69F0AE', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '800' }}>🖨️ Bill</button>
                                <button onClick={() => { setEditingOrderId(order.id); setEditingOrderItems(editableItems(order)); }} style={{ padding: '7px 10px', background: 'rgba(33,150,243,0.12)', color: '#90CAF9', border: '1.5px solid #90CAF9', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '800' }}>✏️ Edit</button>
                                {!isPaid && (() => {
                                  const chosenMethod = billsPayMethod[order.id] || order.paymentMethod || 'cash';
                                  return (
                                    <button onClick={async () => {
                                      if (order.firebaseDocId) {
                                        try {
                                          await apiWrite('update', 'orders/' + order.firebaseDocId, { paymentStatus: 'paid', paymentMethod: chosenMethod, status: 'delivered', paymentTime: new Date().toISOString() });
                                          if (order.tableNumber && order.tableNumber !== 'T/A') {
                                            freeTableIfNoOpenBills(order);
                                          }
                                          setBillsPayMethod(p => { const n = { ...p }; delete n[order.id]; return n; });
                                        } catch(e) { alert('❌ Failed to update. Check internet.'); }
                                      } else { alert('❌ Could not find order record. Please refresh and try again.'); }
                                    }} style={{ padding: '7px 14px', background: 'linear-gradient(135deg, #4CAF50, #2E7D32)', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '900' }}>✅ Complete & Close</button>
                                  );
                                })()}
                                {!isPaid && (() => {
                                  const chosenMethod = billsPayMethod[order.id] || order.paymentMethod || 'cash';
                                  return (
                                    <button onClick={async () => {
                                      if (order.firebaseDocId) {
                                        try {
                                          await apiWrite('update', 'orders/' + order.firebaseDocId, { paymentStatus: 'paid', paymentMethod: chosenMethod, paymentTime: new Date().toISOString() });
                                          setBillsPayMethod(p => { const n = { ...p }; delete n[order.id]; return n; });
                                        } catch(e) { alert('❌ Failed to update. Check internet.'); }
                                      }
                                    }} style={{ padding: '7px 11px', background: '#1565C0', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontSize: '12px', fontWeight: '800' }}>💰 Pay Only</button>
                                  );
                                })()}
                                {isPaid && <span style={{ fontSize: '12px', background: 'rgba(27,94,32,0.5)', color: '#A5D6A7', padding: '6px 12px', borderRadius: '8px', fontWeight: '800', border: '1px solid rgba(76,175,80,0.3)' }}>✅ {order.paymentMethod ? order.paymentMethod.toUpperCase() : 'PAID'}</span>}
                                <button onClick={() => downloadSingleBill(order)} style={{ padding: '7px 10px', background: '#0F2236', color: '#4CAF50', border: '1px solid rgba(76,175,80,0.3)', borderRadius: '8px', cursor: 'pointer', fontSize: '11px', fontWeight: '700' }}>📥</button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {activeTab === 'reports' && (() => {
          // Last 7 days revenue
          const last7 = Array.from({ length: 7 }, (_, i) => {
            const d = new Date(); d.setDate(d.getDate() - (6 - i));
            const iso = d.toISOString().split('T')[0];
            const rev = orders.filter(o => (toISTDate(o.timestamp) === iso || (o.date || '').startsWith(iso))).reduce((s, o) => s + (o.total || 0), 0);
            return { label: d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' }), iso, rev };
          });
          const maxRev = Math.max(...last7.map(d => d.rev), 1);
          // Top 5 items this week
          const itemSales = {};
          last7.forEach(({ iso }) => {
            orders.filter(o => toISTDate(o.timestamp) === iso || (o.date || '').startsWith(iso)).forEach(o => {
              (o.items || []).forEach(i => { itemSales[i.name] = (itemSales[i.name] || 0) + (i.quantity || 1); });
            });
          });
          const topItems = Object.entries(itemSales).sort((a, b) => b[1] - a[1]).slice(0, 5);
          const weekTotal = last7.reduce((s, d) => s + d.rev, 0);
          return (
          <div>
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '800' }}>📊 Reports</h2>

            {/* 7-day revenue chart */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <div style={{ fontSize: '15px', fontWeight: '800', color: '#FC8019' }}>📈 Last 7 Days Revenue</div>
                <div style={{ fontSize: '18px', fontWeight: '900', color: '#69F0AE' }}>₹{weekTotal.toLocaleString('en-IN')}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '6px', height: '120px' }}>
                {last7.map((d, i) => (
                  <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', height: '100%', justifyContent: 'flex-end' }}>
                    <div style={{ fontSize: '10px', fontWeight: '700', color: '#69F0AE' }}>{d.rev > 0 ? `₹${Math.round(d.rev/100)*100 === d.rev ? (d.rev/1000).toFixed(1)+'k' : d.rev}` : ''}</div>
                    <div style={{ width: '100%', background: d.iso === todayISO ? '#FC8019' : 'rgba(105,240,174,0.5)', borderRadius: '4px 4px 0 0', height: `${Math.max(4, (d.rev / maxRev) * 80)}px`, transition: 'height 0.3s' }} />
                    <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.5)', textAlign: 'center', whiteSpace: 'nowrap' }}>{d.label}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Top items + payment breakdown side by side */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: '12px', marginBottom: '16px' }}>
              <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px' }}>
                <div style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019', marginBottom: '12px' }}>🏆 Top Items This Week</div>
                {topItems.length === 0 && <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.4)' }}>No data yet</div>}
                {topItems.map(([name, qty], i) => (
                  <div key={name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: '11px', fontWeight: '800', color: i === 0 ? '#FFD700' : 'rgba(255,255,255,0.4)', minWidth: '16px' }}>#{i+1}</span>
                      <span style={{ fontSize: '13px', color: '#fff', fontWeight: '600' }}>{name}</span>
                    </div>
                    <span style={{ fontSize: '13px', fontWeight: '800', color: '#69F0AE' }}>{qty} sold</span>
                  </div>
                ))}
              </div>
              <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px' }}>
                <div style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019', marginBottom: '12px' }}>💰 Payment Breakdown — Today</div>
                {[
                  { label: 'Cash', val: cashReceived, color: '#69F0AE' },
                  { label: 'UPI', val: upiReceived, color: '#90CAF9' },
                  { label: 'Card', val: cardReceived, color: '#FFD54F' },
                ].map(({ label, val, color }) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <span style={{ fontSize: '13px', color: 'rgba(255,255,255,0.7)' }}>{label}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <div style={{ height: '6px', borderRadius: '3px', background: color, width: `${totalReceived > 0 ? Math.round((val/totalReceived)*80) : 0}px`, minWidth: val > 0 ? '6px' : '0' }} />
                      <span style={{ fontSize: '14px', fontWeight: '800', color }}>{val > 0 ? `₹${val.toFixed(0)}` : '—'}</span>
                    </div>
                  </div>
                ))}
                <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,0.15)', display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>Total</span>
                  <span style={{ fontSize: '15px', fontWeight: '900', color: '#FC8019' }}>₹{totalReceived.toFixed(0)}</span>
                </div>
              </div>
            </div>

            {/* Export */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '700' }}>📥 Export CSV</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: '8px', alignItems: 'end' }}>
                <div><label style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)' }}>From</label><input type="date" value={csvStartDate} onChange={(e) => setCsvStartDate(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)' }}>To</label><input type="date" value={csvEndDate} onChange={(e) => setCsvEndDate(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <button onClick={downloadByDateRange} style={{ padding: '10px 20px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📥 Download</button>
              </div>
            </div>
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '700' }}>📱 By Phone</h3>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '8px' }}>
                <input type="tel" placeholder="Phone" value={csvPhone} onChange={(e) => setCsvPhone(e.target.value)} style={{ padding: '10px', border: '1px solid #ddd', borderRadius: '6px', color: '#000', fontWeight: '600' }} />
                <button onClick={downloadByPhone} style={{ padding: '10px 20px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📥 Download</button>
              </div>
            </div>
          </div>
          );
        })()}

        {activeTab === 'menu' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
              <h2 style={{ fontSize: '24px', margin: 0, color: '#fff' }}>🍽️ Menu</h2>
              <button onClick={resetMenuToDefault} style={{ padding: '10px 16px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700' }}>🔄 Reset</button>
            </div>
            {/* ── CATEGORY MANAGER (Feature 14) ── */}
            <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px', marginBottom: '16px', border: '2px solid #FC8019' }}>
              <div style={{ fontSize: '15px', fontWeight: '800', marginBottom: '10px', color: '#FC8019' }}>📂 Category Manager</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px', marginBottom: '12px' }}>
                {customCategories.map(cat => (
                  <span key={cat} style={{ background: 'rgba(252,128,25,0.15)', border: '1.5px solid #FC8019', borderRadius: '20px', padding: '5px 12px', fontSize: '12px', fontWeight: '800', color: '#FC8019', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {cat}
                    <button onClick={() => { const u = customCategories.filter(c => c !== cat); setCustomCategories(u); localStorage.setItem('customCategories', JSON.stringify(u)); saveCategoriesToCloud(u); }} style={{ background: 'none', border: 'none', color: '#FC8019', cursor: 'pointer', fontWeight: '900', fontSize: '15px', padding: '0', lineHeight: '1' }}>×</button>
                  </span>
                ))}
                {customCategories.length === 0 && <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.4)', fontWeight: '600' }}>No categories yet — add below</span>}
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input placeholder="New category (e.g. Tea, Snacks, Desserts)..." value={newCategoryInput} onChange={e => setNewCategoryInput(e.target.value)} onKeyPress={e => { if (e.key !== 'Enter') return; const v = newCategoryInput.trim(); if (!v || customCategories.some(c => c.toLowerCase() === v.toLowerCase())) return; const u = [...customCategories, v]; setCustomCategories(u); localStorage.setItem('customCategories', JSON.stringify(u)); saveCategoriesToCloud(u); setNewCategoryInput(''); }} style={{ flex: 1, padding: '9px 12px', border: '1.5px solid #FC8019', borderRadius: '8px', fontSize: '13px', fontWeight: '700', color: '#000' }} />
                <button onClick={() => { const v = newCategoryInput.trim(); if (!v || customCategories.some(c => c.toLowerCase() === v.toLowerCase())) return; const u = [...customCategories, v]; setCustomCategories(u); localStorage.setItem('customCategories', JSON.stringify(u)); saveCategoriesToCloud(u); setNewCategoryInput(''); }} style={{ padding: '9px 16px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '900', cursor: 'pointer', fontSize: '14px' }}>+ Add</button>
              </div>
            </div>

            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>➕ Add Item</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px' }}>
                <input placeholder="Item Name" value={newItem.name} onChange={(e) => setNewItem({ ...newItem, name: e.target.value })} style={{ padding: '10px', border: '1.5px solid #ddd', borderRadius: '6px', color: '#000', fontWeight: '700', fontSize: '13px' }} />
                <input placeholder="Price ₹" type="number" value={newItem.price} onChange={(e) => setNewItem({ ...newItem, price: e.target.value })} style={{ padding: '10px', border: '1.5px solid #ddd', borderRadius: '6px', color: '#000', fontWeight: '700', fontSize: '13px' }} />
                <select value={newItem.category} onChange={(e) => setNewItem({ ...newItem, category: e.target.value })} style={{ padding: '10px', border: '1.5px solid #FC8019', borderRadius: '6px', color: '#000', fontWeight: '700', fontSize: '13px', background: '#fff' }}>
                  {customCategories.length === 0 && <option value="">— Add categories first —</option>}
                  {customCategories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                </select>
                <input placeholder="Emoji" value={newItem.emoji} onChange={(e) => setNewItem({ ...newItem, emoji: e.target.value })} style={{ padding: '10px', border: '1.5px solid #ddd', borderRadius: '6px', color: '#000', fontWeight: '700', fontSize: '13px' }} />
                <button onClick={addMenuItem} style={{ padding: '10px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '800', fontSize: '14px' }}>✅ Add</button>
              </div>
            </div>
            {menuItems.length > 0 && (
              <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px', marginBottom: '16px', display: 'flex', justifyContent: 'space-between' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <input type="checkbox" checked={selectedMenuItems.length === menuItems.length} onChange={selectAllMenu} style={{ width: '18px', height: '18px' }} />
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>Select All ({selectedMenuItems.length}/{menuItems.length})</span>
                </label>
                {selectedMenuItems.length > 0 && <button onClick={() => setShowDeletePassword('menu')} style={{ padding: '8px 12px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px' }}>🗑️ Delete ({selectedMenuItems.length})</button>}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: '12px' }}>
              {menuItems.map(item => (
                <div key={item.id} style={{ background: '#122B45', padding: '16px', borderRadius: '12px', border: selectedMenuItems.includes(item.id) ? '2px solid #FC8019' : '1px solid rgba(255,255,255,0.08)', display: 'flex', gap: '12px' }}>
                  <input type="checkbox" checked={selectedMenuItems.includes(item.id)} onChange={() => toggleMenuItem(item.id)} style={{ width: '18px', height: '18px', marginTop: '12px' }} />
                  <div style={{ flex: 1 }}>
                    {editingItem && editingItem.id === item.id ? (
                      <div>
                        <input value={editingItem.name} onChange={(e) => setEditingItem({ ...editingItem, name: e.target.value })} style={{ width: '100%', padding: '8px', marginBottom: '6px', boxSizing: 'border-box' }} />
                        <input type="number" value={editingItem.price} onChange={(e) => setEditingItem({ ...editingItem, price: parseFloat(e.target.value) })} style={{ width: '100%', padding: '8px', marginBottom: '6px', boxSizing: 'border-box' }} />
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button onClick={updateMenuItem} style={{ flex: 1, padding: '8px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Save</button>
                          <button onClick={() => setEditingItem(null)} style={{ flex: 1, padding: '8px', background: '#999', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                          <div style={{ fontSize: '28px', opacity: item.outOfStock ? 0.4 : 1 }}>{item.emoji}</div>
                          <div>
                            <div style={{ fontWeight: '700', fontSize: '13px', color: item.outOfStock ? 'rgba(255,255,255,0.4)' : '#fff' }}>
                              {item.name} {item.outOfStock && <span style={{ fontSize: '10px', background: 'rgba(198,40,40,0.3)', color: '#EF9A9A', padding: '1px 6px', borderRadius: '6px', fontWeight: '800' }}>OUT OF STOCK</span>}
                            </div>
                            <div style={{ fontSize: '11px', color: '#c8e0f4' }}>{item.category} • ₹{item.price}</div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button onClick={async () => { const updated = menuItems.map(m => m.id === item.id ? {...m, outOfStock: !item.outOfStock} : m); await saveMenuToCloud(updated); }} style={{ padding: '6px 10px', background: item.outOfStock ? '#e8f5e9' : '#ffebee', color: item.outOfStock ? '#2E7D32' : '#c62828', border: `1px solid ${item.outOfStock ? '#4CAF50' : '#f44336'}`, borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: '700' }}>{item.outOfStock ? '✅ In Stock' : '🚫 OOS'}</button>
                          <button onClick={() => setEditingItem({ ...item })} style={{ padding: '6px 10px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}>Edit</button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'promos' && (
          <div>
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '800' }}>🎁 Promos</h2>
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 16px', color: '#FC8019' }}>Generate (Min 1)</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', marginBottom: '12px' }}>
                <div><label style={{ fontSize: '11px' }}>Count</label><input type="number" min="1" value={promoCount} onChange={(e) => setPromoCount(Math.max(1, parseInt(e.target.value) || 1))} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px' }}>Type</label><select value={promoType} onChange={(e) => setPromoType(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }}><option value="percent">%</option><option value="flat">₹</option></select></div>
                <div><label style={{ fontSize: '11px' }}>Value</label><input type="number" value={promoValue} onChange={(e) => setPromoValue(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
                <div><label style={{ fontSize: '11px' }}>Usage</label><input type="number" min="1" value={promoUsageLimit} onChange={(e) => setPromoUsageLimit(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #ddd', borderRadius: '6px', boxSizing: 'border-box', color: '#000', fontWeight: '600' }} /></div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '12px' }}>
                <div><label style={{ fontSize: '11px' }}>🔓 Activation</label><input type="date" value={promoActivationDate} onChange={(e) => setPromoActivationDate(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #4CAF50', borderRadius: '6px', boxSizing: 'border-box' }} /></div>
                <div><label style={{ fontSize: '11px' }}>⏰ Expiry</label><input type="date" value={promoExpiryDate} onChange={(e) => setPromoExpiryDate(e.target.value)} style={{ width: '100%', padding: '10px', border: '1px solid #E64A19', borderRadius: '6px', boxSizing: 'border-box' }} /></div>
              </div>
              <button onClick={generatePromos} style={{ width: '100%', padding: '14px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700' }}>🎁 Generate {promoCount}</button>
            </div>
            {promoCodes.length > 0 && (
              <div style={{ background: '#122B45', padding: '16px', borderRadius: '12px', marginBottom: '16px', display: 'flex', justifyContent: 'space-between' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <input type="checkbox" checked={selectedPromos.length === promoCodes.length} onChange={selectAllPromos} style={{ width: '18px', height: '18px' }} />
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>Select All ({selectedPromos.length}/{promoCodes.length})</span>
                </label>
                {selectedPromos.length > 0 && <button onClick={() => setShowDeletePassword('promos')} style={{ padding: '8px 12px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px' }}>🗑️ Delete ({selectedPromos.length})</button>}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: '12px' }}>
              {promoCodes.slice().reverse().map((p, reverseI) => {
                const i = promoCodes.length - 1 - reverseI;
                const isUsed = (p.usedCount || 0) >= p.usageLimit;
                const notYet = p.activationDate && new Date(p.activationDate) > new Date();
                const expired = new Date(p.expiryDate) < new Date();
                return (
                  <div key={i} style={{ background: '#122B45', padding: '14px', borderRadius: '10px', opacity: isUsed || expired ? 0.5 : 1, border: selectedPromos.includes(i) ? '2px solid #FC8019' : '1px solid rgba(255,255,255,0.1)', display: 'flex', gap: '10px' }}>
                    <input type="checkbox" checked={selectedPromos.includes(i)} onChange={() => togglePromo(i)} style={{ width: '18px', height: '18px', marginTop: '4px' }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <div style={{ fontSize: '16px', fontWeight: '700', color: '#FC8019', fontFamily: 'monospace' }}>{p.code}</div>
                        {isUsed && <span style={{ fontSize: '10px', background: '#E64A19', color: '#fff', padding: '2px 6px', borderRadius: '4px' }}>USED</span>}
                        {notYet && <span style={{ fontSize: '10px', background: '#FF9800', color: '#fff', padding: '2px 6px', borderRadius: '4px' }}>SOON</span>}
                        {expired && <span style={{ fontSize: '10px', background: '#999', color: '#fff', padding: '2px 6px', borderRadius: '4px' }}>EXP</span>}
                      </div>
                      <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>{p.discountType === 'flat' ? '₹' : ''}{p.discountValue}{p.discountType === 'percent' ? '%' : ''} off</div>
                      <div style={{ fontSize: '10px', color: '#c8e0f4' }}>{new Date(p.activationDate || p.createdAt).toLocaleDateString()} - {new Date(p.expiryDate).toLocaleDateString()}</div>
                      {!isUsed && !expired && (
                        <div style={{ display: 'flex', gap: '4px', marginTop: '8px' }}>
                          <button onClick={() => copyPromoCode(p.code)} style={{ flex: 1, padding: '6px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: '700' }}>📋</button>
                          <button onClick={() => sharePromoWhatsApp(p)} style={{ flex: 1, padding: '6px', background: '#25D366', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '10px', fontWeight: '700' }}>📱</button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {activeTab === 'customers' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
              <h2 style={{ fontSize: '24px', margin: 0, color: '#fff', fontWeight: '800' }}>👥 Customers</h2>
              <button onClick={() => { setShowContactExport(true); setContactExportPass(''); }} style={{ padding: '10px 18px', background: '#1565C0', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '13px', cursor: 'pointer' }}>📥 Export Contacts</button>
            </div>

            {/* ── CONTACT EXPORT PASSWORD MODAL ── */}
            {showContactExport && (
              <div style={{ position: 'fixed', inset: 0, zIndex: 999, background: 'rgba(0,0,0,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
                <div style={{ background: '#122B45', borderRadius: '16px', padding: '32px 28px', maxWidth: '400px', width: '100%', textAlign: 'center' }}>
                  <div style={{ fontSize: '48px', marginBottom: '8px' }}>🔒</div>
                  <h3 style={{ fontSize: '20px', fontWeight: '800', margin: '0 0 6px', color: '#fff' }}>Export Contacts</h3>
                  <p style={{ fontSize: '13px', color: '#c8e0f4', margin: '0 0 20px' }}>Enter password to download {allCustomers.filter(c=>c.phone).length} customer contacts</p>
                  <input autoFocus type="password" placeholder="Enter password" value={contactExportPass} onChange={e => setContactExportPass(e.target.value)} onKeyPress={async e => {
                    if (e.key !== 'Enter') return;
                    if (!(await isManagerPassword(contactExportPass))) { alert('❌ Wrong password'); setContactExportPass(''); return; }
                    // trigger download
                    document.getElementById('contactExportTrigger').click();
                  }} style={{ width: '100%', padding: '12px', border: '2px solid #1565C0', borderRadius: '8px', fontSize: '16px', boxSizing: 'border-box', marginBottom: '12px', fontWeight: '700' }} />
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button id="contactExportTrigger" onClick={async () => {
                      if (!(await isManagerPassword(contactExportPass))) { alert('❌ Wrong password'); setContactExportPass(''); return; }
                      const rows = allCustomers.filter(c => c.phone);
                      const csv = 'Name,Phone,Total Orders,Total Spent,Loyalty Points,Last Order\n' +
                        rows.map(c => `"${c.name || ''}","${c.phone}",${c.totalOrders||0},${c.totalSpent||0},${c.loyaltyPoints||0},"${c.lastOrder||''}"`).join('\n');
                      const blob = new Blob([csv], { type: 'text/csv' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a'); a.href = url; a.download = `kaapfi-contacts-${new Date().toISOString().split('T')[0]}.csv`; a.click();
                      URL.revokeObjectURL(url);
                      setShowContactExport(false); setContactExportPass('');
                      alert(`✅ Downloaded ${rows.length} contacts!`);
                    }} style={{ padding: '12px 24px', background: '#1565C0', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>📥 Download CSV</button>
                    <button onClick={async () => {
                      if (!(await isManagerPassword(contactExportPass))) { alert('❌ Wrong password'); setContactExportPass(''); return; }
                      const rows = allCustomers.filter(c => c.phone);
                      // Build a printable HTML page and open for PDF save
                      const html = `<html><head><title>Kaapfi Contacts</title><style>body{font-family:Arial;font-size:12px;padding:20px;}h1{font-size:18px;margin-bottom:4px;}p{color:#666;margin-bottom:16px;}table{width:100%;border-collapse:collapse;}th{background:#1565C0;color:#fff;padding:8px;text-align:left;font-size:11px;}td{padding:7px 8px;border-bottom:1px solid #eee;font-size:11px;}tr:nth-child(even){background:#f5f5f5;}</style></head><body><h1>Kaapfi 90's — Customer Contacts</h1><p>Exported: ${new Date().toLocaleDateString('en-IN')} · Total: ${rows.length} customers</p><table><thead><tr><th>#</th><th>Name</th><th>Phone</th><th>Orders</th><th>Spent</th><th>Points</th></tr></thead><tbody>${rows.map((c,i)=>`<tr><td>${i+1}</td><td>${c.name||'-'}</td><td>${c.phone}</td><td>${c.totalOrders||0}</td><td>₹${c.totalSpent||0}</td><td>${c.loyaltyPoints||0}</td></tr>`).join('')}</tbody></table></body></html>`;
                      const w = window.open('', '_blank'); w.document.write(html); w.document.close(); setTimeout(() => w.print(), 400);
                      setShowContactExport(false); setContactExportPass('');
                    }} style={{ padding: '12px 24px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>🖨️ Print / PDF</button>
                    <button onClick={() => { setShowContactExport(false); setContactExportPass(''); }} style={{ padding: '12px 20px', background: '#0F2236', color: '#c8e0f4', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '8px', fontWeight: '700', fontSize: '14px', cursor: 'pointer' }}>Cancel</button>
                  </div>
                </div>
              </div>
            )}

            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <div style={{ display: 'flex', gap: '8px' }}>
                <input type="tel" placeholder="Phone..." value={lookupPhone} onChange={(e) => setLookupPhone(e.target.value)} onKeyPress={(e) => e.key === 'Enter' && performLookup()} style={{ flex: 1, padding: '12px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '16px', background: '#1a3a5c', color: '#fff' }} />
                <button onClick={performLookup} style={{ padding: '12px 24px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700' }}>{lookupLoading ? '⏳' : '🔍'}</button>
              </div>
            </div>
            {lookupCustomer && (
              <div style={{ background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', padding: '24px', borderRadius: '12px', color: '#fff', marginBottom: '16px' }}>
                <div style={{ fontSize: '28px', fontWeight: '700' }}>{lookupCustomer.name || 'Customer'}</div>
                <div style={{ fontSize: '13px', opacity: 1 }}>📱 {lookupCustomer.phone}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', marginTop: '16px' }}>
                  <div><div style={{ fontSize: '11px' }}>Points</div><div style={{ fontSize: '24px', fontWeight: '700' }}>{lookupCustomer.loyaltyPoints || 0}</div></div>
                  <div><div style={{ fontSize: '11px' }}>Orders</div><div style={{ fontSize: '24px', fontWeight: '700' }}>{lookupCustomer.totalOrders || 0}</div></div>
                  <div><div style={{ fontSize: '11px' }}>Spent</div><div style={{ fontSize: '24px', fontWeight: '700' }}>₹{lookupCustomer.totalSpent || 0}</div></div>
                </div>
              </div>
            )}
            {!lookupCustomer && allCustomers.length > 0 && (
              <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px' }}>
                <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '700' }}>🏆 Top ({allCustomers.length})</h3>
                <div style={{ display: 'grid', gap: '8px', maxHeight: '400px', overflowY: 'auto' }}>
                  {allCustomers.slice(0, 20).map(c => (
                    <div key={c.phone} onClick={() => { setLookupPhone(c.phone); performLookup(); }} style={{ padding: '12px', background: '#0F2236', borderRadius: '8px', cursor: 'pointer', display: 'flex', justifyContent: 'space-between' }}>
                      <div>
                        <div style={{ fontWeight: '700', color: '#fff' }}>{c.name || 'Customer'} • {c.phone}</div>
                        <div style={{ fontSize: '11px', color: '#c8e0f4' }}>{c.totalOrders} orders • 🏆 {c.loyaltyPoints}</div>
                      </div>
                      <div style={{ fontSize: '16px', fontWeight: '700', color: '#FC8019' }}>₹{c.totalSpent}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* MARKETING TAB - Password Protected */}
        {activeTab === 'marketing' && (
          <div>
            {!marketingUnlocked ? (
              <div style={{ background: '#122B45', padding: '40px', borderRadius: '12px', maxWidth: '500px', margin: '40px auto', textAlign: 'center' }}>
                <div style={{ fontSize: '64px' }}>🔒</div>
                <h2 style={{ color: '#fff', fontSize: '24px', margin: '12px 0' }}>Marketing Dashboard</h2>
                <p style={{ color: '#c8e0f4', fontSize: '14px', marginBottom: '20px', fontWeight: '600' }}>Password required to access analytics</p>
                <input type="password" placeholder="Enter password" value={marketingPassword} onChange={(e) => setMarketingPassword(e.target.value)} onKeyPress={async (e) => { if (e.key === 'Enter') { if ((await isManagerPassword(marketingPassword))) { setMarketingUnlocked(true); setMarketingPassword(''); } else { alert('❌ Wrong password'); setMarketingPassword(''); } } }} style={{ width: '100%', padding: '14px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '16px', marginBottom: '12px', boxSizing: 'border-box', color: '#000', fontWeight: '700' }} />
                <button onClick={async () => { if ((await isManagerPassword(marketingPassword))) { setMarketingUnlocked(true); setMarketingPassword(''); } else { alert('❌ Wrong password'); setMarketingPassword(''); } }} style={{ width: '100%', padding: '14px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '14px' }}>UNLOCK →</button>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '10px' }}>
                  <h2 style={{ fontSize: '24px', margin: 0, color: '#fff', fontWeight: '800' }}>🎯 Marketing & Analytics</h2>
                  <button onClick={() => { setMarketingUnlocked(false); }} style={{ padding: '8px 16px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontSize: '12px', fontWeight: '700' }}>🔒 Lock</button>
                </div>

                {/* Top Stats */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
                  <div style={{ background: 'linear-gradient(135deg, #4CAF50 0%, #2E7D32 100%)', padding: '16px', borderRadius: '12px', color: '#fff' }}>
                    <div style={{ fontSize: '12px', opacity: 1 }}>Total Revenue</div>
                    <div style={{ fontSize: '28px', fontWeight: '800' }}>₹{orders.reduce((s, o) => s + (o.total || 0), 0).toFixed(0)}</div>
                    <div style={{ fontSize: '11px' }}>{orders.length} total orders</div>
                  </div>
                  <div style={{ background: 'linear-gradient(135deg, #2196F3 0%, #0D47A1 100%)', padding: '16px', borderRadius: '12px', color: '#fff' }}>
                    <div style={{ fontSize: '12px' }}>Avg Order Value</div>
                    <div style={{ fontSize: '28px', fontWeight: '800' }}>₹{orders.length > 0 ? (orders.reduce((s, o) => s + (o.total || 0), 0) / orders.length).toFixed(0) : 0}</div>
                  </div>
                  <div style={{ background: 'linear-gradient(135deg, #9C27B0 0%, #673AB7 100%)', padding: '16px', borderRadius: '12px', color: '#fff' }}>
                    <div style={{ fontSize: '12px' }}>Unique Customers</div>
                    <div style={{ fontSize: '28px', fontWeight: '800' }}>{allCustomers.length}</div>
                  </div>
                  <div style={{ background: 'linear-gradient(135deg, #FC8019 0%, #E64A19 100%)', padding: '16px', borderRadius: '12px', color: '#fff' }}>
                    <div style={{ fontSize: '12px' }}>Items Sold</div>
                    <div style={{ fontSize: '28px', fontWeight: '800' }}>{orders.reduce((s, o) => s + (o.items || []).reduce((a, i) => a + i.quantity, 0), 0)}</div>
                  </div>
                </div>

                {/* Top Selling Items */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>🏆 Top Selling Items</h3>
                  {(() => {
                    const itemStats = {};
                    orders.forEach(o => (o.items || []).forEach(i => {
                      if (!itemStats[i.name]) itemStats[i.name] = { qty: 0, revenue: 0 };
                      itemStats[i.name].qty += i.quantity;
                      itemStats[i.name].revenue += i.price * i.quantity;
                    }));
                    const top = Object.entries(itemStats).sort((a, b) => b[1].qty - a[1].qty).slice(0, 10);
                    return top.length === 0 ? <p style={{ color: '#c8e0f4' }}>No data yet</p> : (
                      <div style={{ display: 'grid', gap: '6px' }}>
                        {top.map(([name, stats], i) => (
                          <div key={name} style={{ padding: '10px', background: '#0F2236', borderRadius: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <span style={{ fontSize: '18px', fontWeight: '800' }}>{i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `#${i+1}`}</span>
                              <span style={{ fontSize: '14px', fontWeight: '700', color: '#fff' }}>{name}</span>
                            </div>
                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019' }}>{stats.qty} sold</div>
                              <div style={{ fontSize: '11px', color: '#c8e0f4', fontWeight: '600' }}>₹{stats.revenue}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                {/* Hourly Pattern */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>⏰ Best Hours (When Customers Order)</h3>
                  {(() => {
                    const hourly = {};
                    orders.forEach(o => {
                      try {
                        const h = new Date(o.timestamp).getHours();
                        hourly[h] = (hourly[h] || 0) + 1;
                      } catch (e) {}
                    });
                    const sortedHours = Object.entries(hourly).sort((a, b) => b[1] - a[1]).slice(0, 5);
                    return sortedHours.length === 0 ? <p style={{ color: '#c8e0f4' }}>No data yet</p> : (
                      <div style={{ display: 'grid', gap: '6px' }}>
                        {sortedHours.map(([hour, count], i) => {
                          const h = parseInt(hour);
                          const label = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h-12} PM`;
                          return (
                            <div key={hour} style={{ padding: '10px', background: '#0F2236', borderRadius: '6px', display: 'flex', justifyContent: 'space-between' }}>
                              <span style={{ fontSize: '14px', fontWeight: '700', color: '#fff' }}>{i === 0 ? '⭐' : ''} {label}</span>
                              <span style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019' }}>{count} orders</span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>

                {/* Day of Week Pattern */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>📅 Best Days of Week</h3>
                  {(() => {
                    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
                    const daily = {};
                    orders.forEach(o => {
                      try {
                        const d = new Date(o.timestamp).getDay();
                        if (!daily[d]) daily[d] = { count: 0, revenue: 0 };
                        daily[d].count++;
                        daily[d].revenue += o.total || 0;
                      } catch (e) {}
                    });
                    const sortedDays = Object.entries(daily).sort((a, b) => b[1].count - a[1].count);
                    return sortedDays.length === 0 ? <p style={{ color: '#c8e0f4' }}>No data yet</p> : (
                      <div style={{ display: 'grid', gap: '6px' }}>
                        {sortedDays.map(([day, stats], i) => (
                          <div key={day} style={{ padding: '10px', background: '#0F2236', borderRadius: '6px', display: 'flex', justifyContent: 'space-between' }}>
                            <span style={{ fontSize: '14px', fontWeight: '700', color: '#fff' }}>{i === 0 ? '⭐' : ''} {dayNames[day]}</span>
                            <div style={{ textAlign: 'right' }}>
                              <div style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019' }}>{stats.count} orders</div>
                              <div style={{ fontSize: '11px', color: '#c8e0f4', fontWeight: '600' }}>₹{stats.revenue.toFixed(0)}</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                {/* Customer Segments */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>👥 Customer Segments</h3>
                  {(() => {
                    const vip = allCustomers.filter(c => c.totalOrders >= 10);
                    const regular = allCustomers.filter(c => c.totalOrders >= 5 && c.totalOrders < 10);
                    const occasional = allCustomers.filter(c => c.totalOrders >= 2 && c.totalOrders < 5);
                    const newCus = allCustomers.filter(c => c.totalOrders === 1);
                    const segments = [
                      { name: '🌟 VIP (10+)', list: vip, color: '#9C27B0' },
                      { name: '💎 Regular (5-9)', list: regular, color: '#4CAF50' },
                      { name: '☕ Occasional (2-4)', list: occasional, color: '#2196F3' },
                      { name: '🆕 New (1)', list: newCus, color: '#FC8019' },
                    ];
                    return (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
                        {segments.map(s => (
                          <div key={s.name} style={{ padding: '12px', background: '#0F2236', borderRadius: '8px', borderLeft: `4px solid ${s.color}` }}>
                            <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>{s.name}</div>
                            <div style={{ fontSize: '24px', fontWeight: '800', color: s.color }}>{s.list.length}</div>
                            <div style={{ fontSize: '11px', color: '#c8e0f4', fontWeight: '600' }}>₹{s.list.reduce((sum, c) => sum + (c.totalSpent || 0), 0)} spent</div>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                {/* Customer Insights - Predictive */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>🔮 Customer Insights & Marketing Opportunities</h3>
                  {(() => {
                    const customerPatterns = [];
                    allCustomers.slice(0, 10).forEach(c => {
                      if (!c.phone) return;
                      const custOrders = orders.filter(o => o.customerPhone === c.phone);
                      if (custOrders.length < 2) return;
                      
                      // Favorite item
                      const itemCounts = {};
                      custOrders.forEach(o => (o.items || []).forEach(i => {
                        itemCounts[i.name] = (itemCounts[i.name] || 0) + i.quantity;
                      }));
                      const favItem = Object.entries(itemCounts).sort((a, b) => b[1] - a[1])[0];
                      
                      // Favorite hour
                      const hours = custOrders.map(o => { try { return new Date(o.timestamp).getHours(); } catch (e) { return null; } }).filter(h => h !== null);
                      const hourMode = hours.length > 0 ? hours.sort((a,b) => hours.filter(v => v===a).length - hours.filter(v => v===b).length).pop() : null;
                      
                      // Days since last order
                      const daysSince = c.lastOrder ? Math.floor((Date.now() - new Date(c.lastOrder)) / 86400000) : 0;
                      
                      if (favItem && hourMode !== null) {
                        customerPatterns.push({
                          name: c.name || 'Customer',
                          phone: c.phone,
                          favItem: favItem[0],
                          favHour: hourMode,
                          daysSince,
                          totalOrders: c.totalOrders,
                        });
                      }
                    });
                    
                    return customerPatterns.length === 0 ? <p style={{ color: '#c8e0f4' }}>Need more order data</p> : (
                      <div style={{ display: 'grid', gap: '8px' }}>
                        {customerPatterns.map(p => {
                          const hourLabel = p.favHour === 0 ? '12 AM' : p.favHour < 12 ? `${p.favHour} AM` : p.favHour === 12 ? '12 PM' : `${p.favHour-12} PM`;
                          const shouldContact = p.daysSince > 7;
                          const msg = `Hi ${p.name}! 👋 Missing your ${p.favItem} at ${hourLabel}? Come visit Kaapfi 90's today! ☕`;
                          return (
                            <div key={p.phone} style={{ padding: '12px', background: shouldContact ? 'rgba(252,128,25,0.12)' : '#0F2236', borderRadius: '8px', border: shouldContact ? '2px solid #FC8019' : '1px solid rgba(255,255,255,0.08)' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                                <div style={{ fontSize: '14px', fontWeight: '800', color: '#fff' }}>{p.name} ({p.phone})</div>
                                {shouldContact && <span style={{ fontSize: '10px', background: '#E64A19', color: '#fff', padding: '2px 8px', borderRadius: '10px', fontWeight: '700' }}>⚠️ {p.daysSince}d away</span>}
                              </div>
                              <div style={{ fontSize: '12px', color: '#c8e0f4', fontWeight: '600' }}>
                                🌟 Likes: <strong style={{ color: '#FC8019' }}>{p.favItem}</strong> • ⏰ Usually orders: <strong style={{ color: '#90CAF9' }}>{hourLabel}</strong> • 📦 {p.totalOrders} orders
                              </div>
                              <div style={{ marginTop: '8px' }}>
                                <button onClick={() => window.open(`https://wa.me/91${p.phone}?text=${encodeURIComponent(msg)}`, '_blank')} style={{ padding: '6px 12px', background: '#25D366', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px', fontWeight: '700' }}>📱 Send WhatsApp</button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>

                {/* Backup - Email CSV */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>📧 Backup & Export</h3>
                  <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '12px' }}>Download complete backup as CSV (can forward to your email)</p>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button onClick={() => downloadCSV(orders, `kaapfi-all-orders-${new Date().toISOString().split('T')[0]}.csv`)} style={{ padding: '12px 20px', background: '#4CAF50', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📥 All Orders CSV</button>
                    <button onClick={() => {
                      const customerCSV = 'Name,Phone,Total Orders,Total Spent,Loyalty Points,First Order,Last Order\n' + allCustomers.map(c => `"${c.name || ''}","${c.phone}",${c.totalOrders || 0},${c.totalSpent || 0},${c.loyaltyPoints || 0},"${c.firstOrder || ''}","${c.lastOrder || ''}"`).join('\n');
                      const blob = new Blob([customerCSV], { type: 'text/csv' });
                      const a = document.createElement('a');
                      a.href = URL.createObjectURL(blob);
                      a.download = `kaapfi-customers-${new Date().toISOString().split('T')[0]}.csv`;
                      a.click();
                    }} style={{ padding: '12px 20px', background: '#2196F3', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📥 Customers CSV</button>
                    <button onClick={() => {
                      const expenseCSV = 'Date,Time,Description,Category,Amount,Paid By\n' + expenses.map(e => `"${e.date}","${e.time}","${e.description}","${e.category}",${e.amount},"${e.paidBy}"`).join('\n');
                      const blob = new Blob([expenseCSV], { type: 'text/csv' });
                      const a = document.createElement('a');
                      a.href = URL.createObjectURL(blob);
                      a.download = `kaapfi-expenses-${new Date().toISOString().split('T')[0]}.csv`;
                      a.click();
                    }} style={{ padding: '12px 20px', background: '#E64A19', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700' }}>📥 Expenses CSV</button>
                  </div>
                  <p style={{ fontSize: '11px', color: '#c8e0f4', fontWeight: '600', marginTop: '12px', fontStyle: 'italic' }}>💡 Tip: Email these CSV files to yourself at {settings.phone.replace('+91 ', '')} for backup</p>
                </div>

                {/* 40-Day Customer History Download */}
                <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginTop: '16px' }}>
                  <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>📊 Customer History (Last 40 Days)</h3>
                  <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '12px' }}>Download complete customer data with order history, favorite items, and visit patterns</p>
                  <button onClick={() => {
                    const fortyDaysAgo = Date.now() - 40 * 86400000;
                    const recentCustomers = allCustomers.filter(c => {
                      const lastOrderTime = c.lastOrder ? new Date(c.lastOrder).getTime() : 0;
                      return lastOrderTime >= fortyDaysAgo;
                    });
                    
                    if (recentCustomers.length === 0) {
                      alert('No customer data in last 40 days');
                      return;
                    }
                    
                    const csv = 'Name,Phone,Total Orders,Total Spent,Loyalty Points,First Order,Last Order,Days Since Last Visit,Favorite Item,Avg Order Value\n' + 
                      recentCustomers.map(c => {
                        const daysSince = c.lastOrder ? Math.floor((Date.now() - new Date(c.lastOrder)) / 86400000) : 'N/A';
                        const custOrders = orders.filter(o => o.customerPhone === c.phone);
                        const itemCounts = {};
                        custOrders.forEach(o => (o.items || []).forEach(i => {
                          itemCounts[i.name] = (itemCounts[i.name] || 0) + i.quantity;
                        }));
                        const favItem = Object.entries(itemCounts).length > 0 ? Object.entries(itemCounts).sort((a, b) => b[1] - a[1])[0][0] : 'N/A';
                        const avgValue = c.totalOrders > 0 ? Math.round(c.totalSpent / c.totalOrders) : 0;
                        
                        return `"${c.name || ''}","${c.phone}",${c.totalOrders || 0},${c.totalSpent || 0},${c.loyaltyPoints || 0},"${c.firstOrder || ''}","${c.lastOrder || ''}","${daysSince}","${favItem}","${avgValue}"`;
                      }).join('\n');
                    
                    const blob = new Blob([csv], { type: 'text/csv' });
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(blob);
                    a.download = `kaapfi-customers-40days-${new Date().toISOString().split('T')[0]}.csv`;
                    a.click();
                    alert(`✅ Downloaded ${recentCustomers.length} customers from last 40 days!\n\nIncludes: Names, orders, spending, favorite items & visit patterns.`);
                  }} style={{ padding: '12px 20px', background: '#9C27B0', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700', width: '100%' }}>📥 Download 40-Day Customer History</button>
                  
                  <div style={{ marginTop: '16px', padding: '12px', background: 'rgba(156,39,176,0.15)', borderRadius: '8px', border: '1px solid rgba(156,39,176,0.4)' }}>
                    <div style={{ fontSize: '12px', color: '#CE93D8', fontWeight: '700', marginBottom: '6px' }}>📌 What's Included in CSV:</div>
                    <ul style={{ margin: '4px 0', paddingLeft: '20px', fontSize: '11px', color: '#c8e0f4', fontWeight: '600', lineHeight: '1.8' }}>
                      <li>Customer name, phone, total orders</li>
                      <li>Total amount spent & loyalty points</li>
                      <li>First and last order dates</li>
                      <li>Days since last visit (for follow-up)</li>
                      <li>Favorite item ordered (for personalization)</li>
                      <li>Average order value (spending pattern)</li>
                    </ul>
                    <div style={{ marginTop: '8px', fontSize: '11px', color: '#CE93D8', fontWeight: '700', fontStyle: 'italic' }}>
                      💡 Perfect for WhatsApp marketing & customer retention!
                    </div>
                  </div>
                </div>

                {/* ── WHATSAPP NUMBERS EXPORT ── */}
                <div style={{ background: '#122B45', borderRadius: '12px', padding: '20px', marginTop: '16px', border: '2px solid #25D366' }}>
                  <h3 style={{ margin: '0 0 8px', fontSize: '16px', fontWeight: '800', color: '#69F0AE' }}>📱 WhatsApp Numbers Export</h3>
                  <p style={{ fontSize: '13px', color: '#c8e0f4', margin: '0 0 12px', fontWeight: '600' }}>
                    {allCustomers.filter(c => c.phone).length} customers with phone numbers — ready to message
                  </p>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <button onClick={() => {
                      const phones = allCustomers.filter(c => c.phone).map(c => c.phone);
                      if (phones.length === 0) { alert('No phone numbers found'); return; }
                      const csv = 'Phone Number\n' + phones.join('\n');
                      const blob = new Blob([csv], { type: 'text/csv' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a'); a.href = url; a.download = `kaapfi-whatsapp-${new Date().toISOString().split('T')[0]}.csv`; a.click();
                      URL.revokeObjectURL(url);
                      alert(`✅ Downloaded ${phones.length} WhatsApp numbers!`);
                    }} style={{ padding: '12px 20px', background: '#25D366', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>
                      📥 Download CSV
                    </button>
                    <button onClick={() => {
                      const phones = allCustomers.filter(c => c.phone).map(c => c.phone);
                      if (phones.length === 0) { alert('No phone numbers found'); return; }
                      const content = `${settings.cafeName} - WhatsApp Numbers\nExported: ${new Date().toLocaleDateString('en-IN')}\nTotal: ${phones.length}\n\n` + phones.join('\n');
                      const blob = new Blob([content], { type: 'text/plain' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a'); a.href = url; a.download = `kaapfi-whatsapp-${new Date().toISOString().split('T')[0]}.txt`; a.click();
                      URL.revokeObjectURL(url);
                    }} style={{ padding: '12px 20px', background: '#128C7E', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '14px', cursor: 'pointer' }}>
                      📄 Download TXT
                    </button>
                  </div>
                  <div style={{ marginTop: '10px', fontSize: '11px', color: '#c8e0f4', fontWeight: '600' }}>
                    💡 Import CSV into WhatsApp Business or bulk message tool
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* MENU MANAGER TAB */}
        {activeTab === 'menumanager' && (
          <div>
            {/* Data Security Status - Show first */}
            <div style={{ background: 'rgba(76,175,80,0.1)', padding: '16px', borderRadius: '12px', marginBottom: '20px', border: '2px solid rgba(76,175,80,0.4)' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 8px', color: '#69F0AE', fontWeight: '800' }}>🔒 Data Security Status</h3>
              <div style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', lineHeight: '1.8' }}>
                <div style={{ marginBottom: '6px' }}>✅ All customer data is stored on this device</div>
                <div style={{ marginBottom: '6px' }}>✅ {orders.length} orders backed up securely</div>
                <div style={{ marginBottom: '6px' }}>✅ {allCustomers.length} customers saved permanently</div>
                <div style={{ marginBottom: '6px' }}>✅ Code updates never delete your data</div>
                <div style={{ marginTop: '12px', padding: '10px', background: 'rgba(76,175,80,0.08)', borderRadius: '6px', fontSize: '12px', border: '1px solid rgba(76,175,80,0.3)', color: '#c8e0f4' }}>
                  💡 <strong style={{ color: '#69F0AE' }}>Weekly Backup Tip:</strong> Download customer CSV from Marketing tab every Monday for extra safety
                </div>
              </div>
            </div>
            
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '800' }}>📸 Menu Manager</h2>

            <div style={{ background: 'rgba(252,128,25,0.1)', padding: '16px', borderRadius: '12px', marginBottom: '20px', border: '2px solid rgba(252,128,25,0.4)' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 8px', color: '#FC8019', fontWeight: '800' }}>💡 How This Works</h3>
              <ul style={{ margin: '8px 0', paddingLeft: '20px', color: '#c8e0f4', fontSize: '13px', fontWeight: '600', lineHeight: '1.6' }}>
                <li>Upload photos and create beautiful banners for your menu</li>
                <li>Customers will see this content on the Public Menu tab</li>
                <li>Share the Public Menu tab link or generate QR code</li>
                <li>Content updates instantly when you upload</li>
              </ul>
            </div>

            {/* Upload Hero Banner */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>🎨 Hero Banner (Top of Menu)</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '12px' }}>Upload a promotional banner like "Lunch Feast" or "Today's Special"</p>
              <input 
                type="file" 
                accept="image/*,video/*" 
                onChange={(e) => {
                  const file = e.target.files[0];
                  if (file) {
                    if (file.size > 5000000) { alert('❌ File too large! Max 5MB'); return; }
                    const reader = new FileReader();
                    reader.onload = (event) => {
                      localStorage.setItem('heroBanner', event.target.result);
                      setHeroBanner(event.target.result);
                      alert('✅ Banner uploaded! Check Public Menu tab');
                    };
                    reader.readAsDataURL(file);
                  }
                }}
                style={{ padding: '12px', border: '2px dashed #FC8019', borderRadius: '8px', width: '100%', boxSizing: 'border-box', cursor: 'pointer', background: '#fff', color: '#000', fontWeight: '600' }}
              />
              {heroBanner && (
                <div style={{ marginTop: '12px' }}>
                  <p style={{ fontSize: '12px', color: '#4CAF50', fontWeight: '700', marginBottom: '8px' }}>✓ Active Banner:</p>
                  <div style={{ position: 'relative' }}>
                    <img src={heroBanner} style={{ width: '100%', maxHeight: '200px', objectFit: 'cover', borderRadius: '8px' }} alt="Hero Banner" />
                    <button onClick={() => { 
                      if (window.confirm('Remove hero banner?')) {
                        localStorage.removeItem('heroBanner'); 
                        setHeroBanner(''); 
                        alert('✅ Banner removed'); 
                      }
                    }} style={{ position: 'absolute', top: '8px', right: '8px', padding: '6px 12px', background: 'rgba(230, 74, 25, 0.9)', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700', fontSize: '12px' }}>🗑️ Remove</button>
                  </div>
                </div>
              )}
            </div>

            {/* Daily Offer */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019', fontWeight: '800' }}>🔥 Today's Special Offer</h3>
              <input 
                type="text" 
                placeholder="e.g., Lunch Combo - Save ₹50! (11 AM - 3 PM)" 
                defaultValue={dailyOffer}
                onBlur={(e) => {
                  localStorage.setItem('dailyOffer', e.target.value);
                  setDailyOffer(e.target.value);
                  alert('✅ Offer text updated!');
                }}
                style={{ width: '100%', padding: '12px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '14px', color: '#000', fontWeight: '700', boxSizing: 'border-box', marginBottom: '12px' }}
              />
              <p style={{ fontSize: '12px', color: '#c8e0f4', fontWeight: '600', marginBottom: '8px' }}>Upload offer image (optional):</p>
              <input 
                type="file" 
                accept="image/*" 
                onChange={(e) => {
                  const file = e.target.files[0];
                  if (file) {
                    if (file.size > 3000000) { alert('❌ File too large! Max 3MB'); return; }
                    const reader = new FileReader();
                    reader.onload = (event) => {
                      localStorage.setItem('dailyOfferImage', event.target.result);
                      setDailyOfferImage(event.target.result);
                      alert('✅ Offer image uploaded!');
                    };
                    reader.readAsDataURL(file);
                  }
                }}
                style={{ padding: '10px', border: '1px solid #ddd', borderRadius: '6px', width: '100%', boxSizing: 'border-box', color: '#000', fontWeight: '600' }}
              />
              {dailyOfferImage && (
                <div style={{ marginTop: '12px', position: 'relative' }}>
                  <img src={dailyOfferImage} style={{ width: '100%', maxHeight: '150px', objectFit: 'cover', borderRadius: '8px' }} alt="Daily Offer" />
                  <button onClick={() => { 
                    if (window.confirm('Remove offer image?')) {
                      localStorage.removeItem('dailyOfferImage'); 
                      setDailyOfferImage(''); 
                    }
                  }} style={{ position: 'absolute', top: '8px', right: '8px', padding: '6px 12px', background: 'rgba(230, 74, 25, 0.9)', color: '#fff', border: 'none', borderRadius: '6px', cursor: 'pointer', fontWeight: '700', fontSize: '11px' }}>Remove</button>
                </div>
              )}
            </div>

            {/* Custom Menu Domain */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FC8019', fontWeight: '800' }}>🌐 Custom Menu URL</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '12px' }}>Set your custom domain for QR codes (e.g. https://menu.atkaapfi.com). Leave blank to use current site URL.</p>
              <input type="text" placeholder="https://menu-kaapfi.vercel.app" defaultValue={settings.menuDomain || 'https://menu-kaapfi.vercel.app'} onBlur={e => updateSettings({ ...settings, menuDomain: e.target.value.trim() })} style={{ width: '100%', padding: '12px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '14px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
            </div>

            {/* Per-Table QR Codes */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FC8019', fontWeight: '800' }}>📱 Per-Table QR Codes</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '16px' }}>Scan → customer is auto-assigned to that table and sees only it as pre-selected.</p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: '12px' }}>
                {[1, 2, 3, 4, 'TA'].map(t => {
                  const label = t === 'TA' ? 'Takeaway' : `Table ${t}`;
                  const menuDomain = (settings.menuDomain || 'https://menu-kaapfi.vercel.app').replace(/\/$/, '');
                  const url = `${menuDomain}?table=${t}`;
                  return (
                    <div key={t} style={{ background: '#0F2236', borderRadius: '10px', padding: '14px', textAlign: 'center', border: '1px solid rgba(255,255,255,0.1)' }}>
                      <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff', marginBottom: '10px' }}>{label}</div>
                      <img src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(url)}`} alt={label} style={{ width: '100px', height: '100px', borderRadius: '6px' }} />
                      <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        <a href={`https://api.qrserver.com/v1/create-qr-code/?size=600x600&data=${encodeURIComponent(url)}`} download={`kaapfi-qr-${label.replace(' ','-')}.png`} style={{ display: 'block', padding: '7px', background: '#FC8019', color: '#fff', textDecoration: 'none', borderRadius: '6px', fontWeight: '700', fontSize: '11px' }}>⬇️ Download</a>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Public Menu Headline */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FC8019', fontWeight: '800' }}>✏️ Public Menu Headline</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '12px' }}>The big headline customers see above the menu items.</p>
              <input
                type="text"
                placeholder="e.g., What are you craving for?"
                defaultValue={settings.publicMenuHeadline || "What are you craving for?"}
                onBlur={(e) => updateSettings({ ...settings, publicMenuHeadline: e.target.value })}
                style={{ width: '100%', padding: '12px', border: '2px solid #FC8019', borderRadius: '8px', fontSize: '14px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }}
              />
            </div>

            {/* Featured / Today's Special */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px', border: '2px solid rgba(255,213,79,0.4)' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FFD54F', fontWeight: '800' }}>⭐ Featured / Today's Special</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '14px' }}>Check items to pin them as "Today's Specials" on the customer menu page.</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {menuItems.map(item => (
                  <label key={item.id} style={{ display: 'flex', alignItems: 'center', gap: '5px', background: featuredItems.includes(item.id) ? 'rgba(252,128,25,0.2)' : '#0F2236', padding: '7px 12px', borderRadius: '20px', cursor: 'pointer', border: featuredItems.includes(item.id) ? '2px solid #FC8019' : '1.5px solid rgba(255,255,255,0.12)', fontSize: '12px', fontWeight: '700', color: '#fff', transition: 'all 0.15s' }}>
                    <input type="checkbox" checked={featuredItems.includes(item.id)} onChange={() => {
                      const updated = featuredItems.includes(item.id) ? featuredItems.filter(id => id !== item.id) : [...featuredItems, item.id];
                      setFeaturedItems(updated);
                      localStorage.setItem('featuredItems', JSON.stringify(updated));
                    }} style={{ accentColor: '#FC8019', width: '14px', height: '14px' }} />
                    <span>{item.emoji} {item.name}</span>
                    {featuredItems.includes(item.id) && <span style={{ color: '#FC8019' }}>⭐</span>}
                  </label>
                ))}
              </div>
              {featuredItems.length > 0 && (
                <div style={{ marginTop: '10px', padding: '8px 12px', background: 'rgba(252,128,25,0.15)', borderRadius: '8px', fontSize: '12px', fontWeight: '700', color: '#FC8019' }}>
                  ✅ {featuredItems.length} item{featuredItems.length > 1 ? 's' : ''} featured — visible as "Today's Specials" on customer menu
                </div>
              )}
            </div>

            {/* ── VIDEO REELS (Top 3 Featured) ── */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginBottom: '20px', border: '2px solid rgba(233,30,99,0.5)' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#F48FB1', fontWeight: '800' }}>🎬 Video Reels — Top 3 Dishes</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '16px' }}>
                Paste a YouTube, Instagram or direct MP4 video URL for up to 3 dishes. Customers see these as a video reel on the menu. (Videos hosted externally — no storage used here.)
              </p>
              {[0, 1, 2].map(idx => {
                const reel = reelItems[idx] || {};
                return (
                  <div key={idx} style={{ background: '#0F2236', borderRadius: '10px', padding: '14px', marginBottom: '12px', border: '1px solid rgba(233,30,99,0.3)' }}>
                    <div style={{ fontSize: '12px', fontWeight: '800', color: '#F48FB1', marginBottom: '10px' }}>🎬 Reel #{idx + 1}</div>
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '8px', flexWrap: 'wrap' }}>
                      <select value={reel.itemId || ''} onChange={e => {
                        const updated = [...reelItems]; updated[idx] = { ...(updated[idx] || {}), itemId: Number(e.target.value) };
                        setReelItems(updated); localStorage.setItem('reelItems', JSON.stringify(updated));
                      }} style={{ flex: 1, padding: '8px', border: '1.5px solid #f06292', borderRadius: '6px', fontSize: '12px', fontWeight: '700', color: '#000', minWidth: '150px' }}>
                        <option value="">— Pick a dish —</option>
                        {menuItems.map(item => <option key={item.id} value={item.id}>{item.emoji} {item.name} · ₹{item.price}</option>)}
                      </select>
                    </div>
                    <input type="url" placeholder="Paste YouTube / Instagram / MP4 URL" value={reel.videoUrl || ''} onChange={e => {
                      const updated = [...reelItems]; updated[idx] = { ...(updated[idx] || {}), videoUrl: e.target.value };
                      setReelItems(updated); localStorage.setItem('reelItems', JSON.stringify(updated));
                    }} style={{ width: '100%', padding: '8px 10px', border: '1.5px solid #f06292', borderRadius: '6px', fontSize: '12px', fontWeight: '600', color: '#000', boxSizing: 'border-box' }} />
                    {reel.videoUrl && (
                      <div style={{ marginTop: '8px', fontSize: '11px', color: '#F48FB1', fontWeight: '700' }}>
                        ✅ Video URL saved — will show on customer menu
                        <button onClick={() => {
                          const updated = [...reelItems]; updated[idx] = {};
                          setReelItems(updated); localStorage.setItem('reelItems', JSON.stringify(updated));
                        }} style={{ marginLeft: '8px', padding: '2px 8px', background: 'none', border: '1px solid #c2185b', borderRadius: '4px', color: '#c2185b', fontSize: '10px', cursor: 'pointer', fontWeight: '700' }}>Remove</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Per-Item Photo Upload */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FC8019', fontWeight: '800' }}>🍽️ Menu Item Photos</h3>
              <p style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '600', marginBottom: '16px' }}>Upload a photo for each item — shown on the customer menu page.</p>
              <div style={{ display: 'grid', gap: '12px' }}>
                {menuItems.map(item => (
                  <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', background: '#0F2236', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.08)' }}>
                    <div style={{ width: '60px', height: '60px', borderRadius: '8px', overflow: 'hidden', flexShrink: 0, background: '#e0e0e0', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '28px' }}>
                      {menuItemImages[item.id] ? <img src={menuItemImages[item.id]} alt={item.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : item.emoji}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff', marginBottom: '2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                      <div style={{ fontSize: '11px', color: '#c8e0f4', marginBottom: '6px' }}>₹{item.price} • {item.category}</div>
                      <input type="file" accept="image/*,video/*" id={`img-${item.id}`} style={{ display: 'none' }} onChange={(e) => {
                        const file = e.target.files[0];
                        if (!file) return;
                        if (file.size > 3000000) { alert('❌ Max 3MB'); return; }
                        const reader = new FileReader();
                        reader.onload = (ev) => {
                          const updated = { ...menuItemImages, [item.id]: ev.target.result };
                          setMenuItemImages(updated);
                          localStorage.setItem('menuItemImages', JSON.stringify(updated));
                          alert(`✅ Photo uploaded for ${item.name}`);
                        };
                        reader.readAsDataURL(file);
                      }} />
                      <label htmlFor={`img-${item.id}`} style={{ display: 'inline-block', padding: '6px 12px', background: menuItemImages[item.id] ? '#e8f5e9' : '#FC8019', color: menuItemImages[item.id] ? '#2E7D32' : '#fff', borderRadius: '6px', fontWeight: '700', fontSize: '11px', cursor: 'pointer' }}>
                        {menuItemImages[item.id] ? '✏️ Change Photo' : '📸 Add Photo'}
                      </label>
                      {menuItemImages[item.id] && (
                        <button onClick={() => {
                          const updated = { ...menuItemImages };
                          delete updated[item.id];
                          setMenuItemImages(updated);
                          localStorage.setItem('menuItemImages', JSON.stringify(updated));
                        }} style={{ marginLeft: '8px', padding: '6px 12px', background: '#fff', color: '#E64A19', border: '1px solid #E64A19', borderRadius: '6px', fontWeight: '700', fontSize: '11px', cursor: 'pointer' }}>Remove</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>


            {/* ── CART REVENUE ENGINE ADMIN ── */}
            <div style={{ background: '#122B45', padding: '20px', borderRadius: '12px', marginTop: '20px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 4px', color: '#FC8019', fontWeight: '800' }}>🎯 Cart Revenue Engine</h3>
              <p style={{ fontSize: '12px', color: '#c8e0f4', fontWeight: '600', marginBottom: '16px' }}>Smart upsell popup shown once per session when cart is below threshold. Score = 0.4×Margin + 0.3×Popularity + 0.3×Relevance.</p>

              {/* ── RULE CONFIG ── */}
              <div style={{ background: '#0F2236', padding: '14px', borderRadius: '10px', marginBottom: '16px', border: '1px solid rgba(30,79,161,0.5)' }}>
                <div style={{ fontSize: '13px', fontWeight: '800', color: '#90CAF9', marginBottom: '12px' }}>⚙️ Rule Configuration</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px', marginBottom: '10px' }}>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Cart Threshold ₹</label>
                    <input type="number" value={upsellSettings.cartThreshold} onChange={(e) => setUpsellSettings(p => ({ ...p, cartThreshold: Number(e.target.value) }))} style={{ width: '100%', padding: '8px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Max Items to Show (1–3)</label>
                    <input type="number" min="1" max="3" value={upsellSettings.maxItems} onChange={(e) => setUpsellSettings(p => ({ ...p, maxItems: Number(e.target.value) }))} style={{ width: '100%', padding: '8px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Countdown Seconds</label>
                    <input type="number" min="10" max="120" value={upsellSettings.countdownSeconds} onChange={(e) => setUpsellSettings(p => ({ ...p, countdownSeconds: Number(e.target.value) }))} style={{ width: '100%', padding: '8px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', paddingTop: '18px' }}>
                    <input type="checkbox" id="showCd" checked={upsellSettings.showCountdown !== false} onChange={(e) => setUpsellSettings(p => ({ ...p, showCountdown: e.target.checked }))} style={{ width: '16px', height: '16px', accentColor: '#1E4FA1' }} />
                    <label htmlFor="showCd" style={{ fontSize: '12px', fontWeight: '700', color: '#333', cursor: 'pointer' }}>Show Countdown Timer</label>
                  </div>
                </div>
                <button onClick={async () => { await saveUpsellSettingsToCloud(upsellSettings); alert('✅ Settings saved!'); }} style={{ padding: '8px 18px', background: '#1E4FA1', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '12px', cursor: 'pointer' }}>Save Settings</button>
              </div>

              {/* ── ADD UPSELL ITEM ── */}
              <div style={{ background: '#0F2236', padding: '16px', borderRadius: '10px', marginBottom: '16px', border: '1px solid rgba(255,255,255,0.1)' }}>
                <div style={{ fontSize: '13px', fontWeight: '800', color: '#FC8019', marginBottom: '12px' }}>➕ Add Upsell Item</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Item Name *</label>
                    <input type="text" placeholder="e.g., Cold Brew" value={newUpsellItem.name} onChange={(e) => setNewUpsellItem(p => ({ ...p, name: e.target.value }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Category</label>
                    <input type="text" placeholder="e.g., Cold Brew" value={newUpsellItem.category} onChange={(e) => setNewUpsellItem(p => ({ ...p, category: e.target.value }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Original Price ₹</label>
                    <input type="number" placeholder="199" value={newUpsellItem.originalPrice} onChange={(e) => setNewUpsellItem(p => ({ ...p, originalPrice: e.target.value }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Offer Price ₹ *</label>
                    <input type="number" placeholder="149" value={newUpsellItem.discountPrice} onChange={(e) => setNewUpsellItem(p => ({ ...p, discountPrice: e.target.value }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #FC8019', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Margin Score 0–100</label>
                    <input type="number" min="0" max="100" placeholder="60" value={newUpsellItem.marginScore} onChange={(e) => setNewUpsellItem(p => ({ ...p, marginScore: Number(e.target.value) }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Popularity Score 0–100</label>
                    <input type="number" min="0" max="100" placeholder="50" value={newUpsellItem.popularityScore} onChange={(e) => setNewUpsellItem(p => ({ ...p, popularityScore: Number(e.target.value) }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Priority 1–10 (manual override)</label>
                    <input type="number" min="1" max="10" placeholder="5" value={newUpsellItem.priority} onChange={(e) => setNewUpsellItem(p => ({ ...p, priority: Number(e.target.value) }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '11px', color: '#555', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Relevance Tags (comma-sep)</label>
                    <input type="text" placeholder="coffee, snack, beverage" value={newUpsellItem.tags} onChange={(e) => setNewUpsellItem(p => ({ ...p, tags: e.target.value }))} style={{ width: '100%', padding: '9px', border: '1.5px solid #ddd', borderRadius: '6px', fontSize: '13px', color: '#000', fontWeight: '700', boxSizing: 'border-box' }} />
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                  <input type="checkbox" id="upsellActive" checked={newUpsellItem.isActive} onChange={(e) => setNewUpsellItem(p => ({ ...p, isActive: e.target.checked }))} style={{ width: '16px', height: '16px', accentColor: '#4CAF50' }} />
                  <label htmlFor="upsellActive" style={{ fontSize: '12px', fontWeight: '700', color: '#333', cursor: 'pointer' }}>Active (show in popup)</label>
                </div>
                <button onClick={async () => {
                  if (!newUpsellItem.name || !newUpsellItem.discountPrice) { alert('Name and Offer Price required'); return; }
                  const item = { ...newUpsellItem, id: Date.now(), discountPrice: Number(newUpsellItem.discountPrice), originalPrice: Number(newUpsellItem.originalPrice) || 0 };
                  const updated = [...upsellItems, item];
                  setUpsellItems(updated);
                  await saveUpsellItemsToCloud(updated);
                  setNewUpsellItem({ name: '', discountPrice: '', originalPrice: '', category: '', tags: '', marginScore: 60, popularityScore: 50, priority: 5, isActive: true });
                  alert('✅ Upsell item added!');
                }} style={{ padding: '10px 20px', background: '#FC8019', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: '800', fontSize: '13px', cursor: 'pointer' }}>Add to Upsell Pool</button>
              </div>

              {/* ── ITEMS LIST ── */}
              {upsellItems.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '20px', color: '#aaa', fontSize: '13px', fontWeight: '600' }}>No upsell items yet. Add some above!</div>
              ) : (
                <div>
                  <div style={{ fontSize: '12px', fontWeight: '700', color: '#999', marginBottom: '8px' }}>UPSELL POOL ({upsellItems.filter(u => u.isActive !== false).length} active)</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {upsellItems.map(item => {
                      const isItemActive = item.isActive !== false;
                      return (
                        <div key={item.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '12px', background: isItemActive ? '#f9fff9' : '#fafafa', borderRadius: '10px', border: `1px solid ${isItemActive ? '#c8e6c9' : '#e0e0e0'}` }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontSize: '13px', fontWeight: '800', color: '#000' }}>{item.name}</span>
                              <span style={{ fontSize: '10px', fontWeight: '800', color: isItemActive ? '#4CAF50' : '#999', background: isItemActive ? '#e8f5e9' : '#f5f5f5', padding: '1px 7px', borderRadius: '8px' }}>{isItemActive ? 'ACTIVE' : 'OFF'}</span>
                            </div>
                            <div style={{ fontSize: '11px', color: '#555', fontWeight: '600', marginTop: '3px' }}>
                              ₹{item.discountPrice}{item.originalPrice ? ` (was ₹${item.originalPrice})` : ''} · {item.category || '—'} · M:{item.marginScore || item.margin || 0} P:{item.popularityScore || 0} Pri:{item.priority || 5}
                            </div>
                            {item.tags && <div style={{ fontSize: '10px', color: '#888', marginTop: '2px' }}>🏷 {item.tags}</div>}
                          </div>
                          <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                            <button onClick={async () => {
                              const updated = upsellItems.map(u => u.id === item.id ? { ...u, isActive: !isItemActive } : u);
                              setUpsellItems(updated); await saveUpsellItemsToCloud(updated);
                            }} style={{ padding: '5px 10px', background: isItemActive ? '#fff3e0' : '#e8f5e9', color: isItemActive ? '#E64A19' : '#2E7D32', border: `1px solid ${isItemActive ? '#E64A19' : '#4CAF50'}`, borderRadius: '6px', fontWeight: '700', fontSize: '10px', cursor: 'pointer' }}>{isItemActive ? 'Pause' : 'Activate'}</button>
                            <button onClick={async () => {
                              const updated = upsellItems.filter(u => u.id !== item.id);
                              setUpsellItems(updated); await saveUpsellItemsToCloud(updated);
                            }} style={{ padding: '5px 10px', background: '#fff', color: '#E64A19', border: '1px solid #E64A19', borderRadius: '6px', fontWeight: '700', fontSize: '10px', cursor: 'pointer' }}>Delete</button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* PUBLIC MENU TAB - Customer View */}
        {/* PUBLIC MENU TAB - Customer View */}
        {activeTab === 'publicmenu' && (
          <div style={{ margin: '0', background: '#0F2347', minHeight: '100vh' }}>
            <style>{`
              @import url('https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800;900;1000&display=swap');
              .pm, .pm * { font-family: 'Nunito', system-ui, sans-serif !important; color: #fff; }
              .pm input { color: #fff !important; }
              .pm input::placeholder { color: rgba(255,255,255,0.5) !important; }
              .pm-scroll::-webkit-scrollbar { display: none; }
              .pm-scroll { -ms-overflow-style: none; scrollbar-width: none; }
              @keyframes pmUp { from { opacity:0; transform:translateY(14px); } to { opacity:1; transform:translateY(0); } }
              .pm-card { animation: pmUp 0.2s ease; }
              @keyframes marqueeScroll { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }
              .marquee-track { display: flex; width: max-content; animation: marqueeScroll 22s linear infinite; }
              @keyframes slideUpSheet { from { transform:translateY(100%); opacity:0; } to { transform:translateY(0); opacity:1; } }
              @keyframes cdPulse { 0%,100% { opacity:1; } 50% { opacity:0.6; } }
            `}</style>

            <div className="pm">

            {/* ── STICKY TOP HEADER ── */}
            <div style={{ background: '#163D7A', padding: '14px 16px 0', position: 'sticky', top: 0, zIndex: 200, borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <div>
                  <div style={{ fontSize: '20px', fontWeight: '900', color: '#fff', lineHeight: 1 }}>{settings.cafeName}</div>
                  <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.55)', fontWeight: '600', marginTop: '2px' }}>📍 {settings.address}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ background: 'rgba(255,255,255,0.1)', border: '1.5px solid rgba(255,255,255,0.25)', borderRadius: '20px', padding: '6px 14px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontSize: '16px' }}>🛒</span>
                    <span style={{ fontSize: '13px', fontWeight: '900', color: '#fff' }}>{customerMenuOrder.reduce((s,i)=>s+i.quantity,0)}</span>
                  </div>
                  <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '18px' }}>👤</div>
                </div>
              </div>
              {/* Table tabs — locked if came from QR (Feature 15) */}
              {lockedTable ? (
                <div style={{ padding: '10px 16px 12px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ background: '#3A6CC5', borderRadius: '10px', padding: '8px 18px', display: 'inline-flex', alignItems: 'center', gap: '8px', border: '2px solid rgba(255,255,255,0.2)' }}>
                    <span style={{ fontSize: '18px' }}>🪑</span>
                    <span style={{ fontSize: '15px', fontWeight: '900', color: '#fff' }}>{lockedTable === 'T/A' ? 'Takeaway' : `Table ${lockedTable}`}</span>
                    <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.65)', fontWeight: '700', background: 'rgba(0,0,0,0.2)', padding: '2px 7px', borderRadius: '6px' }}>🔒 QR Locked</span>
                  </div>
                  {activeTableSession && (
                    <span style={{ fontSize: '11px', fontWeight: '700', color: '#FFD54F' }}>Active session • Add more items below</span>
                  )}
                </div>
              ) : (
                <div className="pm-scroll" style={{ display: 'flex', overflowX: 'auto', marginLeft: '-16px', marginRight: '-16px', paddingLeft: '16px' }}>
                  {[1, 2, 3, 4, 'T/A'].map(t => {
                    const isOccupied = t !== 'T/A' && tableStatus[t] === 'occupied';
                    const isSelected = selectedTable === t;
                    return (
                      <button key={t} onClick={() => setSelectedTable(isSelected ? null : t)} style={{ flexShrink: 0, padding: '10px 22px', background: isOccupied ? 'rgba(255,100,0,0.1)' : 'transparent', border: 'none', borderBottom: isSelected ? '3px solid #3A6CC5' : isOccupied ? '3px solid #ff6b6b' : '3px solid transparent', cursor: 'pointer', whiteSpace: 'nowrap', borderRadius: '4px 4px 0 0' }}>
                        <div style={{ fontSize: '14px', fontWeight: '900', color: isSelected ? '#3A6CC5' : isOccupied ? '#ffaa66' : 'rgba(255,255,255,0.75)' }}>{t === 'T/A' ? 'Takeaway' : `Table ${t}`}</div>
                        <div style={{ fontSize: '11px', fontWeight: '700', color: isOccupied ? '#ff6b6b' : isSelected ? '#3A6CC5' : 'rgba(255,255,255,0.4)', marginTop: '1px' }}>{isOccupied ? '🔴 Occupied' : isSelected ? '✓ Selected' : 'Tap to select'}</div>
                        {isOccupied && <div style={{ fontSize: '10px', fontWeight: '700', color: '#ffaa66', marginTop: '1px' }}>+ Add more</div>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* ── MARQUEE TICKER STRIP ── */}
            <div style={{ background: '#1E4FA1', padding: '7px 0', overflow: 'hidden', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
              <div className="marquee-track">
                {[...Array(2)].map((_, rep) => (
                  <span key={rep} style={{ whiteSpace: 'nowrap', fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.9)', letterSpacing: '1.5px', textTransform: 'uppercase' }}>
                    &nbsp;&nbsp;&nbsp;☕ {settings.cafeName}&nbsp;&nbsp;•&nbsp;&nbsp;Filter Coffee&nbsp;&nbsp;•&nbsp;&nbsp;Cold Brew&nbsp;&nbsp;•&nbsp;&nbsp;Iced Filter&nbsp;&nbsp;•&nbsp;&nbsp;South Indian Breakfast&nbsp;&nbsp;•&nbsp;&nbsp;🔥 Today's Special&nbsp;&nbsp;•&nbsp;&nbsp;Fresh Daily&nbsp;&nbsp;•&nbsp;&nbsp;Order & Pay at Counter&nbsp;&nbsp;•&nbsp;&nbsp;
                  </span>
                ))}
              </div>
            </div>

            {/* ── CUSTOMER DETAILS GATE (Feature 17) — Mandatory name + phone ── */}
            {(!customerMenuPhone || customerMenuPhone.length < 10 || !customerMenuName.trim()) ? (
              <div style={{ background: '#163D7A', borderBottom: '2px solid rgba(58,108,197,0.6)', padding: '18px 16px' }}>
                <div style={{ fontSize: '16px', fontWeight: '900', color: '#fff', marginBottom: '4px' }}>👋 Welcome to {settings.cafeName}!</div>
                <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)', marginBottom: '14px', fontWeight: '600' }}>Enter your details to browse the menu and order</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '800', color: '#FFD54F', display: 'block', marginBottom: '5px' }}>👤 Your Name *</label>
                    <input type="text" placeholder="Enter your full name" value={customerMenuName} onChange={(e) => setCustomerMenuName(e.target.value)} style={{ width: '100%', padding: '12px 14px', border: '2px solid rgba(255,255,255,0.3)', borderRadius: '10px', fontSize: '15px', fontWeight: '700', background: 'rgba(255,255,255,0.1)', color: '#fff', boxSizing: 'border-box' }} />
                  </div>
                  <div>
                    <label style={{ fontSize: '12px', fontWeight: '800', color: '#FFD54F', display: 'block', marginBottom: '5px' }}>📞 Mobile Number * (10 digits)</label>
                    <input type="tel" placeholder="Enter 10-digit mobile number" value={customerMenuPhone} onChange={(e) => setCustomerMenuPhone(e.target.value)} style={{ width: '100%', padding: '12px 14px', border: '2px solid rgba(255,255,255,0.3)', borderRadius: '10px', fontSize: '15px', fontWeight: '700', background: 'rgba(255,255,255,0.1)', color: '#fff', boxSizing: 'border-box' }} />
                  </div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', fontWeight: '600' }}>* Required to place order · your details help us serve you better</div>
                </div>
              </div>
            ) : (
              <div style={{ background: 'rgba(58,108,197,0.2)', borderBottom: '1px solid rgba(58,108,197,0.3)', padding: '8px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>👋 {customerMenuName} · {customerMenuPhone}</span>
                <button onClick={() => { setCustomerMenuPhone(''); setCustomerMenuName(''); }} style={{ fontSize: '11px', background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.25)', borderRadius: '6px', color: '#fff', cursor: 'pointer', fontWeight: '700', padding: '3px 10px' }}>Change</button>
              </div>
            )}

            <div style={{ maxWidth: '640px', margin: '0 auto', padding: '0 14px' }}>

              {/* ── VERTICAL PROMOTIONAL BANNER ── */}
              <div style={{ margin: '18px 0 16px', display: 'flex', gap: '12px' }}>
                <div style={{ flex: '0 0 58%', borderRadius: '18px', overflow: 'hidden', position: 'relative', minHeight: '320px', background: heroBanner ? `url(${heroBanner}) center/cover` : 'linear-gradient(170deg, #1E4FA1 0%, #163D7A 40%, #1E4FA1 70%, #002171 100%)' }}>
                  <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, rgba(10,22,40,0.15) 0%, rgba(10,22,40,0.75) 100%)' }} />
                  <div style={{ position: 'absolute', inset: 0, padding: '20px 16px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontSize: '10px', fontWeight: '900', color: '#3A6CC5', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: '8px' }}>☕ SPECIALTY CAFE</div>
                      <div style={{ fontSize: '28px', fontWeight: '1000', color: '#fff', lineHeight: 1.05, textShadow: '0 2px 12px rgba(0,0,0,0.4)' }}>{settings.cafeName}</div>
                      <div style={{ fontSize: '13px', fontWeight: '700', color: 'rgba(255,255,255,0.8)', marginTop: '6px', lineHeight: 1.4 }}>{settings.tagline}</div>
                    </div>
                    <div style={{ background: '#3A6CC5', borderRadius: '8px', padding: '8px 12px', display: 'inline-block' }}>
                      <div style={{ fontSize: '11px', fontWeight: '900', color: '#0F2347', textTransform: 'uppercase', letterSpacing: '1px' }}>🍽️ Order Now</div>
                    </div>
                  </div>
                </div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div style={{ borderRadius: '16px', overflow: 'hidden', position: 'relative', flex: 1, minHeight: '150px', background: dailyOfferImage ? `url(${dailyOfferImage}) center/cover` : 'linear-gradient(145deg, #1E4FA1 0%, #163D7A 100%)' }}>
                    <div style={{ position: 'absolute', inset: 0, background: 'rgba(10,22,40,0.55)' }} />
                    <div style={{ position: 'absolute', inset: 0, padding: '14px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                      <div style={{ fontSize: '9px', fontWeight: '900', color: '#FFD54F', letterSpacing: '1.5px', textTransform: 'uppercase' }}>🔥 TODAY'S SPECIAL</div>
                      <div>
                        <div style={{ fontSize: '14px', fontWeight: '900', color: '#fff', lineHeight: 1.2 }}>{dailyOffer || 'Ask at Counter!'}</div>
                        <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.65)', fontWeight: '600', marginTop: '4px' }}>Limited time offer</div>
                      </div>
                    </div>
                  </div>
                  <div style={{ borderRadius: '16px', background: 'linear-gradient(145deg, #1E4FA1, #163D7A)', flex: 1, minHeight: '150px', padding: '14px 12px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', position: 'relative', overflow: 'hidden' }}>
                    <div style={{ position: 'absolute', top: '-20px', right: '-20px', width: '80px', height: '80px', borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
                    <div style={{ fontSize: '9px', fontWeight: '900', color: '#3A6CC5', letterSpacing: '1.5px', textTransform: 'uppercase' }}>✓ LIVE MENU</div>
                    <div>
                      <div style={{ fontSize: '22px', fontWeight: '900', color: '#fff', lineHeight: 1 }}>₹{Math.min(...menuItems.map(i=>i.price))}</div>
                      <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.65)', fontWeight: '700', marginTop: '3px' }}>Starting from</div>
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ padding: '4px 0 6px' }}>
                <div style={{ fontSize: '22px', fontWeight: '900', color: '#fff', letterSpacing: '-0.5px' }}>{settings.publicMenuHeadline || "What are you craving for?"}</div>
              </div>

              {/* ── FEATURE 13: ACTIVE SESSION SUMMARY ── */}
              {activeTableSession && activeTableSession.length > 0 && (
                <div style={{ background: 'rgba(58,108,197,0.15)', border: '1.5px solid rgba(58,108,197,0.45)', borderRadius: '14px', padding: '14px', marginBottom: '16px' }}>
                  <div style={{ fontSize: '14px', fontWeight: '900', color: '#fff', marginBottom: '8px' }}>
                    🍽️ Your Active Order — {lockedTable === 'T/A' ? 'Takeaway' : `Table ${lockedTable}`}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }}>
                    {activeTableSession.flatMap(o => o.items || []).reduce((acc, item) => {
                      const ex = acc.find(a => a.name === item.name); if (ex) ex.quantity += item.quantity; else acc.push({...item}); return acc;
                    }, []).map((item, i) => (
                      <span key={i} style={{ background: 'rgba(255,255,255,0.12)', borderRadius: '8px', padding: '4px 10px', fontSize: '12px', fontWeight: '700', color: '#fff' }}>{item.name} ×{item.quantity}</span>
                    ))}
                  </div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)', fontWeight: '600' }}>👇 Scroll down to add more items — they'll be sent to the kitchen separately</div>
                </div>
              )}

              {/* ── VIDEO REELS STRIP ── */}
              {reelItems.filter(r => r && r.itemId && r.videoUrl).length > 0 && (
                <div style={{ marginBottom: '18px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '15px', fontWeight: '900', color: '#E91E63' }}>🎬 Watch & Order</span>
                    <div style={{ flex: 1, height: '1px', background: 'rgba(233,30,99,0.3)' }} />
                  </div>
                  <div className="pm-scroll" style={{ display: 'flex', gap: '12px', overflowX: 'auto', paddingBottom: '8px' }}>
                    {reelItems.filter(r => r && r.itemId && r.videoUrl).slice(0, 3).map((reel, idx) => {
                      const item = menuItems.find(i => i.id === reel.itemId);
                      if (!item) return null;
                      const inCart = customerMenuOrder.find(ci => ci.id === item.id);
                      // Detect YouTube and build embed/thumbnail
                      const ytMatch = reel.videoUrl.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/);
                      const ytId = ytMatch ? ytMatch[1] : null;
                      return (
                        <div key={idx} style={{ flexShrink: 0, width: '160px', background: '#163D7A', borderRadius: '14px', border: '2px solid #E91E63', overflow: 'hidden' }}>
                          {/* Video / Thumbnail */}
                          <div style={{ position: 'relative', height: '120px', background: '#0a1628', overflow: 'hidden' }}>
                            {ytId ? (
                              <iframe
                                src={`https://www.youtube.com/embed/${ytId}?autoplay=0&mute=1&controls=1&rel=0`}
                                style={{ width: '100%', height: '100%', border: 'none' }}
                                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                                allowFullScreen
                                title={item.name}
                              />
                            ) : (
                              <video src={reel.videoUrl} controls muted playsInline style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            )}
                            <div style={{ position: 'absolute', top: '6px', left: '6px', background: '#E91E63', color: '#fff', fontSize: '9px', fontWeight: '900', padding: '2px 7px', borderRadius: '8px', letterSpacing: '0.5px' }}>🎬 REEL</div>
                          </div>
                          <div style={{ padding: '10px' }}>
                            <div style={{ fontSize: '12px', fontWeight: '800', color: '#fff', marginBottom: '2px', lineHeight: 1.2 }}>{item.name}</div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: '#FFD54F', marginBottom: '8px' }}>₹{item.price}</div>
                            {!inCart ? (
                              <button onClick={() => handlePublicAddToCart(item)} style={{ width: '100%', padding: '6px 0', background: '#E91E63', color: '#fff', border: 'none', borderRadius: '7px', fontWeight: '900', fontSize: '13px', cursor: 'pointer', fontFamily: 'Nunito, sans-serif' }}>Add +</button>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(233,30,99,0.2)', borderRadius: '7px', padding: '3px 6px' }}>
                                <button onClick={() => setCustomerMenuOrder(customerMenuOrder.map(i=>i.id===item.id?{...i,quantity:i.quantity-1}:i).filter(i=>i.quantity>0))} style={{ background: 'none', color: '#E91E63', border: 'none', width: '24px', height: '24px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                                <span style={{ fontSize: '14px', fontWeight: '900', color: '#fff' }}>{inCart.quantity}</span>
                                <button onClick={() => handlePublicAddToCart(item)} style={{ background: '#E91E63', color: '#fff', border: 'none', borderRadius: '5px', width: '24px', height: '24px', fontWeight: '900', fontSize: '16px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ── TODAY'S SPECIALS (FEATURED ITEMS) ── */}
              {featuredItems.length > 0 && menuItems.filter(i => featuredItems.includes(i.id)).length > 0 && (
                <div style={{ marginBottom: '18px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '15px', fontWeight: '900', color: '#FFD54F' }}>⭐ Today's Specials</span>
                    <div style={{ flex: 1, height: '1px', background: 'rgba(255,213,79,0.3)' }} />
                  </div>
                  <div className="pm-scroll" style={{ display: 'flex', gap: '10px', overflowX: 'auto', paddingBottom: '6px' }}>
                    {menuItems.filter(i => featuredItems.includes(i.id)).map(item => {
                      const inCart = customerMenuOrder.find(ci => ci.id === item.id);
                      const imgSrc = menuItemImages[item.id];
                      return (
                        <div key={item.id} style={{ flexShrink: 0, width: '140px', background: 'linear-gradient(135deg, #1E4FA1, #163D7A)', borderRadius: '14px', border: '2px solid #FFD54F', overflow: 'hidden' }}>
                          <div style={{ height: '90px', background: imgSrc ? `url(${imgSrc}) center/cover` : 'linear-gradient(135deg,#1E4FA1,#0F2347)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '40px' }}>
                            {!imgSrc && item.emoji}
                          </div>
                          <div style={{ padding: '8px 10px 10px' }}>
                            <div style={{ fontSize: '12px', fontWeight: '800', color: '#fff', marginBottom: '2px', lineHeight: 1.2 }}>{item.name}</div>
                            <div style={{ fontSize: '15px', fontWeight: '900', color: '#FFD54F', marginBottom: '8px' }}>₹{item.price}</div>
                            {!inCart ? (
                              <button onClick={() => handlePublicAddToCart(item)} style={{ width: '100%', padding: '6px 0', background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '7px', fontWeight: '900', fontSize: '14px', cursor: 'pointer', fontFamily: 'Nunito, sans-serif' }}>Add +</button>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'rgba(58,108,197,0.25)', borderRadius: '7px', padding: '3px 6px' }}>
                                <button onClick={() => setCustomerMenuOrder(customerMenuOrder.map(i=>i.id===item.id?{...i,quantity:i.quantity-1}:i).filter(i=>i.quantity>0))} style={{ background: 'none', color: '#3A6CC5', border: 'none', width: '24px', height: '24px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                                <span style={{ fontSize: '14px', fontWeight: '900', color: '#fff' }}>{inCart.quantity}</span>
                                <button onClick={() => handlePublicAddToCart(item)} style={{ background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '5px', width: '24px', height: '24px', fontWeight: '900', fontSize: '16px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* ── CATEGORY CIRCLES ── */}
              <div className="pm-scroll" style={{ display: 'flex', gap: '14px', overflowX: 'auto', padding: '10px 0 16px' }}>
                {['All', ...menuItems.reduce((acc, i) => { const c = (i.category || '').trim(); if (c && !acc.some(x => x.toLowerCase() === c.toLowerCase())) acc.push(c); return acc; }, [])].map(cat => {
                  const catEmoji = cat==='All'?'🔥':cat==='Kaapfi Hot'?'☕':cat==='Cold Brew'?'❄️':cat==='Iced Filter'?'🧊':cat==='Idli'?'🍚':cat==='Malabar Paratha'?'🫓':'🍽️';
                  const isActive = selectedCategory === cat;
                  return (
                    <div key={cat} onClick={() => setSelectedCategory(cat)} style={{ flexShrink: 0, textAlign: 'center', cursor: 'pointer', width: '76px' }}>
                      <div style={{ width: '76px', height: '76px', borderRadius: '50%', background: 'linear-gradient(135deg,#1E4FA1,#163D7A)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '30px', marginBottom: '6px', border: isActive ? '3px solid #3A6CC5' : '3px solid rgba(255,255,255,0.12)', boxShadow: isActive ? '0 4px 20px rgba(58,108,197,0.5)' : '0 2px 10px rgba(0,0,0,0.3)', transition: 'all 0.15s' }}>
                        {catEmoji}
                      </div>
                      <div style={{ fontSize: '11px', fontWeight: '800', color: isActive ? '#3A6CC5' : 'rgba(255,255,255,0.8)', lineHeight: 1.2 }}>{cat==='All'?'View All':cat}</div>
                    </div>
                  );
                })}
              </div>

              {/* ── MENU ITEM CARDS ── */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px', paddingBottom: '160px' }}>
                {(selectedCategory==='All' ? menuItems : menuItems.filter(i=>i.category===selectedCategory)).map(item => {
                  const inCart = customerMenuOrder.find(i=>i.id===item.id);
                  const imgSrc = menuItemImages[item.id];
                  const isOOS = !!item.outOfStock;
                  return (
                    <div key={item.id} className="pm-card" style={{ background: '#163D7A', borderRadius: '14px', overflow: 'hidden', border: '1px solid rgba(255,255,255,0.08)', boxShadow: '0 4px 16px rgba(0,0,0,0.3)', display: 'flex', flexDirection: 'column', opacity: isOOS ? 0.6 : 1 }}>
                      <div style={{ height: '120px', background: imgSrc ? `url(${imgSrc}) center/cover` : 'linear-gradient(135deg,#1E4FA1,#163D7A)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '44px', position: 'relative' }}>
                        {!imgSrc && item.emoji}
                        {inCart && !isOOS && <div style={{ position: 'absolute', top: '6px', right: '6px', background: '#3A6CC5', color: '#0F2347', width: '22px', height: '22px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', fontWeight: '900' }}>{inCart.quantity}</div>}
                        {isOOS && <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><div style={{ background: '#c62828', color: '#fff', fontSize: '11px', fontWeight: '900', padding: '4px 10px', borderRadius: '6px', letterSpacing: '0.5px' }}>OUT OF STOCK</div></div>}
                      </div>
                      <div style={{ padding: '10px', flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                        <div>
                          <div style={{ fontSize: '13px', fontWeight: '800', color: isOOS ? 'rgba(255,255,255,0.45)' : '#fff', lineHeight: 1.25, marginBottom: '2px' }}>{item.name}</div>
                          <div style={{ fontSize: '10px', fontWeight: '700', color: 'rgba(255,255,255,0.4)', marginBottom: '6px' }}>{item.category}</div>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '17px', fontWeight: '900', color: isOOS ? 'rgba(58,108,197,0.5)' : '#3A6CC5' }}>₹{item.price}</span>
                          {isOOS ? (
                            <span style={{ fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.35)', background: 'rgba(255,255,255,0.07)', padding: '6px 10px', borderRadius: '6px' }}>Unavailable</span>
                          ) : !inCart ? (
                            <button onClick={() => handlePublicAddToCart(item)} style={{ background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '6px', padding: '7px 14px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', lineHeight: 1 }}>+</button>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <button onClick={() => setCustomerMenuOrder(customerMenuOrder.map(i=>i.id===item.id?{...i,quantity:i.quantity-1}:i).filter(i=>i.quantity>0))} style={{ background: 'rgba(255,255,255,0.08)', color: '#3A6CC5', border: '1.5px solid #3A6CC5', borderRadius: '6px', width: '28px', height: '28px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                              <span style={{ fontSize: '15px', fontWeight: '900', color: '#fff', minWidth: '16px', textAlign: 'center' }}>{inCart.quantity}</span>
                              <button onClick={() => handlePublicAddToCart(item)} style={{ background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '6px', width: '28px', height: '28px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* ── PUBLIC MENU FOOTER ── */}
              <div style={{ textAlign: 'center', padding: '20px 0 28px', color: 'rgba(255,255,255,0.3)', fontSize: '11px', fontWeight: '700', letterSpacing: '0.5px' }}>
                Developed by Telzon Marketing
              </div>
            </div>

            {/* ── BOTTOM CART BAR + PROGRESS ── */}
            {(() => {
              const cartTotal  = customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0);
              const threshold  = upsellSettings.cartThreshold || 200;
              const remaining  = threshold - cartTotal;
              const pct        = Math.min((cartTotal / threshold) * 100, 100);
              return (
                <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 300, background: '#163D7A', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                  {customerMenuOrder.length > 0 && remaining > 0 && (
                    <div style={{ padding: '8px 16px 4px', background: '#1E4FA1' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '5px' }}>
                        <span style={{ fontSize: '11px', fontWeight: '800', color: 'rgba(255,255,255,0.8)' }}>🎁 Add ₹{remaining} more to unlock special price</span>
                        <span style={{ fontSize: '11px', fontWeight: '800', color: '#3A6CC5' }}>{Math.round(pct)}%</span>
                      </div>
                      <div style={{ background: 'rgba(255,255,255,0.15)', borderRadius: '4px', height: '4px' }}>
                        <div style={{ background: 'linear-gradient(to right, #3A6CC5, #5C8DD6)', borderRadius: '4px', height: '4px', width: `${pct}%`, transition: 'width 0.4s ease' }} />
                      </div>
                    </div>
                  )}
                  {customerMenuOrder.length > 0 ? (
                    <button onClick={() => setShowCartView(true)} style={{ width: '100%', padding: '15px 20px', background: '#1E4FA1', color: '#fff', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ background: 'rgba(0,0,0,0.2)', borderRadius: '8px', padding: '4px 10px', fontSize: '14px', fontWeight: '900', color: '#fff' }}>{customerMenuOrder.reduce((s,i)=>s+i.quantity,0)} item{customerMenuOrder.reduce((s,i)=>s+i.quantity,0)>1?'s':''}</div>
                      <div style={{ fontSize: '16px', fontWeight: '900', color: '#fff' }}>View Cart →</div>
                      <div style={{ fontSize: '16px', fontWeight: '900', color: '#3A6CC5' }}>₹{customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0)}</div>
                    </button>
                  ) : (
                    <div style={{ padding: '14px 20px', textAlign: 'center', fontSize: '13px', fontWeight: '700', color: 'rgba(255,255,255,0.4)' }}>☕ Select a table and add items to order</div>
                  )}
                </div>
              );
            })()}

            {/* ── CART VIEW BOTTOM SHEET ── */}
            {showCartView && (
              <div style={{ position: 'fixed', inset: 0, zIndex: 600, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                <div onClick={() => setShowCartView(false)} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.6)' }} />
                <div style={{ position: 'relative', background: '#163D7A', borderRadius: '24px 24px 0 0', padding: '20px 16px 36px', animation: 'slideUpSheet 0.3s ease', border: '1px solid rgba(255,255,255,0.12)', borderBottom: 'none', maxHeight: '82vh', overflowY: 'auto' }}>
                  <div style={{ width: '40px', height: '4px', background: 'rgba(255,255,255,0.25)', borderRadius: '2px', margin: '0 auto 16px' }} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                    <div style={{ fontSize: '19px', fontWeight: '900', color: '#fff' }}>🛒 Your Cart</div>
                    <button onClick={() => setShowCartView(false)} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: 'rgba(255,255,255,0.7)', borderRadius: '50%', width: '30px', height: '30px', cursor: 'pointer', fontSize: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
                  </div>

                  {/* Cart Items */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                    {customerMenuOrder.map(item => (
                      <div key={item.id} style={{ background: '#1E4FA1', borderRadius: '12px', padding: '12px 14px', display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <div style={{ fontSize: '24px' }}>{item.emoji || '🍽️'}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '14px', fontWeight: '800', color: '#fff', lineHeight: 1.2 }}>{item.name}</div>
                          <div style={{ fontSize: '12px', color: '#fff', fontWeight: '600', marginTop: '2px' }}>₹{item.price} each</div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button onClick={() => setCustomerMenuOrder(customerMenuOrder.map(i => i.id === item.id ? {...i, quantity: i.quantity - 1} : i).filter(i => i.quantity > 0))} style={{ background: 'rgba(255,255,255,0.1)', color: '#3A6CC5', border: '1.5px solid #3A6CC5', borderRadius: '6px', width: '28px', height: '28px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
                          <span style={{ fontSize: '15px', fontWeight: '900', color: '#fff', minWidth: '20px', textAlign: 'center' }}>{item.quantity}</span>
                          <button onClick={() => handlePublicAddToCart(item)} style={{ background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '6px', width: '28px', height: '28px', fontWeight: '900', fontSize: '18px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
                        </div>
                        <div style={{ fontSize: '15px', fontWeight: '900', color: '#fff', minWidth: '48px', textAlign: 'right' }}>₹{item.price * item.quantity}</div>
                      </div>
                    ))}
                  </div>

                  {/* Subtotal */}
                  <div style={{ background: 'rgba(255,255,255,0.06)', borderRadius: '10px', padding: '12px 14px', marginBottom: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '13px', fontWeight: '700', color: 'rgba(255,255,255,0.65)' }}>Subtotal ({customerMenuOrder.reduce((s,i)=>s+i.quantity,0)} items)</span>
                      <span style={{ fontSize: '20px', fontWeight: '900', color: '#FFD54F' }}>₹{customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0)}</span>
                    </div>
                    <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)', fontWeight: '600', marginTop: '4px' }}>Pay at counter · No online payment needed</div>
                  </div>

                  {/* Place Order Button */}
                  <button onClick={() => {
                    if (!customerMenuPhone || customerMenuPhone.length < 10) { alert('⚠️ Enter your mobile number (10 digits)'); return; }
                    if (!customerMenuName.trim()) { alert('⚠️ Enter your name'); return; }
                    // Feature 15+20: Always use lockedTable if set (security — cannot be manipulated)
                    const tableToUse = lockedTable || selectedTable;
                    if (!tableToUse) { alert('⚠️ Select your table or Takeaway above'); return; }
                    const total = customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0);
                    const now = new Date();
                    const newOrder = { id: Date.now(), items: customerMenuOrder, subtotal: total, total, tax: 0, paymentMethod: 'cash', tableNumber: tableToUse, customerName: customerMenuName, customerPhone: customerMenuPhone, timestamp: now.toISOString(), date: now.toISOString().split('T')[0], time: now.toLocaleTimeString(), status: 'pending_acceptance', source: 'public_menu', paymentStatus: 'pending' };
                    addDoc(collection(db, "orders"), newOrder);
                    if (tableToUse && tableToUse !== 'T/A') { const u={...tableStatus,[tableToUse]:'occupied'}; setTableStatus(u); saveTableStatusToCloud(u); }
                    setShowCartView(false);
                    alert(`✅ Order #${String(newOrder.id).slice(-5)} placed!\n${tableToUse==='T/A'?'📦 Takeaway':`🪑 Table ${tableToUse}`}\nThank you! ☕`);
                    setCustomerMenuOrder([]);
                    // Feature 13: Keep name/phone for continued ordering in same session
                    if (!lockedTable) { setCustomerMenuPhone(''); setCustomerMenuName(''); }
                    upsellShownRef.current = false; upsellDismissCount.current = 0; setUpsellCountdown(null);
                  }} style={{ width: '100%', padding: '16px', background: 'linear-gradient(135deg, #3A6CC5, #1E4FA1)', color: '#fff', border: 'none', borderRadius: '14px', fontWeight: '900', fontSize: '16px', cursor: 'pointer', fontFamily: 'Nunito, sans-serif' }}>
                    Place Order · ₹{customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0)}
                  </button>
                  <button onClick={() => setShowCartView(false)} style={{ width: '100%', padding: '12px', background: 'transparent', color: 'rgba(255,255,255,0.5)', border: 'none', borderRadius: '12px', fontWeight: '700', fontSize: '13px', cursor: 'pointer', marginTop: '8px', fontFamily: 'Nunito, sans-serif' }}>← Keep Shopping</button>
                </div>
              </div>
            )}

            {/* ── UPSELL BOTTOM SHEET ── */}
            {showUpsellPopup && upsellOffers.length > 0 && (
              <div style={{ position: 'fixed', inset: 0, zIndex: 500, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                <div onClick={() => { setShowUpsellPopup(false); setUpsellCountdown(null); upsellDismissCount.current += 1; trackUpsellEvent(upsellSessionId.current, 'upsell_skipped', null, customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0)); }} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.55)' }} />
                <div style={{ position: 'relative', background: '#163D7A', borderRadius: '24px 24px 0 0', padding: '20px 16px 36px', animation: 'slideUpSheet 0.3s ease', border: '1px solid rgba(255,255,255,0.12)', borderBottom: 'none', fontFamily: 'Nunito, sans-serif' }}>
                  <div style={{ width: '40px', height: '4px', background: 'rgba(255,255,255,0.25)', borderRadius: '2px', margin: '0 auto 16px' }} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '4px' }}>
                    <div>
                      <div style={{ fontSize: '19px', fontWeight: '900', color: '#fff' }}>🎁 Special for you</div>
                      <div style={{ fontSize: '13px', color: 'rgba(255,255,255,0.55)', fontWeight: '600', marginTop: '3px' }}>Flat discount — limited time</div>
                    </div>
                    {upsellCountdown !== null && upsellCountdown > 0 && (
                      <div style={{ background: upsellCountdown <= 10 ? 'rgba(255,80,80,0.2)' : 'rgba(58,108,197,0.2)', border: `1.5px solid ${upsellCountdown <= 10 ? '#ff5050' : '#3A6CC5'}`, borderRadius: '20px', padding: '4px 12px', display: 'flex', alignItems: 'center', gap: '5px', animation: upsellCountdown <= 10 ? 'cdPulse 1s infinite' : 'none' }}>
                        <span style={{ fontSize: '14px' }}>⏱</span>
                        <span style={{ fontSize: '15px', fontWeight: '900', color: upsellCountdown <= 10 ? '#ff5050' : '#3A6CC5', minWidth: '24px', textAlign: 'center' }}>{upsellCountdown}s</span>
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', margin: '16px 0' }}>
                    {upsellOffers.map(offer => {
                      const savePct = offer.originalPrice > 0 ? Math.round((1 - offer.discountPrice / offer.originalPrice) * 100) : null;
                      return (
                        <div key={offer.id} style={{ background: '#1E4FA1', borderRadius: '14px', padding: '14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', border: '1px solid rgba(255,255,255,0.1)' }}>
                          <div style={{ flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ fontSize: '15px', fontWeight: '800', color: '#fff' }}>{offer.name}</span>
                              {savePct && <span style={{ fontSize: '10px', fontWeight: '900', color: '#0F2347', background: '#FFD54F', padding: '2px 7px', borderRadius: '8px' }}>-{savePct}%</span>}
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '5px' }}>
                              <span style={{ fontSize: '18px', fontWeight: '900', color: '#FFD54F' }}>₹{offer.discountPrice}</span>
                              {offer.originalPrice > 0 && <span style={{ fontSize: '12px', fontWeight: '700', color: 'rgba(255,255,255,0.4)', textDecoration: 'line-through' }}>₹{offer.originalPrice}</span>}
                              {offer.originalPrice > 0 && <span style={{ fontSize: '10px', fontWeight: '900', color: '#4CAF50' }}>Save ₹{offer.originalPrice - offer.discountPrice}</span>}
                            </div>
                          </div>
                          <button onClick={() => {
                            handlePublicAddToCart({ ...offer, price: offer.discountPrice });
                            trackUpsellEvent(upsellSessionId.current, 'upsell_added', String(offer.id), customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0));
                            setShowUpsellPopup(false); setUpsellCountdown(null);
                          }} style={{ background: '#3A6CC5', color: '#fff', border: 'none', borderRadius: '10px', padding: '10px 18px', fontWeight: '900', fontSize: '14px', cursor: 'pointer', flexShrink: 0, marginLeft: '12px' }}>Add +</button>
                        </div>
                      );
                    })}
                  </div>
                  <button onClick={() => {
                    setShowUpsellPopup(false); setUpsellCountdown(null); upsellDismissCount.current += 1;
                    trackUpsellEvent(upsellSessionId.current, 'upsell_skipped', null, customerMenuOrder.reduce((s,i)=>s+(i.price*i.quantity),0));
                  }} style={{ width: '100%', padding: '14px', background: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.6)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '12px', fontWeight: '800', fontSize: '14px', cursor: 'pointer', fontFamily: 'Nunito, sans-serif' }}>Skip for now</button>
                </div>
              </div>
            )}

            </div>
          </div>
        )}



        {activeTab === 'monitor' && (() => {
          const today = new Date().toISOString().split('T')[0];
          const todayBills = orders.filter(o => (o.date || '').startsWith(today));
          const activeTables = Object.entries(tableStatus).filter(([,v]) => v === 'occupied').map(([k]) => k);
          const pendingKitchen = orders.filter(o => o.status === 'pending' || o.status === 'in_progress');
          const unpaidBills = orders.filter(o => o.paymentStatus !== 'paid' && (o.status || '') !== 'delivered');
          const todayRevenue = todayBills.filter(o => o.paymentStatus === 'paid').reduce((s, o) => s + (o.total || 0), 0);

          // Detect duplicate active orders for same table
          const tableOrderMap = {};
          orders.filter(o => o.tableNumber && o.tableNumber !== 'T/A' && (o.status || '') !== 'delivered').forEach(o => {
            const t = String(o.tableNumber);
            if (!tableOrderMap[t]) tableOrderMap[t] = [];
            tableOrderMap[t].push(o);
          });
          const duplicateTables = Object.entries(tableOrderMap).filter(([, arr]) => arr.length > 1);

          // Orders missing key fields
          const brokenOrders = orders.filter(o => !o.items || o.items.length === 0 || !o.total);

          const issues = [];
          if (syncStatus === 'offline') issues.push({ level: 'error', msg: '🔴 Firebase OFFLINE — orders may not be saving! Check internet connection.' });
          if (duplicateTables.length > 0) issues.push({ level: 'error', msg: `🔴 ${duplicateTables.map(([t]) => 'Table ' + t).join(', ')} have MULTIPLE active orders — possible duplicate billing risk.` });
          if (brokenOrders.length > 0) issues.push({ level: 'warn', msg: `🟡 ${brokenOrders.length} order(s) with missing items or ₹0 total — may be ghost orders. Check Bills tab.` });
          if (unpaidBills.length > 5) issues.push({ level: 'warn', msg: `🟡 ${unpaidBills.length} unpaid bills open — verify these are all genuine active tables.` });
          if (menuItems.length < 5) issues.push({ level: 'error', msg: '🔴 Fewer than 5 menu items loaded — menu data may have failed to load. Refresh the page.' });
          const oldOrders = orders.filter(o => (o.status||'new') !== 'delivered' && o.startTime && (Date.now() - o.startTime) > 30 * 60 * 1000);
          if (oldOrders.length > 0) issues.push({ level: 'warn', msg: `🟡 ${oldOrders.length} order(s) open for 30+ minutes — ${oldOrders.map(o => o.tableNumber ? 'Table ' + o.tableNumber : 'T/A').join(', ')}. Check if forgotten.` });
          const newUnactionedOrders = orders.filter(o => o.status === 'new' && o.startTime && (Date.now() - o.startTime) > 5 * 60 * 1000);
          if (newUnactionedOrders.length > 0) issues.push({ level: 'error', msg: `🔴 ${newUnactionedOrders.length} KOT(s) not picked up in 5+ minutes — kitchen may not have received them!` });

          const StatCard = ({ icon, label, value, color }) => (
            <div style={{ background: '#122B45', borderRadius: '12px', padding: '18px', flex: '1', minWidth: '140px', border: `1px solid ${color}33` }}>
              <div style={{ fontSize: '28px', marginBottom: '4px' }}>{icon}</div>
              <div style={{ fontSize: '26px', fontWeight: '900', color }}>{value}</div>
              <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.6)', fontWeight: '700', marginTop: '2px' }}>{label}</div>
            </div>
          );

          return (
            <div>
              <h2 style={{ fontSize: '22px', margin: '0 0 6px', color: '#fff', fontWeight: '800' }}>🔍 System Monitor</h2>
              <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.5)', marginBottom: '20px' }}>Live health check — auto-refreshes with real data</div>

              {/* Connection Status */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '20px', background: syncStatus === 'connected' ? 'rgba(76,175,80,0.1)' : 'rgba(230,74,25,0.15)', borderRadius: '10px', padding: '12px 18px', border: `1px solid ${syncStatus === 'connected' ? 'rgba(76,175,80,0.4)' : 'rgba(230,74,25,0.5)'}` }}>
                <div style={{ width: '12px', height: '12px', borderRadius: '50%', background: syncStatus === 'connected' ? '#69F0AE' : '#E64A19', boxShadow: syncStatus === 'connected' ? '0 0 8px #69F0AE' : '0 0 8px #E64A19', animation: 'pulse 2s infinite' }} />
                <span style={{ color: syncStatus === 'connected' ? '#69F0AE' : '#FC8019', fontWeight: '800', fontSize: '14px' }}>
                  {syncStatus === 'connected' ? '● Data is saved on this device — no internet needed for billing' : '⚠ Loading data…'}
                </span>
              </div>

              {/* Issue Alerts */}
              {issues.length > 0 ? (
                <div style={{ marginBottom: '20px' }}>
                  <div style={{ fontSize: '14px', fontWeight: '800', color: '#FC8019', marginBottom: '10px' }}>⚠ Issues Detected ({issues.length})</div>
                  {issues.map((issue, i) => (
                    <div key={i} style={{ background: issue.level === 'error' ? 'rgba(230,74,25,0.15)' : 'rgba(252,128,25,0.1)', borderLeft: `4px solid ${issue.level === 'error' ? '#E64A19' : '#FC8019'}`, padding: '10px 14px', borderRadius: '0 8px 8px 0', marginBottom: '8px', fontSize: '13px', color: '#fff', fontWeight: '600' }}>
                      {issue.level === 'error' ? '🔴' : '🟡'} {issue.msg}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ background: 'rgba(76,175,80,0.1)', border: '1px solid rgba(76,175,80,0.3)', borderRadius: '10px', padding: '12px 18px', marginBottom: '20px', fontSize: '14px', color: '#69F0AE', fontWeight: '700' }}>
                  ✅ All systems healthy — No issues detected
                </div>
              )}

              {/* Stats Grid */}
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginBottom: '24px' }}>
                <StatCard icon="🧾" label="Orders Today" value={todayBills.length} color="#FC8019" />
                <StatCard icon="💰" label="Revenue Today" value={`₹${todayRevenue.toLocaleString('en-IN')}`} color="#69F0AE" />
                <StatCard icon="🍽️" label="Active Tables" value={activeTables.length > 0 ? activeTables.map(t => 'T' + t).join(', ') : 'None'} color="#64B5F6" />
                <StatCard icon="👨‍🍳" label="Pending Kitchen" value={pendingKitchen.length} color={pendingKitchen.length > 3 ? '#FC8019' : '#fff'} />
                <StatCard icon="💳" label="Unpaid Bills" value={unpaidBills.length} color={unpaidBills.length > 3 ? '#E64A19' : '#fff'} />
                <StatCard icon="🍽️" label="Menu Items" value={menuItems.length} color="#CE93D8" />
                <StatCard icon="📂" label="Categories" value={customCategories.length} color="#80DEEA" />
              </div>

              {/* Duplicate Orders Panel */}
              {duplicateTables.length > 0 && (
                <div style={{ background: 'rgba(230,74,25,0.1)', border: '1px solid rgba(230,74,25,0.4)', borderRadius: '12px', padding: '16px', marginBottom: '20px' }}>
                  <div style={{ fontSize: '15px', fontWeight: '800', color: '#FC8019', marginBottom: '10px' }}>🔴 Duplicate Orders — Same Table, Multiple Cards</div>
                  {duplicateTables.map(([table, tableOrders]) => (
                    <div key={table} style={{ background: '#0A1929', borderRadius: '8px', padding: '12px', marginBottom: '8px' }}>
                      <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff', marginBottom: '6px' }}>Table {table} — {tableOrders.length} separate orders</div>
                      {tableOrders.map((o, i) => (
                        <div key={i} style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)', marginBottom: '4px' }}>
                          #{i + 1} — {(o.items || []).length} items — ₹{o.total || 0} — {o.status || 'pending'} — {o.firebaseDocId?.slice(0, 8)}…
                        </div>
                      ))}
                      <div style={{ fontSize: '11px', color: '#FC8019', marginTop: '6px' }}>⚠ Go to Kitchen tab → place all new orders from Order tab using the same table to auto-merge</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Active Orders Overview */}
              <div style={{ background: '#122B45', borderRadius: '12px', padding: '16px', marginBottom: '20px' }}>
                <div style={{ fontSize: '15px', fontWeight: '800', color: '#fff', marginBottom: '12px' }}>📋 All Active Orders ({orders.filter(o => (o.status||'') !== 'delivered').length})</div>
                {orders.filter(o => (o.status||'') !== 'delivered').length === 0 ? (
                  <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: '13px' }}>No active orders</div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr style={{ color: 'rgba(255,255,255,0.5)', textAlign: 'left' }}>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Table</th>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Items</th>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Total</th>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Status</th>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Payment</th>
                          <th style={{ padding: '6px 8px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>Doc ID</th>
                        </tr>
                      </thead>
                      <tbody>
                        {orders.filter(o => (o.status||'') !== 'delivered').map((o, i) => {
                          const isDupe = duplicateTables.some(([t]) => String(t) === String(o.tableNumber));
                          return (
                            <tr key={i} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)', background: isDupe ? 'rgba(230,74,25,0.08)' : 'transparent' }}>
                              <td style={{ padding: '7px 8px', color: '#fff', fontWeight: '700' }}>{o.tableNumber || 'T/A'}{isDupe ? ' 🔴' : ''}</td>
                              <td style={{ padding: '7px 8px', color: 'rgba(255,255,255,0.7)' }}>{(o.items||[]).length} items</td>
                              <td style={{ padding: '7px 8px', color: '#69F0AE', fontWeight: '700' }}>₹{o.total || 0}</td>
                              <td style={{ padding: '7px 8px' }}>
                                <span style={{ background: o.status === 'delivered' ? 'rgba(76,175,80,0.2)' : o.status === 'in_progress' ? 'rgba(252,128,25,0.2)' : 'rgba(100,181,246,0.2)', color: o.status === 'delivered' ? '#69F0AE' : o.status === 'in_progress' ? '#FC8019' : '#64B5F6', padding: '2px 8px', borderRadius: '20px', fontSize: '11px', fontWeight: '700' }}>
                                  {o.status || 'pending'}
                                </span>
                              </td>
                              <td style={{ padding: '7px 8px' }}>
                                <span style={{ color: o.paymentStatus === 'paid' ? '#69F0AE' : '#FC8019', fontWeight: '700', fontSize: '11px' }}>{o.paymentStatus === 'paid' ? '✅ Paid' : '⏳ Pending'}</span>
                              </td>
                              <td style={{ padding: '7px 8px', color: 'rgba(255,255,255,0.35)', fontFamily: 'monospace', fontSize: '11px' }}>{(o.firebaseDocId || '').slice(0, 10)}…</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Data Health */}
              <div style={{ background: '#122B45', borderRadius: '12px', padding: '16px', marginBottom: '20px' }}>
                <div style={{ fontSize: '15px', fontWeight: '800', color: '#fff', marginBottom: '12px' }}>🗄 Data Health</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '13px' }}>
                  {[
                    { label: 'Total orders in memory', value: orders.length, ok: orders.length >= 0 },
                    { label: 'Today\'s orders', value: todayBills.length, ok: true },
                    { label: 'Menu items loaded', value: menuItems.length, ok: menuItems.length > 10 },
                    { label: 'Custom categories', value: customCategories.join(', ') || 'None', ok: customCategories.length > 0 },
                    { label: 'Promo codes active', value: promoCodes.filter(p => p.active).length, ok: true },
                    { label: 'Cafe name', value: settings.cafeName || '—', ok: !!settings.cafeName },
                    { label: 'Tax rate', value: `${settings.taxRate || 0}%`, ok: true },
                    { label: 'Device storage', value: syncStatus === 'connected' ? 'ready' : syncStatus, ok: syncStatus === 'connected' },
                  ].map((row, i) => (
                    <div key={i} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '8px', padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                      <span style={{ color: 'rgba(255,255,255,0.6)', fontSize: '12px' }}>{row.label}</span>
                      <span style={{ color: row.ok ? '#69F0AE' : '#FC8019', fontWeight: '700', fontSize: '12px', textAlign: 'right', maxWidth: '120px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{String(row.value)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* ── DATAGUARD PANEL ─────────────────────────────────────── */}
              <div style={{ background: 'linear-gradient(135deg, #0D2137 0%, #122B45 100%)', border: '1px solid rgba(105,240,174,0.25)', borderRadius: '14px', padding: '20px', marginBottom: '20px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                  <div style={{ fontSize: '22px' }}>🛡</div>
                  <div>
                    <div style={{ fontSize: '16px', fontWeight: '800', color: '#fff' }}>DataGuard + AutoBrain</div>
                    <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)' }}>
                      Guard check: {systemHealth.lastCheck ? new Date(systemHealth.lastCheck).toLocaleTimeString('en-IN') : 'Pending…'}
                      {' · '}Brain: {lastBrainRun ? new Date(lastBrainRun).toLocaleTimeString('en-IN') : 'Pending…'}
                      {' · '}Menu: {systemHealth.menuCount} items
                    </div>
                  </div>
                  <div style={{ marginLeft: 'auto', padding: '6px 14px', borderRadius: '20px', fontWeight: '800', fontSize: '12px', background: systemHealth.status === 'healthy' ? 'rgba(105,240,174,0.15)' : systemHealth.status === 'critical' ? 'rgba(239,83,80,0.2)' : 'rgba(255,213,79,0.15)', color: systemHealth.status === 'healthy' ? '#69F0AE' : systemHealth.status === 'critical' ? '#EF5350' : '#FFD54F', border: `1px solid ${systemHealth.status === 'healthy' ? 'rgba(105,240,174,0.4)' : systemHealth.status === 'critical' ? 'rgba(239,83,80,0.4)' : 'rgba(255,213,79,0.4)'}` }}>
                    {systemHealth.status === 'healthy' ? '✅ All Healthy' : systemHealth.status === 'critical' ? '🚨 Critical' : '⚠ Degraded'}
                  </div>
                </div>

                {/* AutoBrain status pill */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px', padding: '8px 14px', background: 'rgba(156,39,176,0.12)', border: '1px solid rgba(206,147,216,0.3)', borderRadius: '10px' }}>
                  <div style={{ fontSize: '18px', animation: brainStatus === 'running' ? 'spin 1s linear infinite' : 'none' }}>🧠</div>
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: '800', color: '#CE93D8' }}>AutoBrain</div>
                    <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.5)' }}>
                      {brainStatus === 'running' ? 'Scanning system…' : brainStatus === 'fixed' ? '✅ Auto-fixed issues' : `${brainLog.length} actions logged · runs every 3 min`}
                    </div>
                  </div>
                  <div style={{ marginLeft: 'auto', fontSize: '11px', fontWeight: '700', color: brainStatus === 'running' ? '#CE93D8' : brainStatus === 'fixed' ? '#69F0AE' : 'rgba(255,255,255,0.4)' }}>
                    {brainStatus === 'running' ? '● Scanning' : brainStatus === 'fixed' ? '● Fixed' : '● Standby'}
                  </div>
                </div>

                {/* Guard capabilities */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '10px', marginBottom: '16px' }}>
                  {[
                    { icon: '📸', label: 'Auto Backup', desc: 'Hourly menu snapshots on device', active: true },
                    { icon: '🔍', label: 'Menu Integrity', desc: `Watching ${defaultMenu.length} core items`, active: menuItems.length >= defaultMenu.length * 0.5 },
                    { icon: '⚡', label: 'Auto-Restore', desc: 'Restores from last 7 days backup', active: true },
                    { icon: '📝', label: 'Incident Log', desc: `${recentIncidents.length} events logged`, active: true },
                    { icon: '🔄', label: 'Merge Protection', desc: 'Never overwrites defaults', active: true },
                    { icon: '📶', label: 'Works Offline', desc: 'All data stored on this device', active: true },
                    { icon: '🧬', label: 'Duplicate Detect', desc: 'Same table+items within 8 min', active: true },
                    { icon: '⏱', label: 'Stuck Order Alert', desc: 'Flags orders 45+ min unpaid', active: true },
                    { icon: '☁️', label: 'Owner Report', desc: 'Uploads 2, 5, 8 & 10:30 PM', active: true },
                    { icon: '🎫', label: 'Wait Queue Watch', desc: 'Stale tokens after 2 hours', active: true },
                  ].map((cap, i) => (
                    <div key={i} style={{ background: 'rgba(255,255,255,0.04)', borderRadius: '10px', padding: '12px', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                      <div style={{ fontSize: '20px' }}>{cap.icon}</div>
                      <div>
                        <div style={{ fontSize: '12px', fontWeight: '800', color: cap.active ? '#fff' : 'rgba(255,255,255,0.4)' }}>{cap.label}</div>
                        <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.5)', marginTop: '2px' }}>{cap.desc}</div>
                        <div style={{ marginTop: '4px', fontSize: '10px', fontWeight: '700', color: cap.active ? '#69F0AE' : '#FC8019' }}>{cap.active ? '● Active' : '● Inactive'}</div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Manual backup button */}
                <button onClick={async () => {
                  const ok = await backupMenuSnapshot(menuItems, 'manual_backup');
                  lastMenuBackupRef.current = Date.now();
                  if (ok) {
                    await logIncident('MANUAL_BACKUP', `Manual backup taken — ${menuItems.length} items saved`, 'info', { count: menuItems.length });
                    setSystemHealth(prev => ({ ...prev, lastBackup: new Date().toISOString() }));
                    alert(`✅ Backup saved! ${menuItems.length} menu items protected.`);
                  } else {
                    alert('❌ Backup failed — check internet connection');
                  }
                }} style={{ padding: '10px 20px', background: 'rgba(105,240,174,0.15)', color: '#69F0AE', border: '1px solid rgba(105,240,174,0.4)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px', marginRight: '10px' }}>
                  📸 Take Manual Backup Now
                </button>
                <button onClick={async () => {
                  if (!window.confirm('Force restore menu from last backup? Current menu will be replaced.')) return;
                  const backup = await restoreMenuFromBackup();
                  const merged = [...backup.items];
                  const existingIds = new Set(merged.map(i => String(i.id)));
                  defaultMenu.forEach(item => { if (!existingIds.has(String(item.id))) merged.push(item); });
                  await saveMenuToCloud(merged);
                  setMenuItems(merged);
                  await logIncident('MANUAL_RESTORE', `Manual restore — ${merged.length} items restored from ${backup.date}`, 'info', { restored: merged.length, source: backup.date });
                  alert(`✅ Restored ${merged.length} menu items from backup (${backup.date})`);
                }} style={{ padding: '10px 20px', background: 'rgba(252,128,25,0.15)', color: '#FC8019', border: '1px solid rgba(252,128,25,0.4)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px' }}>
                  🔄 Force Restore from Backup
                </button>

                {/* Cloud account: needed for the nightly report upload */}
                {CLOUD_SIGNIN_READY && <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>☁️ Cloud account (for the night report)</div>
                  {cloudAccount === undefined ? <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.5)', marginTop: '6px' }}>Checking…</div>
                    : cloudAccount ? (
                      <div style={{ fontSize: '12px', color: '#69F0AE', marginTop: '6px' }}>✅ Signed in as {cloudAccount.email}.{' '}
                        <button onClick={async () => { if (window.confirm('Sign this device out of the cloud? The night report will stop uploading until you sign in again.')) { await cloudSignOut(); setCloudAccount(null); } }} style={{ background: 'none', border: 'none', color: '#8fb8dc', textDecoration: 'underline', cursor: 'pointer', fontSize: '12px' }}>Sign out</button>
                      </div>
                    ) : (
                      <div style={{ maxWidth: '360px', marginTop: '8px' }}>
                        <div style={{ fontSize: '12px', color: '#FFD54F', marginBottom: '8px' }}>⚠ Not signed in. Sign in once so this device can upload the night report.</div>
                        <CloudLogin dark onSignedIn={(u) => { setCloudAccount(u); runReportSync(); }} buttonLabel="Sign in to cloud" />
                      </div>
                    )}
                </div>}

                {/* Full on-device data backup */}
                <div style={{ marginTop: '16px', paddingTop: '16px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)', marginBottom: '10px' }}>App version: {buildInfo.label}</div>
                  <div style={{ fontSize: '13px', fontWeight: '800', color: '#fff' }}>💾 All data is stored on this device</div>
                  <div style={{ fontSize: '12px', fontWeight: '700', margin: '6px 0', color: folderBackup.state === 'ok' ? '#69F0AE' : '#FFD54F' }}>
                    {folderBackup.state === 'ok' ? `✅ Automatic folder backup is ON${folderBackup.last ? ` — last saved ${new Date(folderBackup.last).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}`
                      : folderBackup.state === 'unsupported' ? '⚠ This browser cannot save to a folder automatically. Use Chrome or Edge on a computer, or download backups by hand below.'
                      : folderBackup.state === 'needs-permission' ? '⚠ Automatic folder backup is paused — permission needed'
                      : '⚠ Automatic folder backup is OFF'}
                  </div>
                  {backupSupported && (
                    <button onClick={turnOnFolderBackup} style={{ padding: '10px 20px', background: 'rgba(105,240,174,0.15)', color: '#69F0AE', border: '1px solid rgba(105,240,174,0.4)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px', marginBottom: '10px' }}>
                      📁 {folderBackup.state === 'needs-permission' ? 'Resume automatic backup' : folderBackup.state === 'ok' ? 'Change backup folder' : 'Choose backup folder'}
                    </button>
                  )}
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)', margin: '4px 0 10px' }}>The backup folder protects against the app being uninstalled or its data cleared. It does not protect against the computer itself being lost or its disk failing — for that, also copy a backup to a pen drive or email now and then.</div>
                  <button onClick={async () => {
                    const dump = await exportAll();
                    const url = URL.createObjectURL(new Blob([JSON.stringify(dump)], { type: 'application/json' }));
                    const a = document.createElement('a');
                    a.href = url; a.download = `kaapfi-backup-${getISTDateStr()}.json`; a.click();
                    URL.revokeObjectURL(url);
                  }} style={{ padding: '10px 20px', background: 'rgba(33,150,243,0.2)', color: '#64B5F6', border: '1px solid rgba(33,150,243,0.5)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px', marginRight: '10px' }}>
                    ⬇️ Download full backup
                  </button>
                  <label style={{ padding: '10px 20px', background: 'rgba(255,255,255,0.06)', color: '#fff', border: '1px solid rgba(255,255,255,0.25)', borderRadius: '8px', cursor: 'pointer', fontWeight: '800', fontSize: '13px', display: 'inline-block' }}>
                    ⬆️ Restore from backup file
                    <input type="file" accept="application/json,.json" style={{ display: 'none' }} onChange={async (e) => {
                      const file = e.target.files[0]; e.target.value = '';
                      if (!file || !window.confirm('Restore from this backup file? Records in the file replace the matching records on this device.')) return;
                      try { const n = await importAll(JSON.parse(await file.text())); alert(`✅ Restored ${n} records. The app will now reload.`); window.location.reload(); }
                      catch (err) { alert('❌ Could not restore: ' + (err.message || err)); }
                    }} />
                  </label>
                </div>
              </div>

              {/* ── INCIDENT LOG ─────────────────────────────────────────── */}
              <div style={{ background: '#122B45', borderRadius: '12px', padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <div style={{ fontSize: '15px', fontWeight: '800', color: '#fff' }}>📋 Incident Log ({recentIncidents.length})</div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)' }}>Auto-logged by DataGuard</div>
                </div>
                {recentIncidents.length === 0 ? (
                  <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: '13px', padding: '12px 0' }}>No incidents logged yet. System is clean.</div>
                ) : (
                  <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
                    {recentIncidents.map((inc, i) => (
                      <div key={inc.id || i} style={{ display: 'flex', gap: '12px', alignItems: 'flex-start', padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ fontSize: '16px', marginTop: '2px' }}>
                          {inc.severity === 'critical' ? '🔴' : inc.severity === 'info' ? '🟢' : '🟡'}
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: '12px', fontWeight: '800', color: inc.severity === 'critical' ? '#EF5350' : inc.severity === 'info' ? '#69F0AE' : '#FFD54F' }}>{inc.type}</div>
                          <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.8)', margin: '2px 0' }}>{inc.message}</div>
                          <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.35)' }}>{inc.timestamp ? new Date(inc.timestamp).toLocaleString('en-IN') : ''}</div>
                        </div>
                        {!inc.resolved && (
                          <button onClick={() => resolveIncident(inc.id)} style={{ padding: '4px 10px', background: 'rgba(105,240,174,0.1)', color: '#69F0AE', border: '1px solid rgba(105,240,174,0.3)', borderRadius: '6px', cursor: 'pointer', fontSize: '10px', fontWeight: '700', whiteSpace: 'nowrap' }}>✓ Resolve</button>
                        )}
                        {inc.resolved && (
                          <span style={{ fontSize: '10px', color: 'rgba(105,240,174,0.6)', fontWeight: '700' }}>✓ Resolved</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ── REMOVED BILLS ────────────────────────────────────── */}
              <div style={{ background: '#122B45', borderRadius: '12px', padding: '16px', marginTop: '20px' }}>
                <div style={{ fontSize: '15px', fontWeight: '800', color: '#fff' }}>🗄 Removed bills ({deletedOrders.length})</div>
                <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', margin: '2px 0 10px' }}>Nothing is ever erased. A bill removed from the Bills tab is kept here and can be put back.</div>
                {deletedOrders.length === 0 ? (
                  <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: '13px' }}>No bills have been removed.</div>
                ) : (
                  <div style={{ maxHeight: '260px', overflowY: 'auto' }}>
                    {deletedOrders.map(o => (
                      <div key={o.firebaseDocId} style={{ display: 'flex', gap: '10px', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '12px', fontWeight: '800', color: '#fff' }}>₹{Math.round(o.total || 0)} · {o.customerName || 'Walk-in'} · {o.timestamp ? new Date(o.timestamp).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}</div>
                          <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.6)', wordBreak: 'break-word' }}>{(o.items || []).map(i => `${i.name}×${i.quantity}`).join(', ')}</div>
                          <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.35)' }}>Removed {o.deletedAt ? new Date(o.deletedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''}</div>
                        </div>
                        <button onClick={async () => { if (window.confirm('Put this bill back into sales?')) await restoreDeletedOrder(o.firebaseDocId); }} style={{ padding: '6px 12px', background: 'rgba(105,240,174,0.1)', color: '#69F0AE', border: '1px solid rgba(105,240,174,0.3)', borderRadius: '6px', cursor: 'pointer', fontSize: '11px', fontWeight: '700', whiteSpace: 'nowrap' }}>Restore</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ── AUTOBIRAIN ACTIVITY LOG ──────────────────────────── */}
              <div style={{ background: 'linear-gradient(135deg, #1A0A2E 0%, #12022A 100%)', border: '1px solid rgba(206,147,216,0.25)', borderRadius: '12px', padding: '16px', marginTop: '20px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <div>
                    <div style={{ fontSize: '15px', fontWeight: '800', color: '#CE93D8' }}>🧠 AutoBrain Activity Log ({brainLog.length})</div>
                    <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)' }}>Auto-fixes, alerts, and DB health checks — last 80 entries</div>
                  </div>
                  <button onClick={() => { setBrainLog([]); localStorage.removeItem('kaapfi_brainLog'); }} style={{ padding: '4px 10px', background: 'rgba(255,255,255,0.06)', color: 'rgba(255,255,255,0.5)', border: '1px solid rgba(255,255,255,0.15)', borderRadius: '6px', cursor: 'pointer', fontSize: '11px' }}>Clear</button>
                </div>
                {brainLog.length === 0 ? (
                  <div style={{ color: 'rgba(255,255,255,0.35)', fontSize: '13px', padding: '12px 0' }}>Brain is watching… no actions taken yet.</div>
                ) : (
                  <div style={{ maxHeight: '280px', overflowY: 'auto' }}>
                    {brainLog.map((entry, i) => (
                      <div key={i} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                        <div style={{ fontSize: '14px', marginTop: '1px', flexShrink: 0 }}>
                          {entry.severity === 'critical' ? '🔴' : entry.severity === 'warn' ? '🟡' : '🟢'}
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            <span style={{ fontSize: '11px', fontWeight: '800', color: entry.severity === 'critical' ? '#EF5350' : entry.severity === 'warn' ? '#FFD54F' : '#CE93D8' }}>{entry.action}</span>
                            <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.3)' }}>{entry.time ? new Date(entry.time).toLocaleTimeString('en-IN') : ''}</span>
                          </div>
                          <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.7)', marginTop: '2px', wordBreak: 'break-word' }}>{entry.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {activeTab === 'settings' && (
          <div style={{ maxWidth: '700px' }}>
            <h2 style={{ fontSize: '24px', margin: '0 0 20px', color: '#fff', fontWeight: '800' }}>⚙️ Settings</h2>
            <div style={{ background: 'rgba(76,175,80,0.1)', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px', color: '#69F0AE', border: '1px solid rgba(76,175,80,0.3)' }}>
              💾 <strong>Changes are saved on this device.</strong>
            </div>
            <div style={{ background: '#122B45', padding: '24px', borderRadius: '12px' }}>
              <h3 style={{ fontSize: '16px', margin: '0 0 12px', color: '#FC8019' }}>Cafe Info</h3>
              {[{ key: 'cafeName', label: 'Name' }, { key: 'tagline', label: 'Tagline' }, { key: 'phone', label: 'Phone' }, { key: 'address', label: 'Address' }].map(f => (
                <div key={f.key} style={{ marginBottom: '12px' }}>
                  <label style={{ fontSize: '13px', color: '#c8e0f4', fontWeight: '700', display: 'block', marginBottom: '4px' }}>{f.label}</label>
                  <input type="text" value={settings[f.key]} onChange={(e) => updateSettings({ ...settings, [f.key]: e.target.value })} style={{ width: '100%', padding: '10px', border: '1px solid #e0e0e0', borderRadius: '6px', boxSizing: 'border-box' }} />
                </div>
              ))}
              <div style={{ padding: '12px', background: 'rgba(252,128,25,0.1)', borderRadius: '8px', marginTop: '16px', border: '1px solid rgba(252,128,25,0.3)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={settings.preventNegativeStock} onChange={(e) => updateSettings({ ...settings, preventNegativeStock: e.target.checked })} style={{ width: '18px', height: '18px' }} />
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>🔒 Block orders if insufficient stock</span>
                </label>
              </div>
              <div style={{ padding: '12px', background: 'rgba(105,240,174,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(105,240,174,0.25)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={settings.autoPrintKOT || false} onChange={(e) => updateSettings({ ...settings, autoPrintKOT: e.target.checked })} style={{ width: '18px', height: '18px' }} />
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>🖨️ Auto-print KOT on new order</div>
                    <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', marginTop: '2px' }}>Automatically opens print dialog on the kitchen device when a new order arrives. Allow popups first.</div>
                  </div>
                </label>
              </div>
              <div style={{ padding: '12px', background: 'rgba(105,240,174,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(105,240,174,0.25)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={settings.autoPrintBill || false} onChange={(e) => updateSettings({ ...settings, autoPrintBill: e.target.checked })} style={{ width: '18px', height: '18px' }} />
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff' }}>🧾 Auto-print Bill on complete order</div>
                    <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', marginTop: '2px' }}>Skip the "Print bill?" prompt — bill prints immediately when order is completed.</div>
                  </div>
                </label>
              </div>
              <div style={{ padding: '14px', background: 'rgba(252,128,25,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(252,128,25,0.25)' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: '#FC8019', marginBottom: '10px' }}>🪑 Table Setup</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px' }}>
                  <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)', minWidth: '120px' }}>Number of tables</span>
                  <input type="number" min="1" max="30" value={settings.tableCount || 10} onChange={(e) => { const n = Math.max(1, Math.min(30, parseInt(e.target.value) || 10)); updateSettings({ ...settings, tableCount: n }); }} style={{ width: '80px', padding: '8px', borderRadius: '6px', border: '1.5px solid #FC8019', background: 'rgba(0,0,0,0.4)', color: '#fff', fontWeight: '700', fontSize: '14px', textAlign: 'center' }} />
                  <span style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)' }}>max 30</span>
                </div>
                <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.6)', marginBottom: '8px', fontWeight: '600' }}>Custom table names (e.g. T1R, T2L, Window, Counter)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(100px, 1fr))', gap: '8px', marginBottom: '10px' }}>
                  {tableNumbers.map(t => (
                    <div key={t} style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                      <span style={{ fontSize: '10px', color: 'rgba(255,255,255,0.4)', fontWeight: '600' }}>Table {t}</span>
                      <input
                        type="text" maxLength="6"
                        placeholder={`T${t}`}
                        value={(settings.tableNames || {})[t] || ''}
                        onChange={(e) => { const names = { ...(settings.tableNames || {}), [t]: e.target.value }; updateSettings({ ...settings, tableNames: names }); }}
                        style={{ padding: '7px 8px', borderRadius: '6px', border: '1.5px solid rgba(252,128,25,0.5)', background: 'rgba(0,0,0,0.4)', color: '#fff', fontWeight: '700', fontSize: '13px', textAlign: 'center', width: '100%', boxSizing: 'border-box' }}
                      />
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', paddingTop: '8px', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                  <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)', minWidth: '120px' }}>📦 Takeaway label</span>
                  <input type="text" maxLength="12" value={settings.takeawayLabel || 'Takeaway'} onChange={(e) => updateSettings({ ...settings, takeawayLabel: e.target.value })} placeholder="Takeaway" style={{ width: '120px', padding: '7px 8px', borderRadius: '6px', border: '1.5px solid rgba(33,150,243,0.5)', background: 'rgba(0,0,0,0.4)', color: '#fff', fontWeight: '700', fontSize: '13px' }} />
                </div>
                <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)', marginTop: '8px' }}>Changes take effect immediately everywhere.</div>
              </div>
              <div style={{ padding: '14px', background: 'rgba(33,150,243,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(33,150,243,0.25)' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: '#90CAF9', marginBottom: '10px' }}>🔐 Staff Login PIN</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                  <span style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)', minWidth: '120px' }}>Staff PIN</span>
                  <input type="text" maxLength="8" value={settings.staffPin || '1234'} onChange={(e) => updateSettings({ ...settings, staffPin: e.target.value })} style={{ width: '120px', padding: '8px', borderRadius: '6px', border: '1.5px solid #90CAF9', background: 'rgba(0,0,0,0.4)', color: '#fff', fontWeight: '700', fontSize: '16px', letterSpacing: '4px', textAlign: 'center' }} />
                </div>
                <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.4)' }}>Staff see only Order, Kitchen, Bills tabs. Manager password gives full access.</div>
              </div>
              <div style={{ padding: '14px', background: 'rgba(252,128,25,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(252,128,25,0.3)' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: '#FC8019', marginBottom: '10px' }}>🔑 Manager Password</div>
                <ChangeManagerPassword />
              </div>
              <div style={{ padding: '14px', background: 'rgba(33,150,243,0.08)', borderRadius: '8px', marginTop: '10px', border: '1px solid rgba(33,150,243,0.3)' }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: '#fff', marginBottom: '10px' }}>🖨️ Mac / Laptop Printer Setup</div>

                {/* Step 1 */}
                <div style={{ background: 'rgba(0,0,0,0.3)', borderRadius: '8px', padding: '10px 12px', marginBottom: '8px' }}>
                  <div style={{ fontSize: '12px', fontWeight: '800', color: '#FC8019', marginBottom: '4px' }}>Step 1 — Add printer to Mac (one time)</div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.7)', lineHeight: 1.6 }}>
                    1. Turn on your thermal printer (Bluetooth LED blinks)<br/>
                    2. Apple menu → <b>System Settings → Bluetooth</b> → pair the printer<br/>
                    3. Then go to <b>System Settings → Printers & Scanners</b><br/>
                    4. Click <b>+ Add Printer</b> → select your thermal printer → Add<br/>
                    5. Right-click the printer → <b>Set as Default Printer</b>
                  </div>
                </div>

                {/* Step 2 */}
                <div style={{ background: 'rgba(0,0,0,0.3)', borderRadius: '8px', padding: '10px 12px', marginBottom: '8px' }}>
                  <div style={{ fontSize: '12px', fontWeight: '800', color: '#FC8019', marginBottom: '4px' }}>Step 2 — Zero-dialog printing (skip the print popup)</div>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.7)', lineHeight: 1.6 }}>
                    Open <b>Terminal</b> and run this command to launch Chrome in kiosk-print mode — prints instantly with no dialog:
                  </div>
                  <div style={{ marginTop: '6px', background: '#000', borderRadius: '6px', padding: '8px 10px', fontFamily: 'monospace', fontSize: '10px', color: '#69F0AE', wordBreak: 'break-all', userSelect: 'all' }}>
                    /Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --kiosk-printing https://build-brown-gamma.vercel.app
                  </div>
                  <div style={{ fontSize: '10px', color: 'rgba(255,255,255,0.4)', marginTop: '4px' }}>Tip: drag this to your Dock as a shortcut so staff open it with one click every day.</div>
                </div>

                {/* Step 3 - normal mode */}
                <div style={{ background: 'rgba(0,0,0,0.2)', borderRadius: '8px', padding: '8px 12px' }}>
                  <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.5)', lineHeight: 1.6 }}>
                    <b style={{ color: 'rgba(255,255,255,0.7)' }}>If using normal Chrome:</b> when the print dialog opens, change <b>Destination</b> from "Save as PDF" to your thermal printer — Chrome remembers it from then on.
                  </div>
                </div>
              </div>
              <div style={{ padding: '12px', background: 'rgba(230,74,25,0.15)', borderRadius: '8px', fontSize: '12px', color: '#FC8019', marginTop: '12px', border: '1px solid rgba(230,74,25,0.3)' }}>🔒 Admin features are password protected</div>
            </div>
          </div>
        )}
      </div>

      <footer style={{ background: '#0A1929', borderTop: '1px solid rgba(255,255,255,0.08)', padding: '20px 24px', marginTop: '40px', textAlign: 'center', color: 'rgba(255,255,255,0.6)', fontSize: '13px' }}>
        <div>{settings.cafeName} • {settings.address}</div>
        <div style={{ fontSize: '11px', marginTop: '4px' }}>Developed by Telzon Marketing</div>
      </footer>
    </div>
  );
}

export default function App() {
  return <ErrorBoundary><CafePOS /></ErrorBoundary>;
}
