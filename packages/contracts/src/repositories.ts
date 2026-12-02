import { z } from "zod";
import { RepositoryId, SnapshotId, TaskId, count } from "./ids.ts";
export const Repository = z.object({
  repositoryId: RepositoryId,
  analysisTaskId: TaskId.nullable().optional(),
  githubUrl: z.string().url(),
  snapshotId: SnapshotId.nullable(),
});
export const ImportRepository = Repository.pick({ githubUrl: true });
export const Health = z.object({
  version: z.string(),
  tenant: z.string(),
  snapshots: count,
  vectors: count,
  fileVectors: count.optional(),
  queued: count,
});
export const SnapshotInfo = z.object({
  snapshotId: SnapshotId,
  headSha: z.string(),
  publishedAt: z.string(),
  issueCount: count,
});
