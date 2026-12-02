import type { Publish, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import {
  assertActiveLeaseTx,
  finish,
  verifyBatches,
  enqueueReviews,
} from "../modules/tasks/repo.ts";
import {
  draft,
  stageSnapshot,
  publishReady,
} from "../modules/repositories/repo.ts";
import { openMembers } from "../modules/issues/repo.ts";

import { cloneVerified } from "../modules/triage/repo.ts";

export function publish(pool: DbPool, input: Infer<typeof Publish>) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input);
    const snap = await draft(tx, input.attemptId);
    await verifyBatches(tx, input.attemptId, input.batches);
    if (snap.parent) await cloneVerified(tx, snap.parent, snap.id);
    await stageSnapshot(
      tx,
      snap.id,
      input.headSha,
      input.coverageGaps,
      input.pluginStatus ?? {},
    );
    const issues = await openMembers(tx, snap.id);
    await enqueueReviews(
      tx,
      task.spec.repositoryId,
      input.taskId,
      snap.id,
      issues,
    );
    await finish(
      tx,
      input.taskId,
      input.attemptId,
      issues.length ? "reviewing" : "succeeded",
    );
    if (!issues.length) await publishReady(tx, snap.id);
  });
}
