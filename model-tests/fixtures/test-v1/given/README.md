# allowance.mjs

Counts the free daily allowance of one provider. ES module, Node 20 or later, no dependencies.

- `createAllowance({ limit, stopAt })` returns a new, empty allowance. `limit` is the free allowance per
  day and must be a number above 0. `stopAt` is the number of units after which the router stops, as a
  safety margin; it defaults to `limit` and must be above 0 and at most `limit`. Anything else throws a
  `RangeError`.
- `dayOf(time, utcOffsetMinutes = 0)` returns the calendar day of a moment as `"YYYY-MM-DD"`, at UTC plus
  the offset in minutes. `time` is milliseconds since 1970 or a date string. The allowance starts again
  at the provider's local midnight, so `dayOf("2026-12-18T23:30:00Z", 60)` is `"2026-12-19"` and
  `dayOf("2026-12-19T00:30:00Z", -480)` is `"2026-12-18"`. A time that is not a date throws a `RangeError`.
- `record(allowance, time, units, utcOffsetMinutes = 0)` returns a new allowance with `units` added to the
  day of `time`. The allowance that was given is not changed in any way. `units` must be a number of at
  least 0, else it throws a `RangeError`.
- `usedOn(allowance, day)` returns the units used on that day, 0 for a day without any.
- `canSpend(allowance, time, units, utcOffsetMinutes = 0)` is true when the units already used on that
  day plus `units` stay at or below `stopAt`. Reaching `stopAt` exactly is allowed; going over it is not.
- `left(allowance, time, utcOffsetMinutes = 0)` returns `stopAt` minus the units used on that day, never
  less than 0.

Example: with `limit` 10,000 and `stopAt` 9,500, after 9,000 units on one day `canSpend(..., 500)` is
true and `canSpend(..., 501)` is false, and `left` is 500.
