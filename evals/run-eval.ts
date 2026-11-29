import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { runDemo } from "../tests/e2e/worker-flow.ts";
import { execFileSync } from "node:child_process";
import dataset from "./dataset/issue-pairs.json" with { type: "json" };
import { openPool } from "../apps/api/src/db/client.ts";
import { migrate } from "../apps/api/src/db/migrate.ts";
import { createApp } from "../apps/api/src/http/app.ts";
import {
  createPublicApiClient,
  createWorkerApiClient,
} from "../packages/api-client/src/index.ts";
import { offlineEmbedding } from "../apps/worker/src/indexing/embedding.ts";
import { versionId } from "../apps/worker/src/scan/source.ts";

assert.equal(
  process.env.OB_DATABASE,
  "issuelens_test",
  "评测必须使用独立测试库",
);
const pool = openPool();
const token = "offline-evaluation-worker";
const app = createApp(pool, token);
const options = {
  baseUrl: "http://eval.local",
  fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
    app.request(new Request(input, init)),
};
const api = createPublicApiClient(options),
  worker = createWorkerApiClient({ ...options, workerToken: token });
const stamp = createHash("sha256")
  .update(JSON.stringify(dataset))
  .digest("hex")
  .slice(0, 12);
const recall = {
  keyword: [] as number[],
  exact: [] as number[],
  raw: [] as number[],
};
const latency = {
  keyword: [] as number[],
  exact: [] as number[],
  hnsw: [] as number[],
};
const overlaps: number[] = [],
  snapshots: string[] = [];
let fallbacks = 0,
  plan = "",
  shortPools = 0;
const average = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const pct = (v: number) => (v * 100).toFixed(1) + "%";
const p95 = (xs: number[]) =>
  xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]?.toFixed(2);
const words = (s: string) =>
  new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
try {
  await migrate(pool);
  for (const name of new Set(dataset.issues.map((i) => i.repository))) {
    const source = dataset.issues.filter((i) => i.repository === name);
    const imported = await api.importRepository({
      githubUrl:
        "https://github.com/issuelens-eval/" +
        name.replace("/", "-") +
        "-" +
        stamp,
    });
    const { repositoryId } = imported;
    let snapshotId = imported.snapshotId;
    if (!snapshotId) {
      const task = await api.enqueue({
        type: "scan",
        params: {},
        repositoryId,
        idempotencyKey: stamp,
      });
      const claim = await worker.claimTask("evaluation");
      assert.equal(claim?.taskId, task.taskId);
      assert.ok(claim);
      const issues = source.map((i) => {
        const row = {
          issueNumber: i.number,
          title: i.title,
          body: "",
          labels: [],
          createdAt: i.created,
          updatedAt: i.created,
        };
        return { ...row, issueVersionId: versionId(name, row) };
      });
      const vectors = await Promise.all(
        issues.map(async (i) => ({
          issueVersionId: i.issueVersionId,
          embedding: await offlineEmbedding.embed(
            i.title,
            new AbortController().signal,
          ),
          modelVersion: offlineEmbedding.version,
        })),
      );
      await worker.submitDelta({
        ...claim,
        batch: 1,
        issues,
        vectors,
        nodes: [],
        edges: [],
        deletedEdges: [],
        deletedIssues: [],
        deletedNodes: [],
      });
      await worker.publish({
        ...claim,
        batches: 1,
        headSha: "0".repeat(40),
        coverageGaps: [],
        cursor: stamp,
      });
      snapshotId = claim.snapshotId;
    }
    snapshots.push(snapshotId);
    const pairs = dataset.pairs.filter((p) => p.repository === name);
    for (const issueNumber of new Set(pairs.map((p) => p.query))) {
      const issue = source.find((i) => i.number === issueNumber);
      assert.ok(issue);
      const gold = new Set(
        pairs.filter((p) => p.query === issueNumber).map((p) => p.target),
      );
      const score = (ids: number[]) =>
        ids.filter((id) => gold.has(id)).length / gold.size;
      const start = performance.now();
      const terms = words(issue.title);
      const visible = source.filter((i) => i.created < issue.created);
      if (visible.length <= 5) shortPools++;
      const ranked = visible
        .map((i) => ({
          n: i.number,
          score: [...words(i.title)].filter((w) => terms.has(w)).length,
        }))
        .sort((a, b) => b.score - a.score || a.n - b.n);
      recall.keyword.push(score(ranked.slice(0, 5).map((i) => i.n)));
      latency.keyword.push(performance.now() - start);
      const query = {
        repositoryId,
        snapshotId,
        issueNumber,
        createdBefore: issue.created,
        limit: 5,
      };
      const since = performance.now();
      const exact = await api.candidates({ ...query, mode: "exact" });
      latency.exact.push(performance.now() - since);
      const next = performance.now();
      const ann = await api.candidates({ ...query, mode: "hnsw" });
      latency.hnsw.push(performance.now() - next);
      for (const hit of [...exact.items, ...ann.raw])
        assert.ok(visible.some((i) => i.number === hit.issueNumber));
      recall.exact.push(score(exact.items.map((h) => h.issueNumber)));
      recall.raw.push(score(ann.raw.map((h) => h.issueNumber)));
      overlaps.push(
        ann.raw.filter((h) =>
          exact.items.some((e) => e.issueNumber === h.issueNumber),
        ).length / exact.items.length,
      );
      if (ann.usedFallback) fallbacks++;
      if (!plan) {
        const vector = JSON.stringify(
          await offlineEmbedding.embed(
            issue.title,
            new AbortController().signal,
          ),
        );
        const [rows] = await pool.query(
          "EXPLAIN SELECT issue_version_id,cosine_distance(embedding,?) AS distance FROM issue_embeddings WHERE repository_id=? AND model_version=? ORDER BY cosine_distance(embedding,?) APPROXIMATE LIMIT 20",
          [vector, repositoryId, offlineEmbedding.version, vector],
        );
        assert.ok(Array.isArray(rows));
        plan =
          rows
            .map((row) => {
              assert.ok("Query Plan" in row);
              return String(row["Query Plan"]);
            })
            .join("\n")
            .split("Outputs & filters")[0] ?? "";
      }
    }
  }
  execFileSync(
    process.execPath,
    ["--test", "apps/api/src/db/workflow.test.ts"],
    { stdio: "inherit" },
  );
  const operational =
    (await runDemo()) +
    "\n\n真实数据库集成用例中，跨 attempt、伪造 ID、越界行号三种非法报告全部返回 HTTP 422（3/3）。";
  const report = [
    "# IssueLens 实测",
    new Date().toISOString(),
    `开源样本含 ${dataset.issues.length} 条创建时标题，${dataset.pairs.length} 对上游标注，${overlaps.length} 个有历史真值的查询。候选限同仓、早于查询创建时刻。样本仅覆盖收录的重复关系，${shortPools} 个查询的候选数不超过 5。`,
    "| 方法 | Duplicate Recall@5（宏平均） | P95 ms |",
    "| --- | ---: | ---: |",
    `| 关键词交集 | ${pct(average(recall.keyword))} | ${p95(latency.keyword)} |`,
    `| OceanBase 精确向量 | ${pct(average(recall.exact))} | ${p95(latency.exact)} |`,
    `| OceanBase HNSW 原始结果 | ${pct(average(recall.raw))} | ${p95(latency.hnsw)} |`,
    `回退前 HNSW–Exact Overlap@5 为 ${pct(average(overlaps))}，触发精确回退 ${fallbacks} 次。HNSW 过采样 4 倍。数据库耗时含本地 Hono 路由和可见性过滤，HNSW 耗时含必要回退。关键词基线在内存计时。默认缓存，未清空数据库缓存。`,
    "模型 " +
      offlineEmbedding.version +
      "，1024 维。快照 " +
      snapshots.join("、"),
    "\n业务检索 SQL 的 EXPLAIN\n\n```text\n" + plan + "\n```",
    operational,
  ]
    .join("\n\n")
    .replaceAll("|\n\n|", "|\n|");
  await writeFile(
    new URL("./latest-report.md", import.meta.url),
    report + "\n",
  );
  console.log(
    "已归档查询",
    overlaps.length,
    "原始重合率",
    pct(average(overlaps)),
  );
} finally {
  await pool.end();
}
