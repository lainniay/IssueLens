import { maxAttempts, type Fail, type Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { abandonDraft } from "../modules/repositories/repo.ts";
import { assertActiveLeaseTx, finish, renew } from "../modules/tasks/repo.ts";

export function failTask(pool: DbPool, input: Infer<typeof Fail>) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input);
    const status =
      input.failure.retryable && task.attempt_count < maxAttempts
        ? "queued"
        : "failed";
    if (task.spec.type === "scan") await abandonDraft(tx, input.attemptId);
    await renew(tx, input.attemptId, input.usage);
    await finish(tx, input.taskId, input.attemptId, status, input.failure);
  });
}
