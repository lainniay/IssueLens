import { z } from "zod";
import {
  IssueVersionId,
  ReportId,
  RepositoryId,
  SnapshotId,
  positive,
} from "./ids.ts";
export const Address = z.object({
  repositoryId: RepositoryId,
  issueNumber: positive,
  snapshotId: SnapshotId.optional(),
});
export const Issue = z.object({
  issueNumber: positive,
  issueVersionId: IssueVersionId,
  title: z.string(),
  body: z.string(),
  labels: z.array(z.string()),
  createdAt: z.string().datetime({offset:true}),
  updatedAt: z.string().datetime({offset:true}),
});
export const IssuePage = z.object({
  items: Issue.array(),
  nextCursor: z.string().nullable(),
});
export const IssueDetail = z.object({
  issue: Issue,
  reportIds: ReportId.array(),
  changedSinceSnapshot: z.boolean(),
});
