import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiClientError } from "@issuelens/api-client";
import { conclusionLabel, decisionConflict, updateDecision } from "./state.ts";
import { LatestRequest } from "../../app/request.ts";
test("409 保留等待期间的新草稿，过期请求无法回写", async () => {
  const e = new ApiClientError(409, {
    code: "Conflict",
    message: "changed",
    conflict: { currentVersion: 2, latestDecision: null },
  });
  let form = { draft: "提交时的内容", version: 1, latestDecision: null };
  const conflict = decisionConflict(e);
  assert.ok(conflict);
  const response = Promise.resolve().then(() =>
    updateDecision(form, conflict.currentVersion, conflict.latestDecision),
  );
  form = { ...form, draft: "等待期间已编辑" };
  assert.deepEqual(await response, { ...form, version: 2 });
  const slot = new LatestRequest();
  const first = slot.begin("repo/A");
  const second = slot.begin("repo/B");
  const third = slot.begin("repo/A");
  assert.deepEqual([first(), second(), third()], [false, false, true]);
  slot.invalidate();
  assert.equal(third(), false);
});
test("未知历史状态展示原值", () =>
  assert.equal(conclusionLabel("archived"), "archived · 待复核"));
