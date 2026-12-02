import { z } from "zod";

export const RepositoryId = z.string().uuid().brand<"RepositoryId">();
export type RepositoryId = z.infer<typeof RepositoryId>;
export const SnapshotId = z.string().uuid().brand<"SnapshotId">();
export type SnapshotId = z.infer<typeof SnapshotId>;
export const IssueVersionId = z.string().uuid().brand<"IssueVersionId">();
export type IssueVersionId = z.infer<typeof IssueVersionId>;
export const TaskId = z.string().uuid().brand<"TaskId">();
export type TaskId = z.infer<typeof TaskId>;
export const AttemptId = z.string().uuid().brand<"AttemptId">();
export type AttemptId = z.infer<typeof AttemptId>;
export const LeaseToken = z.string().uuid().brand<"LeaseToken">();
export type LeaseToken = z.infer<typeof LeaseToken>;
export const EvidenceId = z.string().uuid().brand<"EvidenceId">();
export type EvidenceId = z.infer<typeof EvidenceId>;
export const ReportId = z.string().uuid().brand<"ReportId">();
export type ReportId = z.infer<typeof ReportId>;
export const DecisionId = z.string().uuid().brand<"DecisionId">();
export type DecisionId = z.infer<typeof DecisionId>;

export const GraphEntityKey = z
  .string()
  .regex(/^(issue|pr|commit|file|module|test|symbol):.+$/)
  .brand<"GraphEntityKey">();
export type GraphEntityKey = z.infer<typeof GraphEntityKey>;
export const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const count = z.number().int().nonnegative();
export const positive = z.number().int().positive();
export function assertNever(value: never): never {
  throw new Error("Unexpected variant: " + String(value));
}
