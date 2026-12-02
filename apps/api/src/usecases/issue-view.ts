import { relatedNodes } from "../modules/graph/repo.ts";
import { type RepositoryId, type SnapshotId } from "@issuelens/contracts";
import { type DbPool, type DbExecutor } from "../db/client.ts";
import { getRepo, visibleSnapshot } from "../modules/repositories/repo.ts";
import { member, history } from "../modules/issues/repo.ts";
import { reportsForVersions } from "../modules/reviews/repo.ts";
import { DomainError } from "../http/errors.ts";
import { clusterDetail } from "../modules/triage/repo.ts";
export async function resolveSnapshot(
  db: DbExecutor,
  repoId: RepositoryId,
  id?: SnapshotId,
  indexed = false,
  lock = false,
) {
  const repo = await getRepo(db, repoId, lock),
    snap = id ?? repo.snapshotId;
  const snapshot = snap && (await visibleSnapshot(db, snap, indexed));
  if (!snap || !snapshot || snapshot.repositoryId !== repoId)
    throw new DomainError("NotFound", "No matching published snapshot");
  return {
    snap,
    current: repo.snapshotId,
    openAnalysis: snapshot.openAnalysis,
  };
}
export async function issueView(
  db: DbPool,
  repo: RepositoryId,
  n: number,
  id?: SnapshotId,
  indexed = false,
) {
  const { snap, current } = await resolveSnapshot(db, repo, id, indexed);
  const issue = await member(db, snap, n);
  const reports = await reportsForVersions(
    db,
    await history(db, repo, n),
    snap,
  );
  const triage = await clusterDetail(db, snap, n);
  const nodes = await relatedNodes(
    db,
    snap,
    n,
    triage.tags.filter((t) => t.category === "module").map((t) => t.tagKey),
  );
  return {
    issue,
    ...triage,
    nodes,
    reports,
    reportIds: reports.map((r) => r.reportId),
    changedSinceSnapshot: current !== snap,
  };
}
