import { type CandidateQuery, type Infer } from "@issuelens/contracts";
import { type DbExecutor } from "../db/client.ts";
import { member } from "../modules/issues/repo.ts";
import { visibleSnapshot } from "../modules/repositories/repo.ts";
import { embedding, rankCandidates } from "../modules/retrieval/repo.ts";
import { DomainError } from "../http/errors.ts";
export async function candidates(
  db: DbExecutor,
  input: Infer<typeof CandidateQuery>,
) {
  const snap = await visibleSnapshot(db, input.snapshotId);
  if (snap.repositoryId !== input.repositoryId)
    throw new DomainError("NotFound", "仓库不匹配");
  const origin = await member(db, input.snapshotId, input.issueNumber);
  const { vec, model } = await embedding(
    db,
    input.repositoryId,
    origin.issueVersionId,
  );
  return rankCandidates(db, input, vec, model);
}
