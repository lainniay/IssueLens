import { completeAnalysis } from "./complete-analysis.ts";
import { type Fail, type Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { abandonDraft } from "../modules/repositories/repo.ts";
import { assertActiveLeaseTx, finish, renew } from "../modules/tasks/repo.ts";

export function failTask(pool: DbPool, input: Infer<typeof Fail>) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input);
    const status =
      input.failure.retryable && task.attempt_count < task.max_attempts
        ? "queued"
        : "failed";
    if (task.spec.type === "scan") await abandonDraft(tx, input.attemptId);
    await renew(tx, input.attemptId, input.usage);
    if (
      status === "failed" &&
      task.spec.type === "review" &&
      task.spec.params.snapshotId
    )
      await completeAnalysis(
        tx,
        task.analysis_parent,
        task.spec.params.snapshotId,
        "#" + task.spec.params.issueNumber + " " + input.failure.message,
      );
    await finish(tx, input.taskId, input.attemptId, status, input.failure);
  });
}
