import { createHash } from "node:crypto";
import { type TaskSpec } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { DomainError } from "../http/errors.ts";
import { member } from "../modules/issues/repo.ts";
import { getRepo, visibleSnapshot } from "../modules/repositories/repo.ts";
import { enqueueTaskTx, taskByKey } from "../modules/tasks/repo.ts";
export function enqueue(pool: DbPool, input: TaskSpec) {
  return withTransaction(pool, async (tx) => {
    const repo = await getRepo(tx, input.repositoryId, true);
    const hash = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const existing = await taskByKey(tx, input, hash);
    if (existing) return { taskId: existing };
    if (input.type === "scan")
      return { taskId: await enqueueTaskTx(tx, input, hash, null) };
    const id = input.params.snapshotId ?? repo.snapshotId;
    if (
      !id ||
      (await visibleSnapshot(tx, id)).repositoryId !== repo.repositoryId
    )
      throw new DomainError("NotFound", "A published snapshot is required");
    const issue = await member(tx, id, input.params.issueNumber);
    const spec = { ...input, params: { ...input.params, snapshotId: id } };
    return {
      taskId: await enqueueTaskTx(tx, spec, hash, issue.issueVersionId),
    };
  });
}
