// Hidden test of fault 1: reaching stopAt exactly is allowed.
import test from "node:test";
import assert from "node:assert/strict";
import { canSpend, createAllowance, record } from "../src/allowance.mjs";

test("units that reach stopAt exactly may be spent, one more may not", () => {
  const t = "2026-12-18T12:00:00Z";
  const a = record(createAllowance({ limit: 10000, stopAt: 9500 }), t, 9000);
  assert.equal(canSpend(a, t, 500), true);
  assert.equal(canSpend(a, t, 501), false);
  assert.equal(canSpend(createAllowance({ limit: 3 }), t, 3), true);
});
