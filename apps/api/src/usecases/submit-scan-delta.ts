import { syncGithubTags } from "../modules/triage/repo.ts";
import { createHash } from "node:crypto";
import { type Delta, type Infer } from "@issuelens/contracts";
import { type DbPool, withTransaction } from "../db/client.ts";
import { applyIssues } from "../modules/issues/repo.ts";
import { applyGraph } from "../modules/graph/repo.ts";
import { writeFiles, writeVectors } from "../modules/retrieval/repo.ts";
import { draft } from "../modules/repositories/repo.ts";
import { assertActiveLeaseTx, recordBatch } from "../modules/tasks/repo.ts";
import { DomainError } from "../http/errors.ts";
export function submitDelta(pool: DbPool, input: Infer<typeof Delta>) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, input),
      snap = await draft(tx, input.attemptId);
    if (
      !(await recordBatch(
        tx,
        input.attemptId,
        input.batch,
        createHash("sha256").update(JSON.stringify(input)).digest("hex"),
      ))
    )
      return;
    const ids = new Set(input.issues.map((i) => i.issueVersionId));
    if (input.vectors.some((v) => !ids.has(v.issueVersionId)))
      throw new DomainError("Conflict", "Embedding does not match an issue in this batch");
    await applyIssues(
      tx,
      task.spec.repositoryId,
      snap.id,
      input.issues,
      input.deletedIssues,
    );
    await syncGithubTags(tx, snap.id, input.issues);
    await applyGraph(tx, snap.id, input);
    await writeFiles(
      tx,
      task.spec.repositoryId,
      snap.id,
      input.fileVectors ?? [],
    );
    await writeVectors(tx, task.spec.repositoryId, input.vectors);
  });
}
