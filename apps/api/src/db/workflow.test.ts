import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import {
  Claim,
  IssuePage,
  FileCandidates,
  Repository,
  TaskReceipt,
  ReportId,
  EvidenceReceipt,
  Candidates,
  IssueDetail,
  SnapshotUsage,
  TaskView,
  Decision,
  Neighborhood,
} from "@issuelens/contracts";
import { z } from "zod";
import { openPool, queryRows } from "./client.ts";
import { cleanRepositoryBatch } from "../usecases/delete-repository.ts";
import { migrate } from "./migrate.ts";
import { createApp } from "../http/app.ts";

test("OceanBase 扫描接管、千条开放成员全量审查与重扫、向量对拍、引用与人工复核", async (t) => {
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
  let fixtureId: string | undefined;
  try {
    await migrate(pool);
    const repo = Repository.parse(
      await ok("repositories", {
        githubUrl: "https://github.com/test/r-" + randomUUID(),
      }),
    );
    const repositoryId = repo.repositoryId;
    fixtureId = repositoryId;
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
      { key: "file:main.ts", label: "main.ts" },
      { key: "module:first", label: "第一版模块" },
    ];
    const edges = [
      {
        from: "module:first",
        to: "file:main.ts",
        relation: "owns_file",
        origin: "inferred",
      },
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
        fileVectors: [
          {
            key: "file:main.ts",
            modelVersion: "fixture",
            embedding: vector(1),
          },
        ],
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
    await post("triage", {
      ...lease(b),
      action: "save",
      modelVersion: "fixture",
      result: {
        tags: [
          {
            issueNumber: 1000,
            labels: [
              { tagKey: "test:missing", category: "test", reason: "测试缺失" },
            ],
          },
        ],
        clusters: [
          {
            canonical: 1000,
            title: "重复反馈",
            summary: "相同根因",
            moduleKey: null,
            duplicates: [{ issueNumber: 999, reason: "同一场景" }],
          },
        ],
      },
    });
    await post("publish", { ...lease(b), ...publish, batches: 20 });
    async function finishOpenReviews(count: number) {
      for (let i = 0; i < count; i++) {
        const child = await take();
        assert.equal(child.spec.type, "review");
        await post("deliver", {
          ...lease(child),
          usage,
          executionMode: "offline_replay",
          report: {
            summary: "No source read in this integration fixture.",
            conclusionStatus: "unknown",
            modules: [],
            duplicates: [],
            gaps: [],
            citations: [],
          },
        });
      }
    }
    const indexingDone = TaskView.parse(await ok("tasks/" + scan.taskId));
    assert.equal(indexingDone.status, "reviewing");
    assert.equal(indexingDone.analysis?.total, 1000);
    assert.equal(
      (await request("repositories/" + repositoryId + "/issues")).status,
      404,
    );
    await finishOpenReviews(1000);

    const listPath = "repositories/" + repositoryId + "/issues";
    const focus = IssuePage.parse(await ok(listPath));
    assert.deepEqual(focus.counts, {
      focus: 999,
      clusters: 1,
      missing_tests: 1,
      useless: 0,
      all: 1000,
    });
    assert.equal(
      IssuePage.parse(await ok(listPath + "?view=clusters")).items[0]?.cluster
        ?.summary,
      "相同根因",
    );
    assert.equal(
      FileCandidates.parse(await ok("retrieval/files", search)).items[0]?.key,
      "file:main.ts",
    );
    await ok(listPath + "/1000/tags", {
      snapshotId: b.snapshotId,
      action: "accept_suggested",
    });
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
      nodes: [
        nodes[0]!,
        nodes[1]!,
        { key: "module:second", label: "Rescanned module" },
      ],
      edges: [
        {
          from: "module:second",
          to: "file:main.ts",
          relation: "owns_file",
          origin: "inferred",
        },
        edges[1]!,
      ],
      fileVectors: [
        { key: "file:main.ts", modelVersion: "fixture", embedding: vector(1) },
      ],
      issues: [
        {
          ...first,
          body: "changed",
          issueVersionId: randomUUID(),
          updatedAt: "2025-02-01T00:00:00.000Z",
        },
        issues[1]!,
        issues[999]!,
      ],
    });
    await post("publish", { ...lease(c), ...publish });
    await finishOpenReviews(2);
    const failure = {
      code: "provider_unavailable",
      message: "Provider unavailable",
      retryable: true,
    };
    // Only the failed child consumes additional attempts when a maintainer retries the analysis.
    let last = await take();
    for (let attempt = 1; attempt <= 3; attempt++) {
      await post("fail", { ...lease(last), usage, failure });
      if (attempt < 3) last = await take();
    }
    assert.equal(
      TaskView.parse(await ok("tasks/" + c.taskId)).status,
      "failed",
    );
    const retry =
      "repositories/" + repositoryId + "/analyses/" + c.taskId + "/retry";
    await ok(retry, {});
    await ok(retry, {});
    assert.equal(
      TaskView.parse(await ok("tasks/" + c.taskId)).analysis?.completed,
      2,
    );
    await finishOpenReviews(1);
    assert.deepEqual(
      SnapshotUsage.parse(
        await ok(
          "repositories/" +
            repositoryId +
            "/snapshots/" +
            c.snapshotId +
            "/usage",
        ),
      ),
      { reviews: 3, attempts: 6, turns: 6, files: 0, bytes: 0, tokens: 72 },
    );

    assert.equal(
      IssuePage.parse(await ok(listPath + "?view=all")).counts.all,
      3,
    );
    assert.equal((await request(listPath + "/999")).status, 404);
    const rescanned = FileCandidates.parse(
      await ok("retrieval/files", {
        ...search,
        snapshotId: c.snapshotId,
        issueNumber: 2,
      }),
    );
    assert.deepEqual(
      rescanned.items.map((f) => f.moduleKey),
      ["module:second"],
    );
    const unchanged = IssueDetail.parse(
      await ok("repositories/" + repositoryId + "/issues/1000"),
    );
    assert.equal(unchanged.tags[0]?.origin, "verified");
    assert.equal(unchanged.issue.issueVersionId, issues[999]?.issueVersionId);
    assert.equal(
      Neighborhood.parse(await ok(graph(c.snapshotId))).edges.length,
      2,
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
    const other = Repository.parse(
      await ok("repositories", {
        githubUrl: "https://github.com/test/control-" + randomUUID(),
      }),
    );
    await enqueue("scan", {});
    const inFlight = await take();
    assert.equal(
      (
        await app.request("/v1/repositories/" + repositoryId, {
          method: "DELETE",
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await app.request("/v1/repositories/" + repositoryId, {
          method: "DELETE",
        })
      ).status,
      202,
    );
    assert.equal(
      Repository.array()
        .parse(await ok("repositories"))
        .some((r) => r.repositoryId === repositoryId),
      false,
    );
    assert.equal(
      (await request("repositories", { githubUrl: repo.githubUrl })).status,
      409,
    );
    assert.equal(
      (
        await request("internal/worker/heartbeat", {
          ...lease(inFlight),
          usage,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await request("tasks", {
          repositoryId,
          type: "scan",
          idempotencyKey: randomUUID(),
          params: {},
        })
      ).status,
      404,
    );
    assert.equal((await request("reviews/" + id)).status, 404);
    assert.equal((await request("tasks/" + c.taskId)).status, 404);
    assert.equal(
      (await request("repositories/" + other.repositoryId + "/snapshots"))
        .status,
      200,
    );
  } finally {
    try {
      if (fixtureId) {
        await app.request("/v1/repositories/" + fixtureId, {
          method: "DELETE",
        });
        // Independent consumers share the durable cursor, including partially completed work.
        await cleanRepositoryBatch(pool);
        const restarted = openPool();
        try {
          let active;
          do {
            active = await Promise.all([
              cleanRepositoryBatch(restarted),
              cleanRepositoryBatch(restarted),
            ]);
          } while (active.some(Boolean));
        } finally {
          await restarted.end();
        }
        const remaining = await queryRows(
          pool,
          "SELECT id FROM repositories WHERE id=?",
          [fixtureId],
          z.object({ id: z.string() }),
        );
        assert.equal(remaining.length, 0);
      }
    } finally {
      await pool.end();
    }
  }
});
