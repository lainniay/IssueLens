import { z } from "zod";
import {
  GraphNode,
  GraphEdge,
  type SnapshotId,
  type Infer,
  type Delta,
  type GraphQuery,
} from "@issuelens/contracts";
import {
  insertRows,
  execAffecting,
  queryRows,
  type DbExecutor,
} from "../../db/client.ts";
export async function applyGraph(
  db: DbExecutor,
  id: SnapshotId,
  batch: Infer<typeof Delta>,
) {
  const files = batch.fileVectors?.map((f) => f.key) ?? [];
  if (files.length)
    await execAffecting(
      db,
      `DELETE FROM graph_edges WHERE snapshot_id=? AND relation_type='owns_file' AND to_entity_key IN (${files.map(() => "?")})`,
      [id, ...files],
    );
  for (const e of batch.deletedEdges)
    await execAffecting(
      db,
      "DELETE FROM graph_edges WHERE snapshot_id=? AND from_entity_key=? AND to_entity_key=? AND relation_type=? AND origin=?",
      [id, e.from, e.to, e.relation, e.origin],
    );
  for (const key of batch.deletedNodes) {
    await execAffecting(
      db,
      "DELETE FROM graph_edges WHERE snapshot_id=? AND (from_entity_key=? OR to_entity_key=?)",
      [id, key, key],
    );
    await execAffecting(
      db,
      "DELETE FROM graph_entities WHERE snapshot_id=? AND entity_key=?",
      [id, key],
    );
  }
  await insertRows(
    db,
    "INSERT INTO graph_entities(snapshot_id,entity_key,label,summary,preview,preview_truncated)",
    batch.nodes.map((n) => [
      id,
      n.key,
      n.label,
      n.summary ?? null,
      n.preview ?? null,
      n.previewTruncated ?? false,
    ]),
    "label=VALUES(label),summary=VALUES(summary),preview=VALUES(preview),preview_truncated=VALUES(preview_truncated)",
  );
  await insertRows(
    db,
    "INSERT INTO graph_edges(snapshot_id,from_entity_key,to_entity_key,relation_type,origin)",
    batch.edges.map((e) => [id, e.from, e.to, e.relation, e.origin]),
    "origin=VALUES(origin)",
  );
}
export async function neighborhood(
  db: DbExecutor,
  input: Infer<typeof GraphQuery>,
) {
  const keys = new Set([input.entityKey]);
  const edges = new Map<string, Infer<typeof GraphEdge>>();
  let frontier = [input.entityKey],
    truncated = false;
  for (let depth = 0; depth < input.depth && frontier.length; depth++) {
    const slots = frontier.map(() => "?").join(",");
    const found = await queryRows(
      db,
      `SELECT from_entity_key AS \`from\`,to_entity_key AS \`to\`,relation_type AS relation,origin FROM graph_edges WHERE snapshot_id=? AND (from_entity_key IN (${slots}) OR to_entity_key IN (${slots})) ORDER BY from_entity_key,to_entity_key LIMIT ?`,
      [input.snapshotId, ...frontier, ...frontier, input.limit * 4 + 1],
      GraphEdge,
    );
    frontier = [];
    for (const edge of found) {
      for (const key of [edge.from, edge.to])
        if (!keys.has(key)) {
          if (keys.size === input.limit) {
            truncated = true;
            continue;
          }
          keys.add(key);
          frontier.push(key);
        }
      if (keys.has(edge.from) && keys.has(edge.to))
        edges.set(JSON.stringify(edge), edge);
    }
    if (found.length > input.limit * 4) truncated = true;
  }
  const nodes = await queryRows(
    db,
    `SELECT entity_key AS \`key\`,label,summary FROM graph_entities WHERE snapshot_id=? AND entity_key IN (${Array.from(keys, () => "?").join(",")})`,
    [input.snapshotId, ...keys],
    GraphNode,
  );
  return { nodes, edges: [...edges.values()], truncated };
}

export async function graphHasEntity(
  db: DbExecutor,
  snapshot: SnapshotId,
  key: string,
) {
  const rows = await queryRows(
    db,
    "SELECT entity_key AS `key` FROM graph_entities WHERE snapshot_id=? AND entity_key=?",
    [snapshot, key],
    GraphNode.pick({ key: true }),
  );
  return rows.length === 1;
}

export const graphCleanup = [
  "DELETE FROM graph_edges WHERE snapshot_id=?",
  "DELETE FROM graph_entities WHERE snapshot_id=?",
] as const;

export async function linkModules(
  db: DbExecutor,
  snap: SnapshotId,
  n: number,
  keys: string[],
) {
  for (const key of new Set(keys))
    await execAffecting(
      db,
      "INSERT INTO graph_edges(snapshot_id,from_entity_key,to_entity_key,relation_type,origin) SELECT ?,i.entity_key,m.entity_key,'belongs_to','inferred' FROM graph_entities i JOIN graph_entities m ON m.snapshot_id=i.snapshot_id WHERE i.snapshot_id=? AND i.entity_key=? AND m.entity_key=? ON DUPLICATE KEY UPDATE origin=VALUES(origin)",
      [snap, snap, "issue:" + n, key],
    );
}

export async function relatedNodes(
  db: DbExecutor,
  snap: SnapshotId,
  n: number,
  moduleKeys: string[],
) {
  const slots = moduleKeys.map(() => "?").join(",");
  return queryRows(
    db,
    `SELECT DISTINCT g.entity_key AS \`key\`,g.label,g.summary FROM graph_entities g WHERE g.snapshot_id=? AND (g.entity_key LIKE 'module:%' OR g.entity_key LIKE 'file:%' OR g.entity_key LIKE 'test:%') AND (
 EXISTS(SELECT 1 FROM graph_edges e WHERE e.snapshot_id=g.snapshot_id AND e.from_entity_key=? AND e.to_entity_key=g.entity_key)
 ${slots ? " OR g.entity_key IN (" + slots + ") OR EXISTS(SELECT 1 FROM graph_edges e WHERE e.snapshot_id=g.snapshot_id AND e.from_entity_key IN (" + slots + ") AND e.to_entity_key=g.entity_key AND e.relation_type='owns_file')" : ""})
 ORDER BY g.entity_key LIMIT 100`,
    [snap, "issue:" + n, ...moduleKeys, ...moduleKeys],
    GraphNode,
  );
}
export async function previewPath(
  db: DbExecutor,
  snap: SnapshotId,
  key: string,
) {
  const [row] = await queryRows(
    db,
    "SELECT label,preview,preview_truncated FROM graph_entities WHERE snapshot_id=? AND entity_key=? AND (entity_key LIKE 'file:%' OR entity_key LIKE 'test:%')",
    [snap, key],
    GraphNode.pick({ label: true }).extend({
      preview: z.string().nullable(),
      preview_truncated: z.coerce.boolean(),
    }),
  );
  return row;
}

export async function moduleKeys(db: DbExecutor, snap: SnapshotId) {
  return (
    await queryRows(
      db,
      "SELECT entity_key AS `key` FROM graph_entities WHERE snapshot_id=? AND entity_key LIKE 'module:%'",
      [snap],
      GraphNode.pick({ key: true }),
    )
  ).map((n) => n.key);
}

export async function linkFiles(
  db: DbExecutor,
  snap: SnapshotId,
  n: number,
  paths: string[],
) {
  if (!paths.length) return;
  await execAffecting(
    db,
    `INSERT INTO graph_edges(snapshot_id,from_entity_key,to_entity_key,relation_type,origin)
 SELECT snapshot_id,?,entity_key,'references','verified' FROM graph_entities WHERE snapshot_id=? AND (entity_key LIKE 'file:%' OR entity_key LIKE 'test:%') AND label IN (${paths.map(() => "?")})
 ON DUPLICATE KEY UPDATE origin='verified'`,
    ["issue:" + n, snap, ...paths],
  );
}
