import { createHash } from "node:crypto";
import {
  Issue,
  IssueVersionId,
  type Infer,
  type RepositoryId,
  type SnapshotId,
} from "@issuelens/contracts";
import { z } from "zod";
import {
  insertRows,
  queryRows,
  execAffecting,
  type DbExecutor,
} from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
export function openMembers(db: DbExecutor, id: SnapshotId) {
  return queryRows(
    db,
    "SELECT github_issue_number AS issueNumber,issue_version_id AS issueVersionId FROM snapshot_issues WHERE snapshot_id=? ORDER BY github_issue_number",
    [id],
    Issue.pick({ issueNumber: true, issueVersionId: true }),
  );
}
const selection =
  "SELECT v.id AS issueVersionId,v.github_issue_number AS issueNumber,v.title,v.body,v.labels_json AS labels,DATE_FORMAT(v.github_created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(v.github_updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt FROM snapshot_issues s JOIN issue_versions v ON s.issue_version_id=v.id WHERE s.snapshot_id=?";
export async function member(db: DbExecutor, id: SnapshotId, n: number) {
  const [issue] = await queryRows(
    db,
    selection + " AND s.github_issue_number=?",
    [id, n],
    Issue,
  );
  if (!issue)
    throw new DomainError("NotFound", "Issue is not in this snapshot");
  return issue;
}
export async function members(
  db: DbExecutor,
  id: SnapshotId,
  after: number,
  q: string,
  label: string,
) {
  return queryRows(
    db,
    selection +
      " AND s.github_issue_number>? AND (v.title LIKE ? OR v.body LIKE ?) AND (?='' OR JSON_CONTAINS(v.labels_json,JSON_QUOTE(?))) ORDER BY s.github_issue_number LIMIT 51",
    [id, after, "%" + q + "%", "%" + q + "%", label, label],
    Issue,
  );
}
export async function applyIssues(
  db: DbExecutor,
  repo: RepositoryId,
  snap: SnapshotId,
  issues: Infer<typeof Issue>[],
  deleted: number[],
) {
  const timestamp = (iso: string) =>
    new Date(iso).toISOString().slice(0, 23).replace("T", " ");
  for (let offset = 0; offset < issues.length; offset += 100) {
    const batch = issues.slice(offset, offset + 100);
    const rows = batch.map((issue) => [
      issue.issueVersionId,
      repo,
      issue.issueNumber,
      timestamp(issue.createdAt),
      timestamp(issue.updatedAt),
      createHash("sha256")
        .update(JSON.stringify([issue.title, issue.body, issue.labels]))
        .digest("hex"),
      issue.title,
      issue.body,
      JSON.stringify(issue.labels),
    ]);
    await insertRows(
      db,
      "INSERT INTO issue_versions(id,repository_id,github_issue_number,github_created_at,github_updated_at,content_hash,title,body,labels_json)",
      rows,
      "id=id",
    );
    const keys = rows.map((row) => row.slice(0, 6));
    const matches = await queryRows(
      db,
      "SELECT id FROM issue_versions WHERE (id,repository_id,github_issue_number,github_created_at,github_updated_at,content_hash) IN (" +
        keys.map(() => "(?,?,?,?,?,?)").join(",") +
        ")",
      keys.flat(),
      z.object({ id: IssueVersionId }),
    );
    if (new Set(keys.map((k) => JSON.stringify(k))).size !== matches.length)
      throw new DomainError("Conflict", "Issue version conflict");
    await insertRows(
      db,
      "INSERT INTO snapshot_issues(snapshot_id,github_issue_number,issue_version_id)",
      batch.map((i) => [snap, i.issueNumber, i.issueVersionId]),
      "issue_version_id=VALUES(issue_version_id)",
    );
  }
  for (const n of deleted)
    await execAffecting(
      db,
      "DELETE FROM snapshot_issues WHERE snapshot_id=? AND github_issue_number=?",
      [snap, n],
    );
}
export async function history(db: DbExecutor, repo: RepositoryId, n: number) {
  return (
    await queryRows(
      db,
      "SELECT id FROM issue_versions WHERE repository_id=? AND github_issue_number=?",
      [repo, n],
      z.object({ id: IssueVersionId }),
    )
  ).map((r) => r.id);
}
export async function hasVersion(
  db: DbExecutor,
  snap: SnapshotId,
  id: IssueVersionId,
) {
  return (
    (
      await queryRows(
        db,
        "SELECT github_issue_number AS n FROM snapshot_issues WHERE snapshot_id=? AND issue_version_id=?",
        [snap, id],
        z.object({ n: z.number() }),
      )
    ).length === 1
  );
}

export const memberCleanup = "DELETE FROM snapshot_issues WHERE snapshot_id=?";
export const versionCleanup = "DELETE FROM issue_versions WHERE repository_id=?";

export async function versionSummaries(db: DbExecutor, ids: IssueVersionId[]) {
  if (!ids.length) return [];
  return queryRows(
    db,
    `SELECT id,github_issue_number AS issueNumber,title,LEFT(body,300) AS body FROM issue_versions WHERE id IN (${ids.map(() => "?")})`,
    ids,
    z.object({
      id: IssueVersionId,
      issueNumber: z.number(),
      title: z.string(),
      body: z.string(),
    }),
  );
}
