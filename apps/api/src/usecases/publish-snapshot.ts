import type { Publish, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import {
  assertActiveLeaseTx,
  finish,
  verifyBatches,
} from "../modules/tasks/repo.ts";
import { draft, publishDraft } from "../modules/repositories/repo.ts";
export function publish(pool: DbPool, input: Infer<typeof Publish>) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input),
      snap = await draft(tx, input.attemptId);
    await verifyBatches(tx, input.attemptId, input.batches);
    await publishDraft(
      tx,
      task.spec.repositoryId,
      snap.id,
      snap.parent,
      input.headSha,
      input.cursor,
      input.coverageGaps,
    );
    await finish(tx, input.taskId, input.attemptId, "succeeded");
  });
}
