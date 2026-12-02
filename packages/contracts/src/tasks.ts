import { z } from "zod";
import {
  AttemptId,
  RepositoryId,
  TaskId,
  SnapshotId,
  positive,
  count,
} from "./ids.ts";
export const maxAttempts = 3;
export const AttemptBudgetLimits = {
  maxTurns: 6,
  maxFiles: 12,
  maxBytes: 96 * 1024,
} as const;
export const AttemptUsageSchema = z.object({
  turns: count,
  files: count,
  bytes: count,
  tokens: count.nullable(),
});
export const SnapshotUsage = AttemptUsageSchema.extend({
  attempts: count,
  reviews: count,
});
const failure = z.object({ code: z.string(), message: z.string() });
export const AttemptFailureSchema = z.discriminatedUnion("retryable", [
  failure.extend({ retryable: z.literal(true) }),
  failure.extend({ retryable: z.literal(false) }),
]);
const task = z.object({
  repositoryId: RepositoryId,
  idempotencyKey: z.string().min(1),
});
export const TaskSpec = z.discriminatedUnion("type", [
  task
    .extend({ type: z.literal("scan"), params: z.object({}).strict() })
    .strict(),
  task
    .extend({
      type: z.literal("review"),
      params: z
        .object({ issueNumber: positive, snapshotId: SnapshotId.optional() })
        .strict(),
    })
    .strict(),
]);
export type TaskSpec = z.infer<typeof TaskSpec>;
export const TaskReceipt = z.object({ taskId: TaskId });
export const AnalysisStage = z.number().int().min(1).max(4);
export const TaskView = TaskReceipt.extend({
  status: z.enum(["queued", "leased", "reviewing", "succeeded", "failed"]),
  analysis: z
    .object({
      stage: AnalysisStage,
      stageDone: count.optional(),
      stageTotal: count.optional(),
      total: count,
      completed: count,
      failed: count,
      error: z.string().nullable(),
    })
    .nullable()
    .optional(),
  attempts: z.array(
    z.object({
      attemptId: AttemptId,
      status: z.string(),
      usage: AttemptUsageSchema,
      failure: AttemptFailureSchema.nullable(),
    }),
  ),
});
