import type { RepositoryId, TaskId, SnapshotId } from "@issuelens/contracts";
import { withTransaction, type DbPool, type DbExecutor } from "../db/client.ts";
import { settleReview, retryFailedReviews } from "../modules/tasks/repo.ts";
import {
  getRepo,
  reopenIndexed,
  publishReady,
  abortIndexed,
} from "../modules/repositories/repo.ts";

export function retryAnalysis(
  pool: DbPool,
  repo: RepositoryId,
  parent: TaskId,
) {
  return withTransaction(pool, async (tx) => {
    const repository = await getRepo(tx, repo, true);
    const attempt = await retryFailedReviews(tx, repo, parent);
    if (attempt) await reopenIndexed(tx, attempt, repository.snapshotId);
    return { taskId: parent };
  });
}

export async function completeAnalysis(
  db: DbExecutor,
  parent: TaskId | null,
  snapshot: SnapshotId,
  error?: string,
) {
  if (!parent) return;
  const status = await settleReview(db, parent, error);
  if (status === "succeeded") await publishReady(db, snapshot);
  if (status === "failed") await abortIndexed(db, snapshot);
}
