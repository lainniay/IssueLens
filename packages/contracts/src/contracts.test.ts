import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EvidenceInput, ReportCitationSchema, ReviewView } from "./index.ts";
test("事件证据无需源码区间，引用拒绝多余行号", () => {
  assert.ok(
    EvidenceInput.safeParse({
      evidenceKind: "repo_event",
      ref: { eventType: "issue", issueVersionId: randomUUID() },
      digestHash: "a".repeat(64),
    }).success,
  );
  assert.equal(
    ReportCitationSchema.safeParse({
      evidenceKind: "repo_event",
      evidenceId: randomUUID(),
      citedEndLine: 2,
    }).success,
    false,
  );
});
test("历史报告保留未知结论并允许缺少执行模式", () => {
  const report = ReviewView.parse({
    summary: "",
    conclusionStatus: "future",
    reportId: randomUUID(),
    modules: [],
    duplicates: [],
    gaps: [],
    citations: [],
    decisionVersion: 0,
    latestDecision: null,
    evidence: [],
    usage: { turns: 1, files: 0, bytes: 0, tokens: null },
  });
  assert.equal(report.conclusionStatus, "future");
  assert.equal(report.executionMode, undefined);
});
