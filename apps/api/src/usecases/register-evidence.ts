import { createHash } from "node:crypto";
import type { RegisterEvidence, Infer } from "@issuelens/contracts";
import { withTransaction, type DbPool } from "../db/client.ts";
import { assertActiveLeaseTx } from "../modules/tasks/repo.ts";
import { recordEvidence } from "../modules/reviews/repo.ts";
import { graphHasEntity } from "../modules/graph/repo.ts";
import { hasVersion } from "../modules/issues/repo.ts";
import { visibleSnapshot } from "../modules/repositories/repo.ts";
import { DomainError } from "../http/errors.ts";
export function registerEvidence(
  pool: DbPool,
  i: Infer<typeof RegisterEvidence>,
) {
  return withTransaction(pool, async (tx) => {
    const task = await assertActiveLeaseTx(tx, i);
    if (task.spec.type !== "review" || !task.spec.params.snapshotId)
      throw new DomainError("EvidenceInvalid", "需要审查任务");
    const snap = task.spec.params.snapshotId,
      ev = i.evidence;
    if (
      ev.evidenceKind === "repo_event" &&
      ev.ref.eventType === "issue" &&
      !(await hasVersion(tx, snap, ev.ref.issueVersionId))
    )
      throw new DomainError("EvidenceInvalid", "Issue 版本不在快照内");
    if (ev.evidenceKind === "repo_event" && ev.ref.eventType !== "issue") {
      const ref = ev.ref;
      if (
        !ref.entityKey.startsWith(ref.eventType + ":") ||
        !(await graphHasEntity(tx, snap, ref.entityKey)) ||
        (ref.eventType === "commit" &&
          ref.entityKey !== "commit:" + ref.refVersion)
      )
        throw new DomainError("EvidenceInvalid", "事件引用与快照不匹配");
    }
    if (
      ev.evidenceKind === "source_span" &&
      ev.snippet !== undefined &&
      createHash("sha256").update(ev.snippet).digest("hex") !== ev.digestHash
    )
      throw new DomainError("EvidenceInvalid", "片段摘要不匹配");
    const version = await visibleSnapshot(tx, snap);
    if (
      (ev.evidenceKind === "source_span" && ev.commitSha !== version.headSha) ||
      (ev.evidenceKind === "ci_run" && ev.headSha !== version.headSha)
    )
      throw new DomainError("EvidenceInvalid", "SHA 与快照不符");
    return recordEvidence(tx, task.spec.repositoryId, snap, i);
  });
}
