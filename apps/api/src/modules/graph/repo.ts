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
export async function cloneGraph(
  db: DbExecutor,
  parent: SnapshotId,
  id: SnapshotId,
) {
  await execAffecting(
    db,
    "INSERT INTO graph_entities(snapshot_id,entity_key,label) SELECT ?,entity_key,label FROM graph_entities WHERE snapshot_id=?",
    [id, parent],
  );
  await execAffecting(
    db,
    "INSERT INTO graph_edges(snapshot_id,from_entity_key,to_entity_key,relation_type,origin) SELECT ?,from_entity_key,to_entity_key,relation_type,origin FROM graph_edges WHERE snapshot_id=?",
    [id, parent],
  );
}
export async function applyGraph(
  db: DbExecutor,
  id: SnapshotId,
  batch: Infer<typeof Delta>,
) {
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
    "INSERT INTO graph_entities(snapshot_id,entity_key,label)",
    batch.nodes.map((n) => [id, n.key, n.label]),
    "label=VALUES(label)",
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
    `SELECT entity_key AS \`key\`,label FROM graph_entities WHERE snapshot_id=? AND entity_key IN (${Array.from(keys, () => "?").join(",")})`,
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
    "SELECT entity_key AS key FROM graph_entities WHERE snapshot_id=? AND entity_key=?",
    [snapshot, key],
    GraphNode.pick({ key: true }),
  );
  return rows.length === 1;
}
