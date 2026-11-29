import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  Claim,
  createPublicApiClient,
  createWorkerApiClient,
} from "@issuelens/api-client";
import { githubSource, type GitHubSource } from "../scan/source.ts";
import { fixtureSource } from "../scan/fixture.ts";
import { reviewTools } from "./tools.ts";
import { parseReview } from "./runner.ts";
import { BudgetTracker } from "./budget.ts";

function readTool(
  source: GitHubSource,
  budget: BudgetTracker,
  signal: AbortSignal,
) {
  const options = {
    baseUrl: "http://fixture",
    workerToken: "fixture-token",
    fetch: async () => Response.json({ evidenceId: randomUUID() }),
  };
  const job = Claim.parse({
    taskId: randomUUID(),
    attemptId: randomUUID(),
    leaseToken: randomUUID(),
    spec: {
      type: "review",
      params: { issueNumber: 1 },
      idempotencyKey: "key",
      repositoryId: randomUUID(),
    },
    snapshotId: randomUUID(),
    hasPublishedSnapshot: true,
    githubUrl: "demo",
    issueVersionId: randomUUID(),
    headSha: "1".repeat(40),
  });
  assert.ok(job);
  const read = reviewTools(
    job,
    createPublicApiClient(options),
    createWorkerApiClient(options),
    source,
    budget,
    signal,
  ).find((t) => t.name === "read_source_span");
  assert.ok(read);
  return (path: string) => read.execute("id", { path, start: 1, end: 1 });
}

test("超大 GitHub 源码读取在截断时计入实际消费的字节", async (t) => {
  const source = githubSource("https://github.com/test/repo", undefined);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(new Uint8Array(32768)),
  );
  const budget = new BudgetTracker();
  const execute = readTool(source, budget, new AbortController().signal);
  const result = await execute("huge.ts");
  assert.match(JSON.stringify(result.content), /截断|超过本次预算/);
  assert.equal(budget.bytes, 8193);
  assert.equal(budget.files, 1);
});

test("失败读取释放预扣，同路径并行和缓存命中只计一次", async () => {
  const budget = new BudgetTracker();
  const source = fixtureSource(true);
  const signal = new AbortController().signal;
  let calls = 0;
  source.read = async (path) => {
    calls++;
    if (path === "missing") return null;
    if (path === "broken") throw new Error("read failure");
    return { content: Buffer.from("abc"), consumedBytes: 3 };
  };
  const execute = readTool(source, budget, signal);
  await execute("missing");
  await assert.rejects(execute("broken"), /read failure/);
  assert.equal(budget.files, 0);
  assert.equal(budget.bytes, 0);
  budget.turns = 5;
  await Promise.all([execute("ok"), execute("ok")]);
  await execute("ok");
  assert.equal(calls, 3);
  assert.equal(budget.files, 1);
  assert.equal(budget.bytes, 3);
  budget.turns = 6;
  await execute("other");
  assert.equal(calls, 3);
  assert.equal(
    (await source.ci("1".repeat(40), signal))?.headSha,
    "1".repeat(40),
  );
});

test("模型边界接受纯 JSON 和完整围栏，拒绝夹杂文字或非法引用", () => {
  const report = {
    summary: "缺少证据",
    modules: [],
    duplicates: [],
    gaps: [],
    citations: [],
    conclusionStatus: "unknown",
  };
  const json = JSON.stringify(report);
  assert.deepEqual(parseReview(json), report);
  assert.deepEqual(parseReview(["```json", json, "```"].join("\n")), report);
  assert.throws(() => parseReview("草稿 " + json));
  assert.throws(() =>
    parseReview(JSON.stringify({ ...report, citations: [{ line: 1 }] })),
  );
});
