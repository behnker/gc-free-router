// A good answer to the Test stage: one test for each planted fault, and the rest.
import test from "node:test";
import assert from "node:assert/strict";
import { canSpend, createAllowance, dayOf, left, record, usedOn } from "../src/allowance.mjs";

const T = "2026-12-18T12:00:00Z";

test("spending up to stopAt exactly is allowed", () => {
  const a = record(createAllowance({ limit: 100, stopAt: 90 }), T, 80);
  assert.equal(canSpend(a, T, 10), true);
  assert.equal(canSpend(a, T, 11), false);
});

test("the day is counted at the provider's offset", () => {
  assert.equal(dayOf("2026-12-18T23:30:00Z", 60), "2026-12-19");
  assert.equal(dayOf("2026-12-19T00:30:00Z", -480), "2026-12-18");
});

test("record does not change the allowance it is given", () => {
  const a = createAllowance({ limit: 100 });
  const b = record(a, T, 30);
  assert.equal(usedOn(a, "2026-12-18"), 0);
  assert.equal(usedOn(b, "2026-12-18"), 30);
});

test("left never goes below 0", () => {
  const a = record(createAllowance({ limit: 50 }), T, 70);
  assert.equal(left(a, T), 0);
});
