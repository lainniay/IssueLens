import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EvidenceId } from "@issuelens/api-client";
import { parseReview } from "./runner.ts";
test("模型边界接受纯 JSON 和完整围栏，拒绝夹杂文字或非法引用", () => {
  const report = {
    summary: "缺少证据",
    modules: [],
    duplicates: [],
    gaps: [],
    citations: [],
    conclusionStatus: "unknown",
  };
  const modelLabels = [
    { tagKey: "test:missing", reason: "No matching test." },
    { tagKey: "invalid", reason: "Outside vocabulary." },
  ];
  assert.deepEqual(
    parseReview(JSON.stringify({ ...report, suggestedLabels: modelLabels }))
      .suggestedLabels,
    [{ tagKey: "test:missing", reason: "No matching test.", category: "test" }],
  );
  const json = JSON.stringify(report);
  assert.deepEqual(parseReview(json), report);
  const citation = {
    evidenceId: EvidenceId.parse(randomUUID()),
    evidenceKind: "source_span" as const,
    citedStartLine: 3,
    citedEndLine: 5,
  };
  const answer = JSON.stringify({ ...report, citations: ["E1"] });
  assert.throws(() => parseReview(answer), /Unregistered/);
  assert.deepEqual(parseReview(answer, new Map([["E1", citation]])).citations, [
    citation,
  ]);
  assert.deepEqual(parseReview(["```json", json, "```"].join("\n")), report);
  assert.throws(() => parseReview("草稿 " + json));
  assert.throws(() =>
    parseReview(JSON.stringify({ ...report, citations: [{ line: 1 }] })),
  );
});
