import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ReportSummary,
  Decision,
  DecisionId,
  EvidenceId,
  EvidenceRecordSchema,
  ExecutionMode,
  IssueVersionId,
  ReportId,
  ReviewOutput,
  AttemptUsageSchema,
  type DecisionInput,
  type Deliver,
  type RegisterEvidence,
  type Infer,
  type RepositoryId,
  SnapshotId,
  type AttemptId,
  type TaskId,
} from "@issuelens/contracts";
import { queryRows, execAffecting, type DbExecutor } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
export async function recordEvidence(
  db: DbExecutor,
  repo: RepositoryId,
  snap: SnapshotId,
  i: Infer<typeof RegisterEvidence>,
) {
  const id = EvidenceId.parse(randomUUID()),
    ev = i.evidence;
  await execAffecting(
    db,
    "INSERT INTO task_evidence_reads(id,repository_id,snapshot_id,attempt_id,evidence_kind,payload,start_line,end_line) VALUES(?,?,?,?,?,?,?,?)",
    [
      id,
      repo,
      snap,
      i.attemptId,
      ev.evidenceKind,
      JSON.stringify(ev),
      ev.evidenceKind === "source_span" ? ev.startLine : null,
      ev.evidenceKind === "source_span" ? ev.endLine : null,
    ],
  );
  return { evidenceId: id };
}
const evidenceSql =
  "SELECT id AS evidenceId,repository_id AS repositoryId,snapshot_id AS snapshotId,attempt_id AS attemptId,payload AS evidence FROM task_evidence_reads";
export async function original(
  db: DbExecutor,
  task: TaskId,
  attempt: AttemptId,
) {
  const [row] = await queryRows(
    db,
    "SELECT id FROM review_reports WHERE task_id=? AND attempt_id=?",
    [task, attempt],
    z.object({ id: ReportId }),
  );
  return row?.id;
}
export async function saveReport(
  db: DbExecutor,
  snap: SnapshotId,
  issue: IssueVersionId,
  i: Infer<typeof Deliver>,
) {
  const id = ReportId.parse(randomUUID());
  await execAffecting(
    db,
    "INSERT INTO review_reports(id,task_id,attempt_id,issue_version_id,snapshot_id,conclusion_status,execution_mode,report_payload_json,budget_usage_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,NOW(3))",
    [
      id,
      i.taskId,
      i.attemptId,
      issue,
      snap,
      i.report.conclusionStatus,
      i.executionMode,
      JSON.stringify(i.report),
      JSON.stringify(i.usage),
    ],
  );
  for (const [index, cite] of i.report.citations.entries()) {
    const [row] = await queryRows(
      db,
      evidenceSql + " WHERE id=? AND attempt_id=? AND snapshot_id=?",
      [cite.evidenceId, i.attemptId, snap],
      EvidenceRecordSchema,
    );
    if (!row || row.evidence.evidenceKind !== cite.evidenceKind)
      throw new DomainError(
        "EvidenceInvalid",
        "Evidence belongs to another attempt or has a different kind",
      );
    const start =
        cite.evidenceKind === "source_span" ? cite.citedStartLine : undefined,
      end = cite.evidenceKind === "source_span" ? cite.citedEndLine : undefined;
    if (
      row.evidence.evidenceKind === "source_span" &&
      start !== undefined &&
      end !== undefined &&
      (start < row.evidence.startLine || end > row.evidence.endLine)
    )
      throw new DomainError(
        "EvidenceInvalid",
        "Cited lines exceed the recorded span",
      );
    await execAffecting(
      db,
      "INSERT INTO review_evidences(report_id,citation_no,evidence_id,cited_start_line,cited_end_line) VALUES(?,?,?,?,?)",
      [id, index, cite.evidenceId, start ?? null, end ?? null],
    );
  }
  return id;
}
export async function latestDecision(db: DbExecutor, id: ReportId) {
  const [row] = await queryRows(
    db,
    "SELECT payload FROM review_decisions WHERE report_id=? ORDER BY version_seq DESC LIMIT 1",
    [id],
    z.object({ payload: Decision }),
  );
  return row?.payload ?? null;
}
export async function decide(
  db: DbExecutor,
  id: ReportId,
  input: Infer<typeof DecisionInput>,
  reviewer: string,
) {
  const available = await queryRows(
    db,
    "SELECT r.id FROM review_reports r JOIN available_snapshots s ON s.id=r.snapshot_id WHERE r.id=? FOR UPDATE",
    [id],
    z.object({ id: ReportId }),
  );
  if (!available.length) throw new DomainError("NotFound", "Report not found");
  const hits = await execAffecting(
    db,
    "UPDATE review_reports SET decision_version=decision_version+1 WHERE id=? AND decision_version=?",
    [id, input.expectedVersion],
  );
  if (hits === 0) {
    const [r] = await queryRows(
      db,
      "SELECT decision_version FROM review_reports WHERE id=?",
      [id],
      z.object({ decision_version: z.number() }),
    );
    if (!r) throw new DomainError("NotFound", "Report not found");
    throw new DomainError("Conflict", "Decision version changed", {
      currentVersion: r.decision_version,
      latestDecision: await latestDecision(db, id),
    });
  }
  const decision = {
    ...input,
    decisionId: DecisionId.parse(randomUUID()),
    version: input.expectedVersion + 1,
  };
  await execAffecting(
    db,
    "INSERT INTO review_decisions(id,report_id,version_seq,reviewer_identity,payload) VALUES(?,?,?,?,?)",
    [
      decision.decisionId,
      id,
      decision.version,
      reviewer,
      JSON.stringify(decision),
    ],
  );
  return decision;
}
export async function readReport(db: DbExecutor, id: ReportId) {
  const [r] = await queryRows(
    db,
    "SELECT r.decision_version,r.report_payload_json,r.execution_mode,r.budget_usage_json,r.snapshot_id,d.payload AS latestDecision FROM review_reports r JOIN available_snapshots s ON s.id=r.snapshot_id LEFT JOIN review_decisions d ON d.report_id=r.id AND d.version_seq=r.decision_version WHERE r.id=?",
    [id],
    z.object({
      latestDecision: Decision.nullable(),
      decision_version: z.number(),
      report_payload_json: ReviewOutput.extend({
        conclusionStatus: z.string(),
      }),
      execution_mode: ExecutionMode,
      budget_usage_json: AttemptUsageSchema,
      snapshot_id: SnapshotId,
    }),
  );
  if (!r) throw new DomainError("NotFound", "Report not found");
  const evidence = await queryRows(
    db,
    evidenceSql +
      " WHERE id IN (SELECT evidence_id FROM review_evidences WHERE report_id=?)",
    [id],
    EvidenceRecordSchema,
  );
  return {
    ...r.report_payload_json,
    reportId: id,
    snapshotId: r.snapshot_id,
    decisionVersion: r.decision_version,
    executionMode: r.execution_mode,
    usage: r.budget_usage_json,
    evidence,
    latestDecision: r.latestDecision,
  };
}
export async function reportsForVersions(
  db: DbExecutor,
  ids: IssueVersionId[],
  snap: SnapshotId,
) {
  if (!ids.length) return [];
  return await queryRows(
    db,
    `SELECT id AS reportId,conclusion_status AS conclusionStatus,decision_version AS decisionVersion,created_at AS createdAt FROM review_reports WHERE issue_version_id IN (${ids.map(() => "?").join(",")}) AND (snapshot_id=? OR snapshot_id IN (SELECT id FROM published_snapshots)) ORDER BY (snapshot_id=?) DESC,created_at DESC,id`,
    [...ids, snap, snap],
    ReportSummary,
  );
}

export const reviewCleanup = [
  "DELETE FROM review_decisions WHERE report_id IN (SELECT id FROM review_reports WHERE snapshot_id=?)",
  "DELETE FROM review_evidences WHERE report_id IN (SELECT id FROM review_reports WHERE snapshot_id=?)",
  "DELETE FROM review_reports WHERE snapshot_id=?",
  "DELETE FROM task_evidence_reads WHERE snapshot_id=?",
] as const;

export async function savedSnippet(
  db: DbExecutor,
  snap: SnapshotId,
  path: string,
) {
  const [r] = await queryRows(
    db,
    "SELECT JSON_UNQUOTE(JSON_EXTRACT(payload,'$.snippet')) AS snippet FROM task_evidence_reads WHERE snapshot_id=? AND evidence_kind='source_span' AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.path'))=? AND start_line=1 AND JSON_EXTRACT(payload,'$.snippet') IS NOT NULL ORDER BY end_line DESC LIMIT 1",
    [snap, path],
    z.object({ snippet: z.string() }),
  );
  return r?.snippet;
}

export async function citedPaths(db: DbExecutor, report: ReportId) {
  return (
    await queryRows(
      db,
      "SELECT DISTINCT JSON_UNQUOTE(JSON_EXTRACT(e.payload,'$.path')) AS path FROM task_evidence_reads e JOIN review_evidences c ON c.evidence_id=e.id WHERE c.report_id=? AND e.evidence_kind='source_span'",
      [report],
      z.object({ path: z.string() }),
    )
  ).map((r) => r.path);
}
