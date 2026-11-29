import { z } from "zod";
import {
  AttemptId,
  EvidenceId,
  GraphEntityKey,
  IssueVersionId,
  LeaseToken,
  SnapshotId,
  TaskId,
  positive,
  sha,
} from "./ids.ts";
import { GraphNode, GraphEdge } from "./graph.ts";
import { Issue } from "./issues.ts";
import { AttemptUsageSchema, AttemptFailureSchema, TaskSpec } from "./tasks.ts";
import { EvidenceInput } from "./evidence.ts";
import { ExecutionMode, ReviewOutput } from "./reviews.ts";
export const Lease = z.object({
  taskId: TaskId,
  attemptId: AttemptId,
  leaseToken: LeaseToken,
});
export const Claim = Lease.extend({
  spec: TaskSpec,
  snapshotId: SnapshotId,
  issueVersionId: IssueVersionId.nullable(),
  hasPublishedSnapshot: z.boolean(),
  githubUrl: z.string(),
  cursor: z.string().nullable().optional(),
  headSha: sha.nullable(),
}).nullable();
export const Heartbeat = Lease.extend({ usage: AttemptUsageSchema });
export const Delta = Lease.extend({
  batch: positive,
  issues: Issue.array(),
  deletedIssues: positive.array(),
  nodes: GraphNode.array(),
  edges: GraphEdge.array(),
  deletedNodes: GraphEntityKey.array(),
  deletedEdges: GraphEdge.array(),
  vectors: z.array(
    z.object({
      issueVersionId: IssueVersionId,
      modelVersion: z.string(),
      embedding: z.number().array().length(1024),
    }),
  ),
});
export const Publish = Lease.extend({
  headSha: sha,
  batches: positive,
  cursor: z.string(),
  coverageGaps: z.string().array(),
});
export const RegisterEvidence = Lease.extend({ evidence: EvidenceInput });
export const EvidenceReceipt = z.object({ evidenceId: EvidenceId });
export const Deliver = Heartbeat.extend({
  executionMode: ExecutionMode,
  report: ReviewOutput,
});
export const Fail = Heartbeat.extend({ failure: AttemptFailureSchema });
export const Ack = z.object({ ok: z.literal(true) });
