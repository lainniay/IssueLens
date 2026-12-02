import { z } from "zod";
import { GraphEntityKey, SnapshotId, positive } from "./ids.ts";

export const TagCategory = z.enum([
  "priority",
  "status",
  "test",
  "type",
  "module",
]);
export const TagOrigin = z.enum(["github", "ai_suggested", "verified"]);
export const BuiltinTag = z.enum([
  "priority:high",
  "priority:normal",
  "priority:low",
  "useless",
  "status:bug-confirmed",
  "status:implemented",
  "status:not-implemented",
  "status:needs-info",
  "test:covered",
  "test:missing",
  "type:bug",
  "type:feature",
  "type:question",
  "type:duplicate",
]);
export const ModuleKey = z
  .string()
  .max(64)
  .regex(/^module:[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const TagKey = z.union([BuiltinTag, ModuleKey]);
export function categoryOf(key: string): z.infer<typeof TagCategory> {
  if (key === "useless" || key.startsWith("priority:")) return "priority";
  if (key.startsWith("module:")) return "module";
  if (key.startsWith("test:")) return "test";
  if (key.startsWith("status:")) return "status";
  return "type";
}
export const SuggestedLabel = z
  .object({ tagKey: TagKey, category: TagCategory, reason: z.string().min(1) })
  .refine((t) => categoryOf(t.tagKey) === t.category);
export const IssueTag = z.object({
  tagKey: z.string(),
  category: TagCategory,
  origin: TagOrigin,
  rationale: z.string().nullable(),
});
export const IssueListView = z.enum([
  "focus",
  "clusters",
  "missing_tests",
  "useless",
  "all",
]);
export const ViewCounts = z.object({
  focus: z.coerce.number(),
  clusters: z.coerce.number(),
  missing_tests: z.coerce.number(),
  useless: z.coerce.number(),
  all: z.coerce.number(),
});
export const Cluster = z.object({
  title: z.string(),
  summary: z.string(),
  canonicalIssueNumber: positive,
  memberCount: z.coerce.number(),
});
export const ClusterMember = z.object({
  issueNumber: positive,
  title: z.string(),
  reason: z.string().nullable(),
});
export const IssueTagMutation = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("accept_suggested"),
      tagKey: TagKey.optional(),
    }),
    z.object({ action: z.literal("add"), tagKey: TagKey }),
    z.object({
      action: z.literal("remove"),
      tagKey: z.string().min(1).max(64),
    }),
  ])
  .and(z.object({ snapshotId: SnapshotId }));
export const FileCandidates = z.object({
  items: z.array(
    z.object({
      hasModuleTests: z
        .union([z.boolean(), z.literal(1), z.literal(0)])
        .transform(Boolean),
      url: z.string().url().optional(),
      key: GraphEntityKey,
      path: z.string(),
      summary: z.string().nullable(),
      moduleKey: z.string().nullable(),
      moduleSummary: z.string().nullable(),
      distance: z.number(),
    }),
  ),
});
export const TriageResult = z.object({
  tags: z.array(
    z.object({ issueNumber: positive, labels: SuggestedLabel.array() }),
  ),
  clusters: z.array(
    z.object({
      canonical: positive,
      title: z.string().min(1).max(255),
      summary: z.string().min(1),
      moduleKey: ModuleKey.nullable(),
      duplicates: z
        .array(z.object({ issueNumber: positive, reason: z.string().min(1) }))
        .min(1),
    }),
  ),
});
export const CandidatePair = z.object({
  first: positive,
  second: positive,
  similarity: z.number(),
});

export const FilePreviewQuery = z.object({
  snapshotId: SnapshotId,
  key: GraphEntityKey,
});
export const FilePreview = z.object({
  snippet: z.string().nullable(),
  path: z.string(),
  url: z.string().url(),
  truncated: z.boolean(),
});
