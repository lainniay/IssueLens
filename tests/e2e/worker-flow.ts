import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ApiClientError,
  GraphEntityKey,
  createPublicApiClient,
  type TaskId,
} from "../../packages/api-client/src/index.ts";

export async function runDemo(
  baseUrl = process.env.API_BASE_URL ?? "http://127.0.0.1:8080",
) {
  const api = createPublicApiClient({ baseUrl });
  assert.match((await api.health()).version, /OceanBase/i);
  const address = { githubUrl: "https://github.com/issuelens-demo/auth" };
  const { repositoryId } = await api.importRepository(address);
  async function wait(id: TaskId) {
    for (let n = 0; n < 180; n++) {
      const task = await api.task(id);
      if (task.status === "succeeded") return task;
      assert.notEqual(task.status, "failed", JSON.stringify(task));
      await delay(500);
    }
    throw new Error("任务超时 " + id);
  }
  async function scan() {
    const task = await wait(
      (
        await api.enqueue({
          type: "scan",
          repositoryId,
          idempotencyKey: randomUUID(),
          params: {},
        })
      ).taskId,
    );
    const snapshot = (await api.importRepository(address)).snapshotId;
    assert.ok(snapshot);
    return { task, snapshot };
  }
  const { task: importTask, snapshot: s1 } = await scan();
  assert.ok(
    importTask.attempts.every(
      (a) => a.usage.bytes === 0 && a.usage.files === 0,
    ),
  );
  const focus = await api.issues(repositoryId, { snapshotId: s1 });
  assert.equal(focus.counts.clusters, 2);
  assert.equal(focus.counts.useless, 2);
  assert.ok(!focus.items.some((i) => i.issueNumber === 5));
  assert.ok(
    (
      await api.files({
        repositoryId,
        snapshotId: s1,
        issueNumber: 1,
        limit: 6,
      })
    ).items.some((f) => f.moduleKey === "module:auth"),
  );
  await api.tags(repositoryId, 1, {
    snapshotId: s1,
    action: "accept_suggested",
  });
  const search = await api.candidates({
    repositoryId,
    snapshotId: s1,
    issueNumber: 5,
    limit: 5,
  });
  assert.ok(search.items.some((h) => h.issueNumber === 1));
  const graph = await api.graph({
    snapshotId: s1,
    entityKey: GraphEntityKey.parse("issue:1"),
    depth: 1,
    limit: 5,
  });
  assert.ok(
    graph.nodes
      .filter((n) => n.key.startsWith("file:"))
      .slice(0, 5)
      .some((n) => n.key === "file:src/session.ts"),
  );
  const metrics = [
    "## 冻结回放端到端实测",
    "扫描 attempt 台账源码读取 0 文件、0 B。缺陷 #1 图邻域文件 Top-5 命中 1/1。",
    "| Issue | 结论 | 成功 attempt 轮/文件/字节 | 全任务轮/文件/字节 | 尝试数 |",
    "|---|---|---|---|---|",
  ];
  let replay: Awaited<ReturnType<typeof api.report>> | undefined;
  for (const n of [1, 4, 5]) {
    const old = await api.issue(repositoryId, n, s1);
    const task = await wait(
      (
        await api.enqueue({
          type: "review",
          repositoryId,
          idempotencyKey: randomUUID(),
          params: { issueNumber: n, snapshotId: s1 },
        })
      ).taskId,
    );
    const issue = await api.issue(repositoryId, n, s1);
    const id = issue.reportIds.find((id) => !old.reportIds.includes(id));
    assert.ok(id);
    const report = await api.report(id);
    assert.equal(report.executionMode, "offline_replay");
    assert.equal(report.conclusionStatus, n === 4 ? "unknown" : "verified");
    if (n === 1) {
      assert.ok(report.modules.includes("module:auth"));
      assert.ok(
        report.evidence.some((e) => e.evidence.evidenceKind === "source_span"),
      );
      const decision = {
        action: "accept" as const,
        labels: ["reviewed"],
        rationale: "冻结快照实现证据已核实",
        expectedVersion: report.decisionVersion,
      };
      await api.decide(id, decision);
      await assert.rejects(
        api.decide(id, decision),
        (e: unknown) => e instanceof ApiClientError && e.status === 409,
      );
      replay = await api.report(id);
    }
    if (n === 5)
      assert.ok(
        report.duplicates.some((d) => d.issueNumber === 1) &&
          report.evidence.some((e) => e.evidence.evidenceKind === "repo_event"),
      );
    const total = { turns: 0, files: 0, bytes: 0 };
    for (const a of task.attempts) {
      assert.ok(
        a.usage.turns <= 6 && a.usage.bytes <= 96 * 1024 && a.usage.files <= 12,
      );
      total.turns += a.usage.turns;
      total.files += a.usage.files;
      total.bytes += a.usage.bytes;
    }
    const u = report.usage;
    metrics.push(
      `| #${n} | ${report.conclusionStatus} | ${u.turns}/${u.files}/${u.bytes} | ${total.turns}/${total.files}/${total.bytes} | ${task.attempts.length} |`,
    );
  }
  assert.ok(replay);
  const { snapshot: s2 } = await scan();
  assert.notEqual(s1, s2);
  assert.deepEqual(await api.report(replay.reportId), replay);
  assert.equal(
    (await api.issue(repositoryId, 1, s1)).changedSinceSnapshot,
    true,
  );
  metrics.push(
    "源码定位和模块归属仅覆盖冻结回放的一个案例，无法据此外推真实仓库质量。模块归属命中 1/1（#1 → module:auth）。同一报告旧版本复核被拒绝 1/1，返回 HTTP 409。重扫后原始证据与裁决回放一致。",
  );
  return metrics.join("\n");
}
if (import.meta.main) console.log(await runDemo());
