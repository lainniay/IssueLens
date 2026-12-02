import { type CandidateQuery, type Infer } from "@issuelens/contracts";
import { type DbExecutor } from "../db/client.ts";
import { member } from "../modules/issues/repo.ts";
import { getRepo, visibleSnapshot } from "../modules/repositories/repo.ts";
import {
  rankRelatedFiles,
  embedding,
  rankCandidates,
} from "../modules/retrieval/repo.ts";
import { DomainError } from "../http/errors.ts";
async function originVector(
  db: DbExecutor,
  input: Infer<typeof CandidateQuery>,
  indexed = false,
) {
  const snap = await visibleSnapshot(db, input.snapshotId, indexed);
  if (snap.repositoryId !== input.repositoryId)
    throw new DomainError("NotFound", "Repository mismatch");
  const origin = await member(db, input.snapshotId, input.issueNumber);
  const { vec, model } = await embedding(
    db,
    input.repositoryId,
    origin.issueVersionId,
  );
  return { vec, model };
}
export async function files(
  db: DbExecutor,
  input: Infer<typeof CandidateQuery>,
  indexed = false,
) {
  const { vec, model } = await originVector(db, input, indexed);
  const result = await rankRelatedFiles(
    db,
    input.snapshotId,
    vec,
    model,
    input.limit,
    input.issueNumber,
  );
  const { githubUrl } = await getRepo(db, input.repositoryId);
  const { headSha } = await visibleSnapshot(db, input.snapshotId, indexed);
  return {
    items: result.items.map((f) => ({
      ...f,
      url:
        githubUrl +
        "/blob/" +
        headSha +
        "/" +
        f.path.split("/").map(encodeURIComponent).join("/"),
    })),
  };
}
export async function candidates(
  db: DbExecutor,
  input: Infer<typeof CandidateQuery>,
  indexed = false,
) {
  const { vec, model } = await originVector(db, input, indexed);
  return rankCandidates(db, input, vec, model);
}
