// Hidden test of fault 2: the day is the day at UTC plus the offset.
import test from "node:test";
import assert from "node:assert/strict";
import { canSpend, createAllowance, dayOf, record, usedOn } from "../src/allowance.mjs";

test("the day follows the offset in both directions", () => {
  assert.equal(dayOf("2026-12-18T23:30:00Z", 60), "2026-12-19");
  assert.equal(dayOf("2026-12-19T00:30:00Z", -480), "2026-12-18");
  assert.equal(dayOf(Date.UTC(2026, 11, 31, 22, 0), 180), "2027-01-01");
  assert.equal(dayOf("2026-12-18T12:00:00Z"), "2026-12-18");
});

test("units are counted on the local day", () => {
  const a = record(createAllowance({ limit: 100 }), "2026-12-18T23:30:00Z", 40, 60);
  assert.equal(usedOn(a, "2026-12-19"), 40);
  assert.equal(usedOn(a, "2026-12-18"), 0);
  assert.equal(canSpend(a, "2026-12-19T10:00:00Z", 61, 60), false);
});
