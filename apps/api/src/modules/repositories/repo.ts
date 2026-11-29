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

import { RepositoryId, SnapshotId, type AttemptId } from "@issuelens/contracts";
import { randomUUID } from "node:crypto";
import { execAffecting } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
export async function syncCursor(db: DbExecutor, id: RepositoryId) {
  const [r] = await queryRows(
    db,
    "SELECT sync_cursor_json AS syncCursor FROM repositories WHERE id=?",
    [id],
    z.object({ syncCursor: z.string().nullable() }),
  );
  return r?.syncCursor ?? null;
}
const row = z.object({
  repositoryId: RepositoryId,
  githubUrl: z.string(),
  snapshotId: SnapshotId.nullable(),
});
const fields =
  "id AS repositoryId, CONCAT('https://github.com/',github_owner,'/',github_repo) AS githubUrl,published_snapshot_id AS snapshotId";
export function listRepositories(db: DbExecutor) {
  return queryRows(
    db,
    `SELECT ${fields} FROM repositories ORDER BY github_owner,github_repo`,
    [],
    row,
  );
}
export async function getRepo(db: DbExecutor, id: RepositoryId, lock = false) {
  const [repo] = await queryRows(
    db,
    `SELECT ${fields} FROM repositories WHERE id=?${lock ? " FOR UPDATE" : ""}`,
    [id],
    row,
  );
  if (!repo) throw new DomainError("NotFound", "仓库不存在");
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
    `SELECT ${fields} FROM repositories WHERE github_owner=? AND github_repo=?`,
    [owner, name],
    row,
  );
  if (!repo) throw new Error("导入的仓库记录缺失");
  return repo;
}
export async function visibleSnapshot(db: DbExecutor, id: SnapshotId) {
  const [snap] = await queryRows(
    db,
    "SELECT repository_id AS repositoryId,head_sha AS headSha FROM snapshots WHERE id=? AND status='published'",
    [id],
    z.object({ repositoryId: RepositoryId, headSha: z.string() }),
  );
  if (!snap) throw new DomainError("NotFound", "快照尚不可见");
  return snap;
}
export async function draft(db: DbExecutor, attempt: AttemptId) {
  const [snap] = await queryRows(
    db,
    "SELECT id,parent_snapshot_id AS parent FROM snapshots WHERE attempt_id=? AND status='building'",
    [attempt],
    z.object({ id: SnapshotId, parent: SnapshotId.nullable() }),
  );
  if (!snap) throw new DomainError("Conflict", "没有可写入草稿");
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
    "INSERT INTO snapshots(id,repository_id,parent_snapshot_id,attempt_id,status) VALUES(?,?,?,?,'building')",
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
export async function publishDraft(
  db: DbExecutor,
  repo: RepositoryId,
  id: SnapshotId,
  parent: SnapshotId | null,
  sha: string,
  cursor: string,
  gaps: string[],
) {
  const count = await execAffecting(
    db,
    "UPDATE repositories SET published_snapshot_id=?, sync_cursor_json=? WHERE id=? AND published_snapshot_id <=> ?",
    [id, JSON.stringify(cursor), repo, parent],
  );
  if (count !== 1) throw new DomainError("Conflict", "父版本已变化");
  await execAffecting(
    db,
    "UPDATE snapshots SET status='published',published_at=NOW(3),head_sha=?,coverage_gaps_json=? WHERE id=?",
    [sha, JSON.stringify(gaps), id],
  );
}

export async function publishedSnapshots(db: DbExecutor, repo: RepositoryId) {
  const rows = await queryRows(
    db,
    "SELECT id FROM snapshots WHERE repository_id=? AND status='published' ORDER BY published_at DESC, id",
    [repo],
    z.object({ id: SnapshotId }),
  );
  return rows.map((row) => row.id);
}
