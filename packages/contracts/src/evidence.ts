import { z } from "zod";
import {
  AttemptId,
  EvidenceId,
  GraphEntityKey,
  IssueVersionId,
  RepositoryId,
  SnapshotId,
  positive,
  sha,
} from "./ids.ts";
const base = z.object({ digestHash: z.string().regex(/^[a-f0-9]{64}$/) });
const source = base
  .extend({
    evidenceKind: z.literal("source_span"),
    commitSha: sha,
    blobSha: sha,
    path: z.string().min(1),
    startLine: positive,
    endLine: positive,
    snippet: z.string().optional(),
    snippetRef: z.string().optional(),
  })
  .strict();
const event = base
  .extend({
    evidenceKind: z.literal("repo_event"),
    ref: z.discriminatedUnion("eventType", [
      z.object({
        eventType: z.literal("issue"),
        issueVersionId: IssueVersionId,
      }),
      z.object({
        eventType: z.literal("pr"),
        entityKey: GraphEntityKey,
        refVersion: z.string().min(1),
      }),
      z.object({
        eventType: z.literal("commit"),
        entityKey: GraphEntityKey,
        refVersion: sha,
      }),
    ]),
  })
  .strict();
const ci = base
  .extend({
    evidenceKind: z.literal("ci_run"),
    provider: z.string(),
    runId: z.string(),
    runAttempt: positive,
    headSha: sha,
    checkOrTestKey: z.string().optional(),
  })
  .strict();
export const EvidenceInput = z
  .discriminatedUnion("evidenceKind", [
    source,
    event,
    ci,
    base
      .extend({
        evidenceKind: z.literal("code_query"),
        commitSha: sha,
        tool: z.enum([
          "list_files",
          "search_code",
          "inspect_manifests",
          "find_symbol",
          "get_symbol_references",
        ]),
        query: z.string(),
        paths: z.string().array(),
      })
      .strict(),
  ])
  .refine(
    (e) =>
      e.evidenceKind !== "source_span" ||
      (e.endLine >= e.startLine &&
        (e.snippet !== undefined || e.snippetRef !== undefined)),
    "Invalid source span",
  );
export const EvidenceRecordSchema = z.object({
  eventSummary: z
    .object({ issueNumber: positive, title: z.string(), body: z.string() })
    .optional(),
  evidenceId: EvidenceId,
  repositoryId: RepositoryId,
  snapshotId: SnapshotId,
  attemptId: AttemptId,
  evidence: EvidenceInput,
});
export type EvidenceRecord = z.infer<typeof EvidenceRecordSchema>;
const cite = z.object({ evidenceId: EvidenceId });
export const ReportCitationSchema = z
  .discriminatedUnion("evidenceKind", [
    cite
      .extend({
        evidenceKind: z.literal("source_span"),
        citedStartLine: positive.optional(),
        citedEndLine: positive.optional(),
      })
      .strict(),
    cite.extend({ evidenceKind: z.literal("ci_run") }).strict(),
    cite.extend({ evidenceKind: z.literal("repo_event") }).strict(),
  ])
  .refine(
    (c) =>
      c.evidenceKind !== "source_span" ||
      (c.citedStartLine === undefined
        ? c.citedEndLine === undefined
        : c.citedEndLine !== undefined && c.citedEndLine >= c.citedStartLine),
  );
