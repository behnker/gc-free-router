// Hidden tests of the behaviour that was right in the given version and must stay so.
import test from "node:test";
import assert from "node:assert/strict";
import { canSpend, createAllowance, dayOf, left, record, usedOn } from "../src/allowance.mjs";

const T = "2026-12-18T12:00:00Z";

test("createAllowance checks its numbers", () => {
  assert.deepEqual(createAllowance({ limit: 10000, stopAt: 9500 }), { limit: 10000, stopAt: 9500, days: {} });
  assert.equal(createAllowance({ limit: 50 }).stopAt, 50);
  assert.throws(() => createAllowance({ limit: 0 }), RangeError);
  assert.throws(() => createAllowance({ limit: 10, stopAt: 11 }), RangeError);
  assert.throws(() => createAllowance({ limit: 10, stopAt: 0 }), RangeError);
});

test("record checks units and adds up per day", () => {
  const a = createAllowance({ limit: 100 });
  assert.throws(() => record(a, T, -1), RangeError);
  assert.throws(() => record(a, T, Number.NaN), RangeError);
  assert.throws(() => record(a, T, "5"), RangeError);
  const b = record(record(record(a, T, 10), T, 0), "2026-12-17T12:00:00Z", 7);
  assert.equal(usedOn(b, "2026-12-18"), 10);
  assert.equal(usedOn(b, "2026-12-17"), 7);
  assert.equal(usedOn(b, "2026-12-16"), 0);
});

test("left never goes below 0", () => {
  const a = record(createAllowance({ limit: 10000, stopAt: 9500 }), T, 9000);
  assert.equal(left(a, T), 500);
  assert.equal(left(record(a, T, 900), T), 0);
  assert.equal(left(a, "2026-12-19T12:00:00Z"), 9500);
});

test("over stopAt nothing more may be spent, and a time that is no date is refused", () => {
  const a = record(createAllowance({ limit: 10 }), T, 4);
  assert.equal(canSpend(a, T, 7), false);
  assert.equal(canSpend(a, T, 1), true);
  assert.throws(() => dayOf("not a date"), RangeError);
});
