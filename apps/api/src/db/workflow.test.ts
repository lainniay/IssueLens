import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import {
  Claim,
  Repository,
  TaskReceipt,
  ReportId,
  EvidenceReceipt,
  Candidates,
  IssueDetail,
  TaskView,
  Decision,
  Neighborhood,
} from "@issuelens/contracts";
import { z } from "zod";
import { openPool, queryRows } from "./client.ts";
import { migrate } from "./migrate.ts";
import { createApp } from "../http/app.ts";

test("OceanBase 扫描接管、千条成员继承、向量对拍、引用与人工复核", async (t) => {
  assert.equal(process.env.OB_DATABASE, "issuelens_test");
  const pool = openPool(),
    token = "fixture-worker-token",
    app = createApp(pool, token);
  const request = (path: string, body?: object) =>
    app.request(
      "/v1/" + path,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + token,
            },
            body: JSON.stringify(body),
          },
    );
  async function ok(path: string, body?: object) {
    const response = await request(path, body);
    const data: unknown = await response.json();
    assert.ok(response.ok, path + " " + JSON.stringify(data));
    return data;
  }
  const post = (path: string, body: object) =>
    ok("internal/worker/" + path, body);
  try {
    await migrate(pool);
    const repo = Repository.parse(
      await ok("repositories", {
        githubUrl: "https://github.com/test/r-" + randomUUID(),
      }),
    );
    const repositoryId = repo.repositoryId;
    const enqueue = (type: "scan" | "review", params: object) =>
      ok("tasks", { repositoryId, idempotencyKey: randomUUID(), type, params });
    const take = async () => {
      const item = Claim.parse(await post("claim", { workerId: "fixture" }));
      assert.ok(item);
      return item;
    };
    const scan = TaskReceipt.parse(await enqueue("scan", {}));
    assert.equal(
      (
        await request("tasks", {
          repositoryId,
          idempotencyKey: randomUUID(),
          type: "scan",
          params: {},
        })
      ).status,
      409,
    );
    const a = await take();
    assert.equal(a.taskId, scan.taskId);
    const usage = { turns: 1, files: 0, bytes: 0, tokens: 12 };
    const delta = {
      batch: 1,
      issues: [],
      deletedIssues: [],
      nodes: [],
      edges: [],
      deletedNodes: [],
      deletedEdges: [],
      vectors: [],
    };
    const lease = (c: NonNullable<typeof a>) => ({
      taskId: c.taskId,
      attemptId: c.attemptId,
      leaseToken: c.leaseToken,
    });
    await post("delta", { ...lease(a), ...delta });
    await pool.execute(
      "UPDATE task_attempts SET lease_expires_at=NOW(3) WHERE id=?",
      [a.attemptId],
    );
    const b = await take();
    assert.notEqual(a.snapshotId, b.snapshotId);
    const sha = "1".repeat(40),
      publish = { headSha: sha, batches: 1, cursor: "v1", coverageGaps: [] };
    const evidence = {
      evidenceKind: "repo_event",
      digestHash: "a".repeat(64),
      ref: { eventType: "issue", issueVersionId: randomUUID() },
    };
    const report = {
      summary: "found",
      conclusionStatus: "verified",
      modules: [],
      duplicates: [],
      gaps: [],
      citations: [],
    };
    for (const [path, body] of Object.entries({
      heartbeat: { usage },
      delta,
      publish,
      evidence: { evidence },
      deliver: { usage, executionMode: "offline_replay", report },
    })) {
      assert.equal(
        (await request("internal/worker/" + path, { ...lease(a), ...body }))
          .status,
        409,
        path,
      );
    }
    const vector = (n: number) =>
      Array.from({ length: 1024 }, (_, j) =>
        j === 0 ? 1 : j === 1 ? n / 1000 : 0,
      );
    const issues = Array.from({ length: 1000 }, (_, index) => ({
      issueNumber: index + 1,
      issueVersionId: randomUUID(),
      title: "Issue " + index,
      body: "fixture",
      labels: [],
      createdAt: "2025-01-01T08:00:00+08:00",
      updatedAt: "2025-01-01T00:00:00Z",
    }));
    const nodes = [
      { key: "issue:1", label: "one" },
      { key: "file:main.ts", label: "main" },
    ];
    const edges = [
      {
        from: "issue:1",
        to: "file:main.ts",
        relation: "references",
        origin: "explicit",
      },
    ];
    for (let offset = 0; offset < 1000; offset += 50) {
      const group = issues.slice(offset, offset + 50);
      await post("delta", {
        ...lease(b),
        ...delta,
        batch: offset / 50 + 1,
        issues: group,
        nodes,
        edges,
        vectors: group.map((i) => ({
          issueVersionId: i.issueVersionId,
          modelVersion: "fixture",
          embedding: vector(i.issueNumber),
        })),
      });
    }
    const search = {
      repositoryId,
      issueNumber: 1,
      snapshotId: b.snapshotId,
      limit: 5,
    };
    assert.equal(
      (
        await request(
          "repositories/" + repositoryId + "/issues?snapshotId=" + b.snapshotId,
        )
      ).status,
      404,
    );
    assert.equal((await request("retrieval/candidates", search)).status, 404);
    const graph = (id: string) =>
      "graph/neighborhood?snapshotId=" +
      id +
      "&entityKey=issue:1&depth=2&limit=5";
    assert.equal((await request(graph(b.snapshotId))).status, 404);
    await post("publish", { ...lease(b), ...publish, batches: 20 });
    const exact = Candidates.parse(
      await ok("retrieval/candidates", { ...search, mode: "exact" }),
    );
    const hnsw = Candidates.parse(await ok("retrieval/candidates", search));
    assert.equal(exact.items.length, 5);
    assert.equal(hnsw.items.length, 5);
    assert.ok(
      hnsw.items.some((hit) =>
        exact.items.some(
          (other) => hit.issueVersionId === other.issueVersionId,
        ),
      ),
    );
    await enqueue("review", { issueNumber: 1 });
    const reviewA = await take();
    const reference = {
      ...evidence,
      ref: { eventType: "issue", issueVersionId: issues[0]?.issueVersionId },
    };
    const obsolete = EvidenceReceipt.parse(
      await post("evidence", { ...lease(reviewA), evidence: reference }),
    );
    await pool.execute(
      "UPDATE task_attempts SET lease_expires_at=NOW(3) WHERE id=?",
      [reviewA.attemptId],
    );
    const review = await take(),
      base = { ...lease(review), usage, executionMode: "offline_replay" };
    for (const id of [obsolete.evidenceId, randomUUID()])
      assert.equal(
        (
          await request("internal/worker/deliver", {
            ...base,
            report: {
              ...report,
              citations: [{ evidenceId: id, evidenceKind: "repo_event" }],
            },
          })
        ).status,
        422,
      );
    const sourceSpan = {
      evidenceKind: "source_span",
      digestHash: createHash("sha256").update("test").digest("hex"),
      commitSha: sha,
      blobSha: sha,
      path: "main.ts",
      startLine: 1,
      endLine: 1,
      snippet: "test",
    };
    await t.test(
      "新 verified 报告拒绝零引用，内联片段拒绝摘要不符",
      async () => {
        for (const [path, body] of [
          ["deliver", { ...base, report }],
          [
            "evidence",
            {
              ...lease(review),
              evidence: { ...sourceSpan, snippet: "changed" },
            },
          ],
        ] as const) {
          const response = await request("internal/worker/" + path, body);
          assert.equal(response.status, 422);
          assert.equal((await response.json()).code, "EvidenceInvalid");
        }
      },
    );
    const span = EvidenceReceipt.parse(
      await post("evidence", { ...lease(review), evidence: sourceSpan }),
    );
    assert.equal(
      (
        await request("internal/worker/deliver", {
          ...base,
          report: {
            ...report,
            citations: [
              {
                ...span,
                evidenceKind: "source_span",
                citedStartLine: 1,
                citedEndLine: 2,
              },
            ],
          },
        })
      ).status,
      422,
    );
    const ev = EvidenceReceipt.parse(
      await post("evidence", { ...lease(review), evidence: reference }),
    );
    const delivery = {
      ...base,
      report: { ...report, citations: [{ ...ev, evidenceKind: "repo_event" }] },
    };
    const id = ReportId.parse(await post("deliver", delivery));
    assert.equal(await post("deliver", delivery), id);
    const decision = {
      action: "accept",
      rationale: "matches",
      expectedVersion: 0,
      labels: [],
    };
    const responses = await Promise.all([
      request("reviews/" + id + "/decisions", decision),
      request("reviews/" + id + "/decisions", decision),
    ]);
    assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
    for (const res of responses)
      if (res.ok) assert.equal(Decision.parse(await res.json()).version, 1);
    const saved = await ok("reviews/" + id);
    await enqueue("scan", {});
    const c = await take();
    const first = issues[0];
    assert.ok(first);
    await post("delta", {
      ...lease(c),
      ...delta,
      issues: [
        {
          ...first,
          body: "changed",
          issueVersionId: randomUUID(),
          updatedAt: "2025-02-01T00:00:00.000Z",
        },
      ],
    });
    await post("publish", { ...lease(c), ...publish });
    const unchanged = IssueDetail.parse(
      await ok("repositories/" + repositoryId + "/issues/1000"),
    );
    assert.equal(unchanged.issue.issueVersionId, issues[999]?.issueVersionId);
    assert.equal(
      Neighborhood.parse(await ok(graph(c.snapshotId))).edges.length,
      1,
    );
    assert.deepEqual(await ok("reviews/" + id), saved);
    assert.equal(
      TaskView.parse(await ok("tasks/" + c.taskId)).status,
      "succeeded",
    );
    await t.test("scan 终态失败时关闭本次草稿并保留已发布指针", async () => {
      await enqueue("scan", {});
      const failed = await take();
      assert.equal(failed.hasPublishedSnapshot, true);
      await post("delta", { ...lease(failed), ...delta });
      await post("fail", {
        ...lease(failed),
        usage,
        failure: {
          code: "invalid_source",
          message: "无法采集",
          retryable: false,
        },
      });
      assert.equal(
        TaskView.parse(await ok("tasks/" + failed.taskId)).status,
        "failed",
      );
      const rows = await queryRows(
        pool,
        "SELECT status FROM snapshots WHERE attempt_id=?",
        [failed.attemptId],
        z.object({ status: z.string() }),
      );
      assert.deepEqual(rows, [{ status: "aborted" }]);
      const current = Repository.parse(
        await ok("repositories", { githubUrl: repo.githubUrl }),
      );
      assert.equal(current.snapshotId, c.snapshotId);
    });
  } finally {
    await pool.end();
  }
});
