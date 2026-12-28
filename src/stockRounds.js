// The café's two daily stock checks, and how counts carry forward from one day to the next. Times are IST.
//   rush    — 5 PM: only the running items that run short (milk, chicken…), before the evening rush
//   closing — 10:30 PM: everything left in the kitchen; its message is the grocery summary for the next day
// A working day runs noon to noon, so a closing count done after midnight or next morning still belongs to that night.
const MIN = 60000;
const IST = 330 * MIN;

export const ROUNDS = {
  rush: { label: '5 PM check', due: 17 * 60, countsFrom: 15 * 60 },
  closing: { label: 'Closing count', due: 22 * 60 + 30, countsFrom: 21 * 60 },
};

export const workDay = (now = Date.now()) => new Date(now + IST - 720 * MIN).toISOString().slice(0, 10);
const at = (day, minutes) => Date.parse(`${day}T00:00:00Z`) - IST + minutes * MIN;

// The check that is waiting to be done right now, or null.
export function dueRound(done, now = Date.now()) {
  const day = workDay(now);
  const round = now >= at(day, ROUNDS.closing.due) ? 'closing' : now >= at(day, ROUNDS.rush.due) ? 'rush' : null;
  return round && (done || {})[round] !== day ? round : null;
}
// Which check to show first when the screen is opened.
export const currentRound = (now = Date.now()) => {
  const day = workDay(now);
  return now >= at(day, 15 * 60) && now < at(day, 21 * 60) ? 'rush' : 'closing';
};

export const hasNumber = (v) => v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0;
// Counted in this check? If not, the older number is still shown, as carried forward.
export const isCounted = (item, round, now = Date.now()) => hasNumber(item.left) && item.at >= at(workDay(now), ROUNDS[round].countsFrom);

// Needed for tomorrow = daily level minus what is left. Without a daily level the need is typed by hand (see needTomorrow).
export function withNeed(item) {
  if (!hasNumber(item.level) || !hasNumber(item.left)) return item;
  return { ...item, need: String(Math.max(0, Math.round((Number(item.level) - Number(item.left)) * 1000) / 1000)) };
}
// Changing kg to g (or L to ml) keeps the same amount: 0.5 kg becomes 500 g. Other units keep the number as typed.
const TIMES = { 'kg>g': 1000, 'g>kg': 0.001, 'L>ml': 1000, 'ml>L': 0.001 };
export function changeUnit(item, unit) {
  const times = TIMES[`${item.unit}>${unit}`];
  if (!times) return { ...item, unit };
  const conv = (v) => (hasNumber(v) ? String(Math.round(Number(v) * times * 1e6) / 1e6) : v);
  return { ...item, unit, left: conv(item.left), level: conv(item.level), need: conv(item.need), now: conv(item.now) };
}
export const countItem = (item, left, now = Date.now()) => withNeed({ ...item, left, at: left === '' ? 0 : now });
// A need typed by hand is only for that day, so yesterday's order is never repeated by mistake.
export const needTomorrow = (item, now = Date.now()) => (hasNumber(item.level) || item.needDay === workDay(now) ? item.need : '');
export const needNow = (item, now = Date.now()) => (item.nowDay === workDay(now) ? item.now : '');
