import { z } from "zod";
import { queryRows, type DbExecutor } from "../../db/client.ts";
export async function queueCount(db: DbExecutor) {
  const rows = await queryRows(
    db,
    "SELECT COUNT(*) AS total FROM tasks WHERE status='queued'",
    [],
    z.object({ total: z.coerce.number().int() }),
  );
  return rows.reduce((sum, row) => sum + row.total, 0);
}

import { randomUUID } from "node:crypto";
import {
  RepositoryId,
  SnapshotUsage,
  AttemptId,
  AttemptUsageSchema,
  AttemptFailureSchema,
  IssueVersionId,
  LeaseToken,
  TaskId,
  TaskSpec,
  TaskView,
  type SnapshotId,
  AnalysisStage,
  type Infer,
  type Lease,
  maxAttempts,
} from "@issuelens/contracts";
import { createHash } from "node:crypto";
import { insertRows, execAffecting } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
const taskRow = z.object({
  id: TaskId,
  spec: TaskSpec,
  analysis_parent: TaskId.nullable(),
  status: z.enum(["queued", "leased", "failed", "succeeded"]),
  attempt_count: z.number(),
  max_attempts: z.number(),
  frozen_issue_version_id: IssueVersionId.nullable(),
});
export async function taskByKey(db: DbExecutor, spec: TaskSpec, hash: string) {
  const [old] = await queryRows(
    db,
    "SELECT id,payload_hash FROM tasks WHERE repository_id=? AND idempotency_key=?",
    [spec.repositoryId, spec.idempotencyKey],
    z.object({ id: TaskId, payload_hash: z.string() }),
  );
  if (old && old.payload_hash !== hash)
    throw new DomainError(
      "Conflict",
      "Idempotency key already used with different parameters",
      {
        idempotencyKey: spec.idempotencyKey,
      },
    );
  return old?.id;
}
async function activeAnalysis(db: DbExecutor, repo: RepositoryId) {
  const [active] = await queryRows(
    db,
    "SELECT id FROM tasks WHERE repository_id=? AND JSON_UNQUOTE(JSON_EXTRACT(spec,'$.type'))='scan' AND status IN ('queued','leased','reviewing') LIMIT 1",
    [repo],
    z.object({ id: TaskId }),
  );
  return active;
}
export async function enqueueTaskTx(
  db: DbExecutor,
  spec: TaskSpec,
  hash: string,
  frozen: IssueVersionId | null,
) {
  if (spec.type === "scan") {
    const active = await activeAnalysis(db, spec.repositoryId);
    if (active)
      throw new DomainError("Conflict", "Analysis already in progress", {
        activeTaskId: active.id,
      });
  }
  const id = TaskId.parse(randomUUID());
  await execAffecting(
    db,
    "INSERT INTO tasks(id,repository_id,idempotency_key,payload_hash,spec,frozen_issue_version_id,status) VALUES(?,?,?,?,?,?,'queued')",
    [
      id,
      spec.repositoryId,
      spec.idempotencyKey,
      hash,
      JSON.stringify(spec),
      frozen,
    ],
  );
  return id;
}
export async function claimTaskTx(
  db: DbExecutor,
  owner: string,
  type?: "scan" | "review",
) {
  const [task] = await queryRows(
    db,
    `SELECT t.* FROM tasks t JOIN available_repositories r ON r.id=t.repository_id WHERE (? IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(t.spec,'$.type'))=?) AND (status='queued' OR (status='leased' AND EXISTS (SELECT 1 FROM task_attempts a WHERE a.task_id=t.id AND a.attempt_no=t.attempt_count AND a.lease_expires_at<=NOW(3)))) ORDER BY t.id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [type ?? null, type ?? null],
    taskRow,
  );
  if (!task) return null;
  const [previous] = await queryRows(
    db,
    "SELECT id FROM task_attempts WHERE task_id=? AND attempt_no=?",
    [task.id, task.attempt_count],
    z.object({ id: AttemptId }),
  );
  if (previous)
    await execAffecting(
      db,
      "UPDATE task_attempts SET status='failed',retryable=1,error_code='lease_expired' WHERE id=? AND status='leased'",
      [previous.id],
    );
  if (task.attempt_count >= task.max_attempts) {
    await execAffecting(db, "UPDATE tasks SET status='failed' WHERE id=?", [
      task.id,
    ]);
    return { expired: true as const, task, previous: previous?.id };
  }
  const attemptId = AttemptId.parse(randomUUID()),
    leaseToken = LeaseToken.parse(randomUUID());
  await execAffecting(
    db,
    "UPDATE tasks SET status='leased',stage_done=0,stage_total=0,analysis_stage=IF(JSON_UNQUOTE(JSON_EXTRACT(spec,'$.type'))='scan',1,NULL),attempt_count=attempt_count+1 WHERE id=?",
    [task.id],
  );
  await execAffecting(
    db,
    "INSERT INTO task_attempts(id,task_id,attempt_no,lease_token,lease_owner,lease_expires_at,status,usage_json) VALUES(?,?,?,?,?,DATE_ADD(NOW(3),INTERVAL 60 SECOND),'leased',?)",
    [
      attemptId,
      task.id,
      task.attempt_count + 1,
      leaseToken,
      owner,
      JSON.stringify({ turns: 0, bytes: 0, files: 0, tokens: null }),
    ],
  );
  return {
    expired: false as const,
    task,
    previous: previous?.id,
    lease: { taskId: task.id, attemptId, leaseToken },
  };
}
export async function assertActiveLeaseTx(
  db: DbExecutor,
  input: Infer<typeof Lease>,
) {
  const [task] = await queryRows(
    db,
    `SELECT t.* FROM tasks t JOIN available_repositories r ON r.id=t.repository_id JOIN task_attempts a ON a.task_id=t.id AND a.attempt_no=t.attempt_count
   WHERE t.id=? AND a.id=? AND a.lease_token=? AND t.status='leased' AND a.lease_expires_at>NOW(3) FOR UPDATE`,
    [input.taskId, input.attemptId, input.leaseToken],
    taskRow,
  );
  if (!task)
    throw new DomainError("LeaseInvalid", "Lease is invalid or expired");
  return task;
}
export async function refreshLease(db: DbExecutor, attempt: AttemptId) {
  await execAffecting(
    db,
    "UPDATE task_attempts SET lease_expires_at=DATE_ADD(NOW(3),INTERVAL 60 SECOND) WHERE id=?",
    [attempt],
  );
}
export async function renew(
  db: DbExecutor,
  attempt: AttemptId,
  usage: Infer<typeof AttemptUsageSchema>,
) {
  await execAffecting(
    db,
    "UPDATE task_attempts SET usage_json=?,lease_expires_at=DATE_ADD(NOW(3),INTERVAL 60 SECOND) WHERE id=?",
    [JSON.stringify(usage), attempt],
  );
}
export async function finish(
  db: DbExecutor,
  task: TaskId,
  attempt: AttemptId,
  status: "queued" | "succeeded" | "failed" | "reviewing",
  failure?: Infer<typeof AttemptFailureSchema>,
) {
  await execAffecting(db, "UPDATE tasks SET status=? WHERE id=?", [
    status,
    task,
  ]);
  await execAffecting(
    db,
    "UPDATE task_attempts SET status=?,error_code=?,error_message=?,retryable=? WHERE id=?",
    [
      failure ? "failed" : "succeeded",
      failure?.code ?? null,
      failure?.message ?? null,
      failure?.retryable ?? null,
      attempt,
    ],
  );
}
export async function view(db: DbExecutor, id: TaskId) {
  const [task] = await queryRows(
    db,
    "SELECT status,analysis_stage,stage_done,stage_total,review_total,review_done,review_failed,analysis_error FROM tasks WHERE id=? AND repository_id IN (SELECT id FROM available_repositories)",
    [id],
    TaskView.pick({ status: true }).extend({
      analysis_stage: AnalysisStage.nullable(),
      stage_done: z.number(),
      stage_total: z.number(),
      review_total: z.number(),
      review_done: z.number(),
      review_failed: z.number(),
      analysis_error: z.string().nullable(),
    }),
  );
  if (!task) throw new DomainError("NotFound", "Task not found");
  const rows = await queryRows(
    db,
    "SELECT id AS attemptId,status,usage_json AS `usage`,error_code,error_message,retryable FROM task_attempts WHERE task_id=? ORDER BY attempt_no",
    [id],
    z.object({
      attemptId: AttemptId,
      status: z.string(),
      usage: AttemptUsageSchema,
      error_code: z.string().nullable(),
      error_message: z.string().nullable(),
      retryable: z.coerce.boolean().nullable(),
    }),
  );
  return {
    taskId: id,
    status: task.status,
    analysis: task.analysis_stage
      ? {
          stage: task.analysis_stage,
          stageDone: task.stage_done,
          stageTotal: task.stage_total,
          total: task.review_total,
          completed: task.review_done,
          failed: task.review_failed,
          error: task.analysis_error,
        }
      : null,
    attempts: rows.map((r) => ({
      attemptId: r.attemptId,
      status: r.status,
      usage: r.usage,
      failure: r.error_code
        ? {
            code: r.error_code,
            message: r.error_message ?? r.error_code,
            retryable: r.retryable === true,
          }
        : null,
    })),
  };
}
export async function reviewUsage(
  db: DbExecutor,
  repo: RepositoryId,
  snap: SnapshotId,
) {
  const [usage] = await queryRows(
    db,
    `SELECT COUNT(DISTINCT t.id) AS reviews,COUNT(a.id) AS attempts,
      COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(a.usage_json,'$.turns')) AS UNSIGNED)),0) AS turns,
      COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(a.usage_json,'$.files')) AS UNSIGNED)),0) AS files,
      COALESCE(SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(a.usage_json,'$.bytes')) AS UNSIGNED)),0) AS bytes,
      SUM(CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(a.usage_json,'$.tokens')),'null') AS UNSIGNED)) AS tokens
      FROM tasks t JOIN task_attempts a ON a.task_id=t.id
      WHERE t.repository_id=? AND JSON_UNQUOTE(JSON_EXTRACT(t.spec,'$.params.snapshotId'))=?`,
    [repo, snap],
    SnapshotUsage.extend({
      turns: z.coerce.number(),
      files: z.coerce.number(),
      bytes: z.coerce.number(),
      tokens: z.coerce.number().nullable(),
    }),
  );
  return usage!;
}

export async function retryFailedReviews(
  db: DbExecutor,
  repo: RepositoryId,
  parent: TaskId,
) {
  const [target] = await queryRows(
    db,
    "SELECT t.status,a.id AS attempt FROM tasks t JOIN task_attempts a ON a.task_id=t.id AND a.attempt_no=t.attempt_count WHERE t.repository_id=? AND t.id=? AND t.analysis_stage=4 FOR UPDATE",
    [repo, parent],
    z.object({ status: z.string(), attempt: AttemptId }),
  );
  if (!target) throw new DomainError("NotFound", "Indexed analysis not found");
  if (target.status === "succeeded" || target.status === "reviewing") return;
  const active = await activeAnalysis(db, repo);
  if (active)
    throw new DomainError("Conflict", "Another analysis is in progress", {
      activeTaskId: active.id,
    });
  const retried = await execAffecting(
    db,
    "UPDATE tasks SET status='queued',max_attempts=attempt_count+? WHERE analysis_parent=? AND status='failed'",
    [maxAttempts, parent],
  );
  if (!retried)
    throw new DomainError("Conflict", "This analysis has no failed reviews");
  await execAffecting(
    db,
    "UPDATE tasks SET status='reviewing',review_failed=0,analysis_error=NULL WHERE id=?",
    [parent],
  );
  return target.attempt;
}

export async function recordBatch(
  db: DbExecutor,
  attempt: AttemptId,
  batch: number,
  digest: string,
) {
  const [row] = await queryRows(
    db,
    "SELECT digest FROM scan_batches WHERE attempt_id=? AND batch_no=?",
    [attempt, batch],
    z.object({ digest: z.string() }),
  );
  if (row && row.digest !== digest)
    throw new DomainError("Conflict", "Batch contents conflict");
  if (row) return false;
  await execAffecting(
    db,
    "INSERT INTO scan_batches(attempt_id,batch_no,digest) VALUES(?,?,?)",
    [attempt, batch, digest],
  );
  return true;
}
export async function verifyBatches(
  db: DbExecutor,
  attempt: AttemptId,
  n: number,
) {
  const [row] = await queryRows(
    db,
    "SELECT COUNT(*) AS total,MAX(batch_no) AS last FROM scan_batches WHERE attempt_id=?",
    [attempt],
    z.object({ total: z.coerce.number(), last: z.number().nullable() }),
  );
  if (row?.total !== n || row.last !== n)
    throw new DomainError("Conflict", "Scan batches are incomplete");
}

export async function verifySuccessfulLease(
  db: DbExecutor,
  input: Infer<typeof Lease>,
) {
  const rows = await queryRows(
    db,
    "SELECT id FROM task_attempts WHERE id=? AND task_id=? AND lease_token=? AND status='succeeded'",
    [input.attemptId, input.taskId, input.leaseToken],
    z.object({ id: AttemptId }),
  );
  if (!rows.length)
    throw new DomainError(
      "LeaseInvalid",
      "Report lease credentials do not match",
    );
}

export const taskCleanup = [
  "DELETE FROM scan_batches WHERE attempt_id IN (SELECT a.id FROM task_attempts a JOIN tasks t ON t.id=a.task_id WHERE t.repository_id=?)",
  "DELETE FROM task_attempts WHERE task_id IN (SELECT id FROM tasks WHERE repository_id=?)",
  "DELETE FROM tasks WHERE repository_id=?",
] as const;

export function setStage(
  db: DbExecutor,
  task: TaskId,
  stage: number,
  progress?: { done: number; total: number },
) {
  return execAffecting(
    db,
    "UPDATE tasks SET analysis_stage=?,stage_done=?,stage_total=? WHERE id=? AND analysis_stage<=?",
    [stage, progress?.done ?? 0, progress?.total ?? 0, task, stage],
  );
}
export async function enqueueReviews(
  db: DbExecutor,
  repo: RepositoryId,
  parent: TaskId,
  snap: SnapshotId,
  issues: { issueNumber: number; issueVersionId: IssueVersionId }[],
) {
  await insertRows(
    db,
    "INSERT INTO tasks(id,repository_id,idempotency_key,payload_hash,spec,frozen_issue_version_id,status,analysis_parent)",
    issues.map(({ issueNumber, issueVersionId }) => {
      const key = "auto/" + snap + "/" + issueNumber;
      const spec: TaskSpec = {
        type: "review",
        repositoryId: repo,
        idempotencyKey: key,
        params: { issueNumber, snapshotId: snap },
      };
      const payload = JSON.stringify(spec);
      return [
        randomUUID(),
        repo,
        key,
        createHash("sha256").update(payload).digest("hex"),
        payload,
        issueVersionId,
        "queued",
        parent,
      ];
    }),
    "id=id",
  );
  await execAffecting(
    db,
    "UPDATE tasks SET analysis_stage=4,review_total=? WHERE id=?",
    [issues.length, parent],
  );
}
export async function settleReview(
  db: DbExecutor,
  parent: TaskId,
  error?: string,
) {
  await execAffecting(
    db,
    "UPDATE tasks SET review_done=review_done+?,review_failed=review_failed+?,analysis_error=COALESCE(analysis_error,?) WHERE id=? AND status='reviewing'",
    [error ? 0 : 1, error ? 1 : 0, error ?? null, parent],
  );
  const [row] = await queryRows(
    db,
    "SELECT review_done,review_failed,review_total FROM tasks WHERE id=? FOR UPDATE",
    [parent],
    z.object({
      review_done: z.number(),
      review_failed: z.number(),
      review_total: z.number(),
    }),
  );
  if (!row || row.review_done + row.review_failed < row.review_total) return;
  const status = row.review_failed ? "failed" : "succeeded";
  await execAffecting(db, "UPDATE tasks SET status=? WHERE id=?", [
    status,
    parent,
  ]);
  return status;
}
