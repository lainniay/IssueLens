import assert from "node:assert/strict";
import { test } from "node:test";
import { BudgetTracker } from "./budget.ts";
import { fixtureSource } from "../scan/fixture.ts";
test("最后一份读取额度只允许一次预留，按真实用量结算", async () => {
  const budget = new BudgetTracker();
  for (let n = 0; n < 11; n++) budget.reserveSourceRead(8192)?.settle(8192);
  const results = await Promise.all(
    [1, 2].map(async () => budget.reserveSourceRead(8192)),
  );
  assert.equal(results.filter(Boolean).length, 1);
  results[0]?.settle(42);
  assert.equal(budget.bytes, 11 * 8192 + 42);
});
test("采集元数据不读取源码或 CI", async () => {
  const source = fixtureSource(false);
  source.checkout = source.ci = async () => {
    assert.fail("metadata import fetched source");
  };
  const index = await source.index(new AbortController().signal);
  assert.equal(index.issues.length, 24);
});
