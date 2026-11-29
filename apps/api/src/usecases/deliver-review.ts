import type { Deliver, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { original, saveReport } from "../modules/reviews/repo.ts";
import {
  verifySuccessfulLease,
  assertActiveLeaseTx,
  renew,
  finish,
} from "../modules/tasks/repo.ts";
import { DomainError } from "../http/errors.ts";
export function deliver(pool: DbPool, i: Infer<typeof Deliver>) {
  return withTransaction(pool, async (tx) => {
    const existing = await original(tx, i.taskId, i.attemptId);
    if (existing) {
      await verifySuccessfulLease(tx, i);
      return existing;
    }
    const t = await assertActiveLeaseTx(tx, i);
    if (
      t.spec.type !== "review" ||
      !t.spec.params.snapshotId ||
      !t.frozen_issue_version_id
    )
      throw new DomainError("Conflict", "任务类型错误");
    if (
      i.report.conclusionStatus === "verified" &&
      i.report.citations.length === 0
    )
      throw new DomainError(
        "EvidenceInvalid",
        "verified 报告至少需要一条有效引用",
      );
    const id = await saveReport(
      tx,
      t.spec.params.snapshotId,
      t.frozen_issue_version_id,
      i,
    );
    await renew(tx, i.attemptId, i.usage);
    await finish(tx, i.taskId, i.attemptId, "succeeded");
    return id;
  });
}
