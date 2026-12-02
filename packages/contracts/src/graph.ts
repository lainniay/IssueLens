import { z } from "zod";
import { GraphEntityKey, SnapshotId, positive } from "./ids.ts";
export const GraphQuery = z.object({
  snapshotId: SnapshotId,
  entityKey: GraphEntityKey,
  depth: positive.max(2),
  limit: positive.max(100),
});
export const GraphNode = z.object({
  key: GraphEntityKey,
  label: z.string(),
  summary: z.string().nullable().optional(),
});
export const GraphEdge = z.object({
  from: GraphEntityKey,
  to: GraphEntityKey,
  relation: z.string(),
  origin: z.enum(["explicit", "inferred", "verified"]),
});
export const Neighborhood = z.object({
  nodes: GraphNode.array(),
  edges: GraphEdge.array(),
  truncated: z.boolean(),
});
