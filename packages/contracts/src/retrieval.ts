import { z } from "zod";
import { Address } from "./issues.ts";
import { IssueVersionId, SnapshotId, positive } from "./ids.ts";
export const CandidateQuery = Address.extend({
  snapshotId: SnapshotId,
  limit: positive.max(100),
  mode: z.enum(["exact", "hnsw"]).optional(),
  createdBefore: z.string().datetime().optional(),
});
export const FileCandidatesQuery = CandidateQuery.pick({
  repositoryId: true,
  snapshotId: true,
  issueNumber: true,
  limit: true,
});
export const Candidate = z.object({
  issueVersionId: IssueVersionId,
  issueNumber: positive,
  title: z.string(),
  distance: z.number(),
  similarity: z.number(),
});
export const Candidates = z.object({
  items: Candidate.array(),
  raw: Candidate.array(),
  usedFallback: z.boolean(),
  modelVersion: z.string(),
});
