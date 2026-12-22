// When today's figures go to the cloud. IST minutes after midnight. Café hours 11 AM – 10:30 PM; 10:30 PM is final.
export const UPLOAD_SLOTS = [14 * 60, 17 * 60, 20 * 60, 22 * 60 + 30];
export const FINAL_SLOT = UPLOAD_SLOTS[UPLOAD_SLOTS.length - 1];

export const istMinutes = (ts = Date.now()) => { const d = new Date(new Date(ts).getTime() + 330 * 60000); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const slotLabel = (m) => new Date(Date.UTC(2000, 0, 1, Math.floor(m / 60), m % 60)).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

// The latest upload time that has come today, or null before the first one.
export function dueSlot(nowMin) {
  const passed = UPLOAD_SLOTS.filter(m => m <= nowMin);
  return passed.length ? passed[passed.length - 1] : null;
}

// Upload today's figures now? Only when an upload time has come that was not done yet (a missed one is caught up
// as soon as the device is online again), and only if this device billed today. `force` = manual "Upload now".
export function todayUploadDue({ nowMin, lastSlotDone, billedToday, force = false }) {
  if (force) return true;
  const slot = dueSlot(nowMin);
  return slot !== null && billedToday && !(lastSlotDone >= slot);
}
