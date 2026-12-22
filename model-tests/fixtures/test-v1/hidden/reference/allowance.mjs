// The free daily allowance of one provider: how many units were used on which day,
// and whether a request may still be sent. A day is the calendar day at the
// provider's UTC offset, because the allowance starts again at its local midnight.

const MINUTE = 60_000;

// A new, empty allowance. `limit` is the provider's free allowance per day, `stopAt`
// the number of units after which the router stops, as a safety margin.
export function createAllowance({ limit, stopAt = limit }) {
  if (!Number.isFinite(limit) || limit <= 0) throw new RangeError("limit must be a number above 0");
  if (!Number.isFinite(stopAt) || stopAt <= 0 || stopAt > limit) throw new RangeError("stopAt must be above 0 and at most the limit");
  return { limit, stopAt, days: {} };
}

// The day of a moment as "YYYY-MM-DD", at UTC plus the given offset in minutes.
export function dayOf(time, utcOffsetMinutes = 0) {
  const ms = typeof time === "number" ? time : Date.parse(time);
  if (!Number.isFinite(ms)) throw new RangeError("time must be a date");
  return new Date(ms + utcOffsetMinutes * MINUTE).toISOString().slice(0, 10);
}

// A new allowance with the units added to the day of `time`. The given one is not changed.
export function record(allowance, time, units, utcOffsetMinutes = 0) {
  if (!Number.isFinite(units) || units < 0) throw new RangeError("units must be a number of at least 0");
  const day = dayOf(time, utcOffsetMinutes);
  const days = { ...allowance.days, [day]: (allowance.days[day] || 0) + units };
  return { ...allowance, days };
}

// The units used on one day ("YYYY-MM-DD"); 0 for a day without any.
export function usedOn(allowance, day) {
  return allowance.days[day] || 0;
}

// Whether `units` more may be spent at `time`: true as long as the day's total stays at or below stopAt.
export function canSpend(allowance, time, units, utcOffsetMinutes = 0) {
  return usedOn(allowance, dayOf(time, utcOffsetMinutes)) + units <= allowance.stopAt;
}

// The units that may still be spent on the day of `time`, never below 0.
export function left(allowance, time, utcOffsetMinutes = 0) {
  return Math.max(0, allowance.stopAt - usedOn(allowance, dayOf(time, utcOffsetMinutes)));
}
