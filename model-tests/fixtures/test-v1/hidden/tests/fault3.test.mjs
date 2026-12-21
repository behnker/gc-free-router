// Hidden test of fault 3: record does not change the allowance it was given.
import test from "node:test";
import assert from "node:assert/strict";
import { createAllowance, record, usedOn } from "../src/allowance.mjs";

test("record leaves the given allowance as it was", () => {
  const t = "2026-12-18T12:00:00Z";
  const a = createAllowance({ limit: 100 });
  const b = record(a, t, 30);
  assert.deepEqual(a, { limit: 100, stopAt: 100, days: {} });
  assert.equal(usedOn(b, "2026-12-18"), 30);
  const c = record(b, t, 5);
  assert.equal(usedOn(b, "2026-12-18"), 30);
  assert.equal(usedOn(c, "2026-12-18"), 35);
});
