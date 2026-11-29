import { type RepositoryId, type SnapshotId } from "@issuelens/contracts";
import { type DbPool } from "../db/client.ts";
import { getRepo, visibleSnapshot } from "../modules/repositories/repo.ts";
import { member, history } from "../modules/issues/repo.ts";
import { reportsForVersions } from "../modules/reviews/repo.ts";
import { DomainError } from "../http/errors.ts";
export async function resolveSnapshot(
  db: DbPool,
  repoId: RepositoryId,
  id?: SnapshotId,
) {
  const repo = await getRepo(db, repoId),
    snap = id ?? repo.snapshotId;
  if (!snap || (await visibleSnapshot(db, snap)).repositoryId !== repoId)
    throw new DomainError("NotFound", "没有对应已发布快照");
  return { snap, current: repo.snapshotId };
}
export async function issueView(
  db: DbPool,
  repo: RepositoryId,
  n: number,
  id?: SnapshotId,
) {
  const { snap, current } = await resolveSnapshot(db, repo, id);
  const issue = await member(db, snap, n);
  const reportIds = await reportsForVersions(db, await history(db, repo, n));
  return { issue, reportIds, changedSinceSnapshot: current !== snap };
}
