import { z } from "zod";
import { queryRows, type DbExecutor } from "../../db/client.ts";
export async function snapshotCount(db: DbExecutor) {
  const rows = await queryRows(
    db,
    "SELECT COUNT(*) AS total FROM snapshots WHERE status='published'",
    [],
    z.object({ total: z.coerce.number().int() }),
  );
  return rows.reduce((sum, row) => sum + row.total, 0);
}

import {
  SnapshotInfo,
  RepositoryId,
  SnapshotId,
  TaskId,
  type AttemptId,
} from "@issuelens/contracts";
import { randomUUID } from "node:crypto";
import { execAffecting } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
const row = z.object({
  repositoryId: RepositoryId,
  githubUrl: z.string(),
  snapshotId: SnapshotId.nullable(),
});
const fields =
  "id AS repositoryId, CONCAT('https://github.com/',github_owner,'/',github_repo) AS githubUrl,published_snapshot_id AS snapshotId";
const readyFields =
  fields.replace(
    "published_snapshot_id AS snapshotId",
    "(SELECT s.id FROM snapshots s WHERE s.id=published_snapshot_id AND s.open_analysis=1) AS snapshotId",
  ) +
  ", (SELECT a.id FROM active_analyses a WHERE a.repository_id=repositories.id LIMIT 1) AS analysisTaskId";
const listed = row.extend({ analysisTaskId: TaskId.nullable() });
export function listRepositories(db: DbExecutor) {
  return queryRows(
    db,
    `SELECT ${readyFields} FROM repositories WHERE deleting=0 ORDER BY github_owner,github_repo`,
    [],
    listed,
  );
}
export async function getRepo(db: DbExecutor, id: RepositoryId, lock = false) {
  const [repo] = await queryRows(
    db,
    `SELECT ${fields} FROM repositories WHERE deleting=0 AND id=?${lock ? " FOR UPDATE" : ""}`,
    [id],
    row,
  );
  if (!repo) throw new DomainError("NotFound", "Repository not found");
  return repo;
}
export async function importRepo(db: DbExecutor, owner: string, name: string) {
  await execAffecting(
    db,
    "INSERT INTO repositories(id,github_owner,github_repo) VALUES(?,?,?) ON DUPLICATE KEY UPDATE github_owner=VALUES(github_owner)",
    [randomUUID(), owner, name],
  );
  const [repo] = await queryRows(
    db,
    `SELECT ${readyFields} FROM repositories WHERE github_owner=? AND github_repo=? AND deleting=0`,
    [owner, name],
    listed,
  );
  if (!repo) throw new DomainError("Conflict", "仓库正在清理，请稍后重新导入");
  return repo;
}
export async function visibleSnapshot(
  db: DbExecutor,
  id: SnapshotId,
  indexed = false,
) {
  const [snap] = await queryRows(
    db,
    "SELECT repository_id AS repositoryId,head_sha AS headSha,open_analysis AS openAnalysis FROM snapshots WHERE id=? AND repository_id IN (SELECT id FROM available_repositories) AND (status='published' OR (? AND status='reviewing'))",
    [id, indexed],
    z.object({
      repositoryId: RepositoryId,
      headSha: z.string(),
      openAnalysis: z.coerce.boolean(),
    }),
  );
  if (!snap) throw new DomainError("NotFound", "Snapshot is not available");
  return snap;
}
export async function draft(db: DbExecutor, attempt: AttemptId) {
  const [snap] = await queryRows(
    db,
    "SELECT id,parent_snapshot_id AS parent FROM snapshots WHERE attempt_id=? AND status='building'",
    [attempt],
    z.object({ id: SnapshotId, parent: SnapshotId.nullable() }),
  );
  if (!snap) throw new DomainError("Conflict", "No writable snapshot");
  return snap;
}
export async function createDraft(
  db: DbExecutor,
  repo: RepositoryId,
  parent: SnapshotId | null,
  attempt: AttemptId,
) {
  const id = SnapshotId.parse(randomUUID());
  await execAffecting(
    db,
    "INSERT INTO snapshots(id,repository_id,parent_snapshot_id,attempt_id,status,open_analysis) VALUES(?,?,?,?,'building',1)",
    [id, repo, parent, attempt],
  );
  return id;
}
export async function abandonDraft(db: DbExecutor, attempt: AttemptId) {
  await execAffecting(
    db,
    "UPDATE snapshots SET status='aborted' WHERE attempt_id=? AND status='building'",
    [attempt],
  );
}
export function stageSnapshot(
  db: DbExecutor,
  id: SnapshotId,
  sha: string,
  gaps: string[],
  plugins: Record<string, string>,
) {
  return execAffecting(
    db,
    "UPDATE snapshots SET status='reviewing',head_sha=?,coverage_gaps_json=?,plugin_status_json=? WHERE id=?",
    [sha, JSON.stringify(gaps), JSON.stringify(plugins), id],
  );
}
export async function reopenIndexed(
  db: DbExecutor,
  attempt: AttemptId,
  parent: SnapshotId | null,
) {
  const changed = await execAffecting(
    db,
    "UPDATE snapshots SET status='reviewing' WHERE attempt_id=? AND status='aborted' AND parent_snapshot_id <=> ?",
    [attempt, parent],
  );
  if (changed !== 1)
    throw new DomainError("Conflict", "A newer snapshot has been published");
}
export function abortIndexed(db: DbExecutor, id: SnapshotId) {
  return execAffecting(
    db,
    "UPDATE snapshots SET status='aborted' WHERE id=? AND status='reviewing'",
    [id],
  );
}
export async function publishReady(db: DbExecutor, id: SnapshotId) {
  const count = await execAffecting(
    db,
    "UPDATE repositories r JOIN snapshots s ON s.repository_id=r.id SET r.published_snapshot_id=s.id WHERE s.id=? AND r.published_snapshot_id <=> s.parent_snapshot_id",
    [id],
  );
  if (count !== 1)
    throw new DomainError("Conflict", "The parent snapshot changed");
  await execAffecting(
    db,
    "UPDATE snapshots SET status='published',published_at=NOW(3) WHERE id=?",
    [id],
  );
}

export async function publishedSnapshots(db: DbExecutor, repo: RepositoryId) {
  const rows = await queryRows(
    db,
    "SELECT s.id AS snapshotId,s.head_sha AS headSha,s.published_at AS publishedAt,(SELECT COUNT(*) FROM triage_issues m WHERE m.snapshot_id=s.id) AS issueCount FROM snapshots s WHERE s.repository_id=? AND s.repository_id IN (SELECT id FROM available_repositories) AND s.status='published' AND s.open_analysis=1 ORDER BY s.published_at DESC,s.id",
    [repo],
    SnapshotInfo,
  );
  return rows;
}

export async function queueRepositoryCleanup(db: DbExecutor, id: RepositoryId) {
  const changed = await execAffecting(
    db,
    "UPDATE repositories SET deleting=1 WHERE id=? AND deleting=0",
    [id],
  );
  if (!changed) return;
  const snapshots = await execAffecting(
    db,
    "INSERT INTO repository_cleanup(repository_id,unit_id) SELECT repository_id,id FROM snapshots WHERE repository_id=?",
    [id],
  );
  // The empty unit is the repository-wide work that follows all snapshot work.
  await execAffecting(
    db,
    "INSERT INTO repository_cleanup(repository_id,unit_id,remaining_snapshots) VALUES(?,'',?)",
    [id, snapshots],
  );
}
export const snapshotCleanup = [
  "UPDATE snapshots SET parent_snapshot_id=NULL WHERE repository_id=? AND parent_snapshot_id IS NOT NULL",
  "DELETE FROM snapshots WHERE repository_id=?",
] as const;
export const repositoryCleanup =
  "DELETE FROM repositories WHERE id=? AND deleting=1";
