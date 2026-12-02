import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  Issue,
  ModuleSummary,
  Cluster,
  ClusterMember,
  IssueTag,
  ViewCounts,
  categoryOf,
  type IssueListView,
  type IssueTagMutation,
  type TriageResult,
  type SnapshotId,
  type RepositoryId,
  type Infer,
  type SuggestedLabel,
} from "@issuelens/contracts";
import {
  execAffecting,
  queryRows,
  insertRows,
  type DbExecutor,
} from "../../db/client.ts";

const columns =
  "v.github_issue_number AS issueNumber,v.id AS issueVersionId,v.title,v.body,v.labels_json AS labels,DATE_FORMAT(v.github_created_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS createdAt,DATE_FORMAT(v.github_updated_at,'%Y-%m-%dT%H:%i:%s.%fZ') AS updatedAt";
const clusterFields =
  "cluster_title AS title,cluster_summary AS summary,canonical_issue_number AS canonicalIssueNumber,member_count AS memberCount";
const predicates = {
  focus:
    "useless=0 AND (member_count<2 OR canonical_issue_number=v.github_issue_number)",
  clusters: "member_count>=2 AND canonical_issue_number=v.github_issue_number",
  missing_tests: "missing_tests=1",
  useless: "useless=1",
  all: "1=1",
};
export async function tagsFor(
  db: DbExecutor,
  snap: SnapshotId,
  numbers: number[],
) {
  if (!numbers.length) return [];
  return queryRows(
    db,
    `SELECT github_issue_number AS issueNumber,tag_key AS tagKey, category,origin,rationale FROM issue_tags WHERE snapshot_id=? AND github_issue_number IN (${numbers.map(() => "?")}) ORDER BY tag_key`,
    [snap, ...numbers],
    IssueTag.extend({ issueNumber: z.number() }),
  );
}
export async function triagePage(
  db: DbExecutor,
  snap: SnapshotId,
  q: {
    q: string;
    label: string;
    tag: string;
    status: string;
    module: string;
    view: Infer<typeof IssueListView>;
    cursor: number;
  },
) {
  const where = ["v.snapshot_id=?"];
  const args: (string | number)[] = [snap];
  if (q.q) {
    where.push("(v.title LIKE ? OR v.body LIKE ? OR v.cluster_summary LIKE ?)");
    args.push(...Array<string>(3).fill("%" + q.q + "%"));
  }
  for (const key of [q.tag, q.module])
    if (key) {
      where.push(
        "EXISTS(SELECT 1 FROM issue_tags t WHERE t.snapshot_id=v.snapshot_id AND t.github_issue_number=v.github_issue_number AND t.tag_key=?)",
      );
      args.push(key);
    }
  if (q.label) {
    where.push("JSON_CONTAINS(v.labels_json,JSON_QUOTE(?))");
    args.push(q.label);
  }
  if (q.status === "unreviewed") where.push("r.conclusion_status IS NULL");
  else if (q.status) {
    where.push("r.conclusion_status=?");
    args.push(q.status);
  }
  const from =
    " FROM triage_issues v LEFT JOIN issue_review_status r ON r.snapshot_id=v.snapshot_id AND r.issue_version_id=v.id WHERE " +
    where.join(" AND ");
  const [counts] = await queryRows(
    db,
    "SELECT " +
      Object.entries(predicates)
        .map(
          ([key, p]) =>
            "COUNT(CASE WHEN " + p + " THEN 1 END) AS `" + key + "`",
        )
        .join(",") +
      from,
    args,
    ViewCounts,
  );
  const rows = await queryRows(
    db,
    "SELECT " +
      columns +
      ",cluster_title,cluster_summary,canonical_issue_number,member_count,r.conclusion_status AS conclusionStatus,r.summary," +
      "(SELECT COUNT(*) FROM linked_issue_files f WHERE f.snapshot_id=v.snapshot_id AND f.issue_key=CONCAT('issue:',v.github_issue_number)) AS fileCount" +
      from +
      " AND (" +
      predicates[q.view] +
      ") AND v.github_issue_number>? ORDER BY v.github_issue_number LIMIT 51",
    [...args, q.cursor],
    Issue.extend({
      conclusionStatus: z.string().nullable(),
      summary: z.string().nullable(),
      fileCount: z.coerce.number(),
      cluster_title: z.string().nullable(),
      cluster_summary: z.string().nullable(),
      canonical_issue_number: z.number().nullable(),
      member_count: z.coerce.number(),
    }),
  );
  const page = rows.slice(0, 50);
  const tags = await tagsFor(
    db,
    snap,
    page.map((r) => r.issueNumber),
  );
  const modules = await queryRows(
    db,
    "SELECT module_key AS `key`,title,summary,files,covered FROM module_coverage WHERE snapshot_id=? ORDER BY title",
    [snap],
    ModuleSummary,
  );
  const availableTags = await queryRows(
    db,
    "SELECT DISTINCT tag_key AS name FROM issue_tags WHERE snapshot_id=? AND category<>'module' ORDER BY name",
    [snap],
    z.object({ name: z.string() }),
  );
  return {
    availableTags: availableTags.map((t) => t.name),
    modules: modules.map((m) => m.key),
    moduleDetails: modules,
    items: page.map(
      ({
        canonical_issue_number,
        member_count,
        cluster_title,
        cluster_summary,
        ...issue
      }) => ({
        ...issue,
        tags: tags.filter((t) => t.issueNumber === issue.issueNumber),
        cluster:
          canonical_issue_number && member_count >= 2
            ? {
                title: cluster_title!,
                summary: cluster_summary!,
                canonicalIssueNumber: canonical_issue_number,
                memberCount: member_count,
              }
            : null,
      }),
    ),
    counts: counts!,
    nextCursor: rows.length > 50 ? String(page.at(-1)!.issueNumber) : null,
  };
}
export async function clusterDetail(
  db: DbExecutor,
  snap: SnapshotId,
  n: number,
) {
  const [cluster] = await queryRows(
    db,
    "SELECT " +
      clusterFields +
      " FROM triage_issues WHERE snapshot_id=? AND github_issue_number=? AND member_count>=2",
    [snap, n],
    Cluster,
  );
  const members = cluster
    ? await queryRows(
        db,
        "SELECT v.github_issue_number AS issueNumber,v.title,m.reason FROM triage_issues v JOIN issue_cluster_members m ON m.cluster_id=v.cluster_id AND m.github_issue_number=v.github_issue_number WHERE v.snapshot_id=? AND v.canonical_issue_number=? ORDER BY v.github_issue_number",
        [snap, cluster.canonicalIssueNumber],
        ClusterMember,
      )
    : [];
  return {
    cluster: cluster ?? null,
    members,
    tags: await tagsFor(db, snap, [n]),
  };
}
export async function cloneVerified(
  db: DbExecutor,
  parent: SnapshotId,
  id: SnapshotId,
) {
  await execAffecting(
    db,
    "INSERT INTO issue_tags(snapshot_id,github_issue_number,tag_key,category,origin,rationale) SELECT ?,github_issue_number,tag_key,category,origin,rationale FROM issue_tags t WHERE t.snapshot_id=? AND t.origin='verified' AND EXISTS (SELECT 1 FROM triage_issues v WHERE v.snapshot_id=? AND v.github_issue_number=t.github_issue_number) ON DUPLICATE KEY UPDATE origin='verified',rationale=VALUES(rationale)",
    [id, parent, id],
  );
}
export async function writeSuggestions(
  db: DbExecutor,
  snap: SnapshotId,
  n: number,
  labels: Infer<typeof SuggestedLabel>[],
) {
  await insertRows(
    db,
    "INSERT INTO issue_tags(snapshot_id,github_issue_number,tag_key,category,origin,rationale)",
    labels.map((t) => [
      snap,
      n,
      t.tagKey,
      t.category,
      "ai_suggested",
      t.reason,
    ]),
    "rationale=IF(origin='ai_suggested',VALUES(rationale),rationale)",
  );
}
export async function mutateTag(
  db: DbExecutor,
  n: number,
  i: Infer<typeof IssueTagMutation>,
) {
  const args = [i.snapshotId, n];
  if (i.action === "accept_suggested") {
    await execAffecting(
      db,
      "UPDATE issue_tags SET origin='verified',updated_at=NOW(3) WHERE snapshot_id=? AND github_issue_number=? AND origin='ai_suggested'" +
        (i.tagKey ? " AND tag_key=?" : ""),
      i.tagKey ? [...args, i.tagKey] : args,
    );
  } else if (i.action === "remove")
    await execAffecting(
      db,
      "DELETE FROM issue_tags WHERE snapshot_id=? AND github_issue_number=? AND tag_key=?",
      [...args, i.tagKey],
    );
  else
    await execAffecting(
      db,
      "INSERT INTO issue_tags(snapshot_id,github_issue_number,tag_key,category,origin) VALUES(?,?,?,?,'verified') ON DUPLICATE KEY UPDATE origin='verified',updated_at=NOW(3)",
      [...args, i.tagKey, categoryOf(i.tagKey)],
    );
}
export async function openIssues(db: DbExecutor, snap: SnapshotId) {
  return queryRows(
    db,
    "SELECT " +
      columns +
      " FROM triage_issues v WHERE snapshot_id=? ORDER BY github_issue_number",
    [snap],
    Issue,
  );
}
export async function saveTriage(
  db: DbExecutor,
  repo: RepositoryId,
  snap: SnapshotId,
  model: string,
  r: Infer<typeof TriageResult>,
  pairs: Map<string, number>,
) {
  await execAffecting(db, "DELETE FROM issue_clusters WHERE snapshot_id=?", [
    snap,
  ]);
  for (const t of r.tags)
    await writeSuggestions(db, snap, t.issueNumber, t.labels);
  for (const c of r.clusters) {
    const id = randomUUID();
    await execAffecting(
      db,
      "INSERT INTO issue_clusters(id,repository_id,snapshot_id,canonical_issue_number,title,summary,module_key,model_version) VALUES(?,?,?,?,?,?,?,?)",
      [id, repo, snap, c.canonical, c.title, c.summary, c.moduleKey, model],
    );
    await insertRows(
      db,
      "INSERT INTO issue_cluster_members(cluster_id,snapshot_id,github_issue_number,role,reason,similarity)",
      [
        [id, snap, c.canonical, "canonical", null, null],
        ...c.duplicates.map((d) => [
          id,
          snap,
          d.issueNumber,
          "duplicate",
          d.reason,
          pairs.get(
            [c.canonical, d.issueNumber].sort((a, b) => a - b).join("/"),
          ) ?? null,
        ]),
      ],
      "reason=VALUES(reason)",
    );
  }
}

export const triageCleanup = [
  "DELETE FROM issue_cluster_members WHERE snapshot_id=?",
  "DELETE FROM issue_clusters WHERE snapshot_id=?",
  "DELETE FROM issue_tags WHERE snapshot_id=?",
] as const;

export async function syncGithubTags(
  db: DbExecutor,
  snap: SnapshotId,
  issues: Infer<typeof Issue>[],
) {
  if (!issues.length) return;
  await execAffecting(
    db,
    `DELETE FROM issue_tags WHERE snapshot_id=? AND origin='github' AND github_issue_number IN (${issues.map(() => "?")})`,
    [snap, ...issues.map((i) => i.issueNumber)],
  );
  await insertRows(
    db,
    "INSERT INTO issue_tags(snapshot_id,github_issue_number,tag_key,category,origin,rationale)",
    issues.flatMap((i) =>
      i.labels.map((tag) => [
        snap,
        i.issueNumber,
        tag,
        categoryOf(tag),
        "github",
        null,
      ]),
    ),
    "origin=IF(origin='verified',origin,'github')",
  );
}
