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
  AttemptId,
  AttemptUsageSchema,
  AttemptFailureSchema,
  IssueVersionId,
  LeaseToken,
  TaskId,
  TaskSpec,
  TaskView,
  type Infer,
  type Lease,
  maxAttempts,
} from "@issuelens/contracts";
import { execAffecting } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
const taskRow = z.object({
  id: TaskId,
  spec: TaskSpec,
  status: z.enum(["queued", "leased", "failed", "succeeded"]),
  attempt_count: z.number(),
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
    throw new DomainError("Conflict", "幂等键已用于不同参数", {
      idempotencyKey: spec.idempotencyKey,
    });
  return old?.id;
}
export async function enqueueTaskTx(
  db: DbExecutor,
  spec: TaskSpec,
  hash: string,
  frozen: IssueVersionId | null,
) {
  if (spec.type === "scan") {
    const [active] = await queryRows(
      db,
      "SELECT id FROM tasks WHERE repository_id=? AND JSON_UNQUOTE(JSON_EXTRACT(spec,'$.type'))='scan' AND status IN ('queued','leased') LIMIT 1",
      [spec.repositoryId],
      z.object({ id: TaskId }),
    );
    if (active)
      throw new DomainError("Conflict", "已有扫描任务", {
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
    `SELECT t.* FROM tasks t WHERE (? IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(t.spec,'$.type'))=?) AND (status='queued' OR (status='leased' AND EXISTS (SELECT 1 FROM task_attempts a WHERE a.task_id=t.id AND a.attempt_no=t.attempt_count AND a.lease_expires_at<=NOW(3)))) ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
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
  if (task.attempt_count >= maxAttempts) {
    await execAffecting(db, "UPDATE tasks SET status='failed' WHERE id=?", [
      task.id,
    ]);
    return { expired: true as const, previous: previous?.id };
  }
  const attemptId = AttemptId.parse(randomUUID()),
    leaseToken = LeaseToken.parse(randomUUID());
  await execAffecting(
    db,
    "UPDATE tasks SET status='leased',attempt_count=attempt_count+1 WHERE id=?",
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
    `SELECT t.* FROM tasks t JOIN task_attempts a ON a.task_id=t.id AND a.attempt_no=t.attempt_count
   WHERE t.id=? AND a.id=? AND a.lease_token=? AND t.status='leased' AND a.lease_expires_at>NOW(3) FOR UPDATE`,
    [input.taskId, input.attemptId, input.leaseToken],
    taskRow,
  );
  if (!task) throw new DomainError("LeaseInvalid", "租约无效或已过期");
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
  status: "queued" | "succeeded" | "failed",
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
    "SELECT status FROM tasks WHERE id=?",
    [id],
    TaskView.pick({ status: true }),
  );
  if (!task) throw new DomainError("NotFound", "任务不存在");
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
    throw new DomainError("Conflict", "批次内容冲突");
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
    throw new DomainError("Conflict", "批次不完整");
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
  if (!rows.length) throw new DomainError("LeaseInvalid", "报告领取凭据不匹配");
}
