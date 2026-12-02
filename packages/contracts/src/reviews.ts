import { z } from "zod";
import { SnapshotId, DecisionId, ReportId, count, positive } from "./ids.ts";
import { EvidenceRecordSchema, ReportCitationSchema } from "./evidence.ts";
import { AttemptUsageSchema } from "./tasks.ts";
export const ReviewConclusionStatus = z.enum([
  "verified",
  "partial",
  "not_found",
  "unknown",
]);
export const ExecutionMode = z.enum(["live", "offline_replay"]);
import { SuggestedLabel } from "./triage.ts";
export const ReviewOutput = z.object({
  suggestedLabels: SuggestedLabel.array().optional(),
  summary: z.string(),
  conclusionStatus: ReviewConclusionStatus,
  modules: z.string().array(),
  duplicates: z.array(z.object({ issueNumber: positive, reason: z.string() })),
  gaps: z.string().array(),
  citations: ReportCitationSchema.array(),
});
export const DecisionInput = z.object({
  action: z.enum(["accept", "override", "reject"]),
  labels: z.string().array(),
  rationale: z.string(),
  expectedVersion: count,
});
export const Decision = DecisionInput.extend({
  decisionId: DecisionId,
  version: positive,
});
export const ReviewView = ReviewOutput.extend({
  conclusionStatus: z.string(),
  reportId: ReportId,
  snapshotId: SnapshotId.optional(),
  executionMode: ExecutionMode.optional(),
  decisionVersion: count,
  latestDecision: Decision.nullable(),
  evidence: EvidenceRecordSchema.array(),
  usage: AttemptUsageSchema,
  changedSinceSnapshot: z.boolean().optional(),
});
