import { GraphNode } from "./graph.ts";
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
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
});
import { IssueTag, Cluster, ClusterMember, ViewCounts } from "./triage.ts";
export const ListedIssue = Issue.extend({
  conclusionStatus: z.string().nullable(),
  fileCount: z.coerce.number(),
  summary: z.string().nullable(),
  tags: IssueTag.array(),
  cluster: Cluster.nullable(),
});
export const ReportSummary = z.object({
  reportId: ReportId,
  conclusionStatus: z.string(),
  decisionVersion: z.number(),
  createdAt: z.string().nullable(),
});
export const ModuleSummary = z.object({
  key: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  files: z.coerce.number(),
  covered: z.coerce.number(),
});
export const IssuePage = z.object({
  availableTags: z.string().array(),
  modules: z.string().array(),
  moduleDetails: ModuleSummary.array(),
  counts: ViewCounts,
  items: ListedIssue.array(),
  nextCursor: z.string().nullable(),
});
export const IssueDetail = z.object({
  issue: Issue,
  nodes: GraphNode.array(),
  tags: IssueTag.array(),
  cluster: Cluster.nullable(),
  members: ClusterMember.array(),
  reports: ReportSummary.array(),
  reportIds: ReportId.array(),
  changedSinceSnapshot: z.boolean(),
});
