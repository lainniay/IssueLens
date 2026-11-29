import { withTransaction, type DbPool } from "../db/client.ts";
import {
  syncCursor,
  abandonDraft,
  createDraft,
  getRepo,
  visibleSnapshot,
} from "../modules/repositories/repo.ts";
import { cloneGraph } from "../modules/graph/repo.ts";
import { cloneMembers } from "../modules/issues/repo.ts";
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
    if (entry.expired) return null;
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
      if (!id) throw new Error("任务存储缺少冻结的快照");
      return {
        ...common,
        snapshotId: id,
        headSha: (await visibleSnapshot(tx, id)).headSha,
      };
    }
    const id = await createDraft(
      tx,
      repo.repositoryId,
      repo.snapshotId,
      lease.attemptId,
    );
    if (repo.snapshotId) {
      await cloneMembers(tx, repo.snapshotId, id);
      await cloneGraph(tx, repo.snapshotId, id);
    }
    const cursor = await syncCursor(tx, repo.repositoryId);
    await refreshLease(tx, lease.attemptId);
    return {
      ...common,
      snapshotId: id,
      headSha: null,
      cursor,
    };
  });
}
