import { withTransaction, type DbPool } from "../db/client.ts";
import {
  abandonDraft,
  createDraft,
  getRepo,
  visibleSnapshot,
} from "../modules/repositories/repo.ts";
import { completeAnalysis } from "./complete-analysis.ts";
import { claimTaskTx, refreshLease } from "../modules/tasks/repo.ts";
export function claim(
  pool: DbPool,
  workerId: string,
  type?: "review" | "scan",
) {
  return withTransaction(pool, async (tx) => {
    const entry = await claimTaskTx(tx, workerId, type);
    if (!entry) return null;
    if (entry.previous) await abandonDraft(tx, entry.previous);
    if (entry.expired) {
      const t = entry.task;
      if (t.spec.type === "review" && t.spec.params.snapshotId)
        await completeAnalysis(
          tx,
          t.analysis_parent,
          t.spec.params.snapshotId,
          "Review lease expired",
        );
      return null;
    }
    const { task, lease } = entry,
      spec = task.spec,
      repo = await getRepo(tx, spec.repositoryId);
    const common = {
      ...lease,
      spec,
      hasPublishedSnapshot: repo.snapshotId !== null,
      githubUrl: repo.githubUrl,
      issueVersionId: task.frozen_issue_version_id,
    };
    if (spec.type === "review") {
      const id = spec.params.snapshotId;
      if (!id) throw new Error("Task record has no pinned snapshot");
      return {
        ...common,
        snapshotId: id,
        headSha: (await visibleSnapshot(tx, id, true)).headSha,
      };
    }
    const id = await createDraft(
      tx,
      repo.repositoryId,
      repo.snapshotId,
      lease.attemptId,
    );
    await refreshLease(tx, lease.attemptId);
    return {
      ...common,
      snapshotId: id,
      headSha: null,
    };
  });
}
