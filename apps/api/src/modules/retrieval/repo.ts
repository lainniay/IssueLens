import { z } from "zod";
import { queryRows, type DbExecutor } from "../../db/client.ts";
export async function vectorCount(db: DbExecutor) {
  const rows = await queryRows(
    db,
    "SELECT COUNT(*) AS total FROM issue_embeddings",
    [],
    z.object({ total: z.coerce.number().int() }),
  );
  return rows.reduce((sum, row) => sum + row.total, 0);
}

import {
  Candidate,
  type CandidateQuery,
  IssueVersionId,
  type RepositoryId,
  type Delta,
  type Infer,
} from "@issuelens/contracts";
import { insertRows } from "../../db/client.ts";
import { DomainError } from "../../http/errors.ts";
export async function writeVectors(
  db: DbExecutor,
  repo: RepositoryId,
  vectors: Infer<typeof Delta>["vectors"],
) {
  await insertRows(
    db,
    "INSERT INTO issue_embeddings(repository_id,issue_version_id,model_version,embedding)",
    vectors.map((v) => [
      repo,
      v.issueVersionId,
      v.modelVersion,
      JSON.stringify(v.embedding),
    ]),
    "issue_version_id=VALUES(issue_version_id)",
  );
}
const hit = z.object({ id: IssueVersionId, distance: z.coerce.number() });
export async function embedding(
  db: DbExecutor,
  repo: RepositoryId,
  id: IssueVersionId,
) {
  const [row] = await queryRows(
    db,
    "SELECT embedding AS vec,model_version AS model FROM issue_embeddings WHERE repository_id=? AND issue_version_id=? ORDER BY model_version LIMIT 1",
    [repo, id],
    z.object({ vec: z.string(), model: z.string() }),
  );
  if (!row) throw new DomainError("NotFound", "Issue embedding not found");
  return row;
}
export async function rankCandidates(
  db: DbExecutor,
  input: Infer<typeof CandidateQuery>,
  vec: string,
  model: string,
) {
  const cutoff = input.createdBefore ?? "9999-12-31T23:59:59Z";
  const date = new Date(cutoff).toISOString().slice(0, 23).replace("T", " ");
  const membership =
    "m.snapshot_id=? AND m.github_issue_number<>? AND m.github_created_at<? AND m.github_updated_at<=?";
  const scope = [input.snapshotId, input.issueNumber, date, date];
  const fields =
    "m.github_issue_number AS issueNumber,m.title,m.issue_version_id AS issueVersionId";
  const ranked = Candidate.omit({ similarity: true });
  const exact = () =>
    queryRows(
      db,
      `SELECT ${fields},cosine_distance(e.embedding,?) AS distance FROM retrieval_members m JOIN issue_embeddings e ON e.issue_version_id=m.issue_version_id WHERE ${membership} AND e.repository_id=? AND e.model_version=? ORDER BY distance,m.github_issue_number LIMIT ?`,
      [vec, ...scope, input.repositoryId, model, input.limit],
      ranked,
    );
  async function approximate() {
    const hits = await queryRows(
      db,
      "SELECT issue_version_id AS id,cosine_distance(embedding,?) AS distance FROM issue_embeddings WHERE repository_id=? AND model_version=? ORDER BY cosine_distance(embedding,?) APPROXIMATE LIMIT ?",
      [vec, input.repositoryId, model, vec, input.limit * 4],
      hit,
    );
    if (!hits.length) return [];
    const members = await queryRows(
      db,
      `SELECT ${fields} FROM retrieval_members m WHERE ${membership} AND m.issue_version_id IN (${hits.map(() => "?").join(",")})`,
      [...scope, ...hits.map((h) => h.id)],
      ranked.omit({ distance: true }),
    );
    const distances = new Map(hits.map((h) => [h.id, h.distance]));
    return members
      .map((m) => ({ ...m, distance: distances.get(m.issueVersionId)! }))
      .sort((a, b) => a.distance - b.distance || a.issueNumber - b.issueNumber)
      .slice(0, input.limit);
  }
  const rawRows = input.mode === "exact" ? await exact() : await approximate();
  let usedFallback = false;
  if (input.mode !== "exact" && rawRows.length < input.limit) {
    const count = await queryRows(
      db,
      "SELECT COUNT(*) AS n FROM retrieval_members m WHERE " + membership,
      scope,
      z.object({ n: z.coerce.number() }),
    );
    usedFallback = rawRows.length < count[0]!.n;
  }
  const scored = (rows: typeof rawRows) =>
    rows.map((r) => ({ ...r, similarity: 1 - r.distance }));
  const raw = scored(rawRows);
  return {
    raw,
    items: usedFallback ? scored(await exact()) : raw,
    usedFallback,
    modelVersion: model,
  };
}

import {
  CandidatePair,
  FileCandidates,
  type SnapshotId,
} from "@issuelens/contracts";
export async function writeFiles(
  db: DbExecutor,
  repo: RepositoryId,
  snap: SnapshotId,
  files: NonNullable<Infer<typeof Delta>["fileVectors"]>,
) {
  await insertRows(
    db,
    "INSERT INTO file_embeddings(repository_id,snapshot_id,entity_key,model_version,embedding)",
    files.map((f) => [
      repo,
      snap,
      f.key,
      f.modelVersion,
      JSON.stringify(f.embedding),
    ]),
    "embedding=VALUES(embedding)",
  );
}
export async function rankRelatedFiles(
  db: DbExecutor,
  snap: SnapshotId,
  vec: string,
  model: string,
  limit: number,
  issueNumber: number,
) {
  const file = FileCandidates.shape.items.element;
  const linked = await queryRows(
    db,
    "SELECT file_key AS `key` FROM linked_issue_files WHERE snapshot_id=? AND issue_key=? ORDER BY file_key LIMIT ?",
    [snap, "issue:" + issueNumber, limit],
    file.pick({ key: true }),
  );
  const distances = new Map(linked.map(({ key }) => [key, 0]));
  if (distances.size < limit) {
    const ranked = await queryRows(
      db,
      "SELECT entity_key AS `key`,cosine_distance(embedding,?) AS distance FROM file_embeddings WHERE snapshot_id=? AND model_version=? ORDER BY cosine_distance(embedding,?) APPROXIMATE LIMIT ?",
      [vec, snap, model, vec, limit],
      file.pick({ key: true, distance: true }),
    );
    ranked.sort(
      (a, b) => a.distance - b.distance || a.key.localeCompare(b.key),
    );
    for (const { key, distance } of ranked) {
      if (!distances.has(key)) distances.set(key, distance);
      if (distances.size === limit) break;
    }
  }
  if (!distances.size) return { items: [] };
  // Enrich the bounded result set after ANN ranking so the optimizer cannot expand the graph view across the vector index.
  const keys = [...distances.keys()];
  const metadata = await queryRows(
    db,
    "SELECT m.entity_key AS `key`,m.label AS path,m.summary,m.module_key AS moduleKey,m.module_summary AS moduleSummary,m.covered AS hasModuleTests FROM pinned_files m WHERE m.snapshot_id=? AND m.entity_key IN (" +
      keys.map(() => "?").join(",") +
      ")",
    [snap, ...keys],
    file.omit({ distance: true }),
  );
  const byKey = new Map(metadata.map((row) => [row.key, row]));
  return {
    items: keys.flatMap((key) => {
      const row = byKey.get(key);
      return row ? [{ ...row, distance: distances.get(key)! }] : [];
    }),
  };
}
export async function candidatePairs(
  db: DbExecutor,
  repo: RepositoryId,
  issues: { issueVersionId: IssueVersionId; issueNumber: number }[],
) {
  const pairs = new Map<string, Infer<typeof CandidatePair>>();
  const numbers = new Map(issues.map((i) => [i.issueVersionId, i.issueNumber]));
  for (const issue of issues) {
    const { vec, model } = await embedding(db, repo, issue.issueVersionId);
    const hits = await queryRows(
      db,
      "SELECT issue_version_id AS id,cosine_distance(embedding,?) AS distance FROM issue_embeddings WHERE repository_id=? AND model_version=? ORDER BY cosine_distance(embedding,?) APPROXIMATE LIMIT 12",
      [vec, repo, model, vec],
      hit,
    );
    for (const h of hits) {
      const n = numbers.get(h.id);
      if (!n || n === issue.issueNumber || h.distance > 0.52) continue;
      const first = Math.min(n, issue.issueNumber),
        second = Math.max(n, issue.issueNumber);
      pairs.set(first + "/" + second, {
        first,
        second,
        similarity: 1 - h.distance,
      });
    }
  }
  return [...pairs.values()].sort((a, b) => b.similarity - a.similarity);
}

export const snapshotFileCleanup = "DELETE FROM file_embeddings WHERE snapshot_id=?";
export const vectorCleanup = "DELETE FROM issue_embeddings WHERE repository_id=?";

export async function fileCount(db: DbExecutor) {
  const [r] = await queryRows(
    db,
    "SELECT COUNT(*) AS n FROM file_embeddings",
    [],
    z.object({ n: z.coerce.number() }),
  );
  return r!.n;
}
