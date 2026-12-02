import {
  Candidates,
  FilePreview,
  FilePreviewQuery,
  Ack,
  IssueTagMutation,
  FileCandidatesQuery,
  FileCandidates,
  SnapshotInfo,
  SnapshotUsage,
  IssueListView,
  CandidateQuery,
  Decision,
  DecisionInput,
  GraphQuery,
  Health,
  ImportRepository,
  IssueDetail,
  IssuePage,
  Neighborhood,
  Repository,
  ReviewView,
  TaskReceipt,
  TaskView,
  type Infer,
  type RepositoryId,
  SnapshotId,
  type TaskId,
  type TaskSpec,
  type ReportId,
} from "@issuelens/contracts";
import { transport, type ClientOptions } from "./transport.ts";

function query(values: Record<string, string | number | undefined>) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values))
    if (value !== undefined) params.set(name, String(value));
  return params.toString();
}
export function createPublicApiClient(options: ClientOptions) {
  const call = transport(options);
  return {
    repositories: () => call("repositories", Repository.array()),
    health: () => call("health", Health),
    importRepository: (input: Infer<typeof ImportRepository>) =>
      call("repositories", Repository, input),
    deleteRepository: (id: RepositoryId) =>
      call("repositories/" + id, Ack, undefined, undefined, "DELETE"),
    preview: (id: RepositoryId, input: Infer<typeof FilePreviewQuery>) =>
      call(`repositories/${id}/preview?${query(input)}`, FilePreview),
    files: (input: Infer<typeof FileCandidatesQuery>) =>
      call("retrieval/files", FileCandidates, input),
    tags: (
      id: RepositoryId,
      n: number,
      input: Infer<typeof IssueTagMutation>,
    ) => call(`repositories/${id}/issues/${n}/tags`, Ack, input),
    retryAnalysis: (repo: RepositoryId, parent: TaskId) =>
      call(`repositories/${repo}/analyses/${parent}/retry`, TaskReceipt, {}),
    reviewUsage: (repo: RepositoryId, snapshot: SnapshotId) =>
      call(`repositories/${repo}/snapshots/${snapshot}/usage`, SnapshotUsage),
    snapshots: (id: RepositoryId) =>
      call(`repositories/${id}/snapshots`, SnapshotInfo.array()),
    issues: (
      id: RepositoryId,
      filters: {
        snapshotId?: SnapshotId;
        status?: string;
        tag?: string;
        module?: string;
        view?: Infer<typeof IssueListView>;
        q?: string;
        label?: string;
        cursor?: string;
      },
    ) => call(`repositories/${id}/issues?${query(filters)}`, IssuePage),
    issue: (id: RepositoryId, number: number, snapshotId?: SnapshotId) =>
      call(
        `repositories/${id}/issues/${number}?${query({ snapshotId })}`,
        IssueDetail,
      ),
    enqueue: (spec: TaskSpec) =>
      call("tasks", TaskReceipt, spec, spec.idempotencyKey),
    task: (id: TaskId) => call("tasks/" + id, TaskView),
    candidates: (input: Infer<typeof CandidateQuery>) =>
      call("retrieval/candidates", Candidates, input),
    graph: (input: Infer<typeof GraphQuery>) =>
      call("graph/neighborhood?" + query(input), Neighborhood),
    report: (id: ReportId) => call("reviews/" + id, ReviewView),
    decide: (id: ReportId, input: Infer<typeof DecisionInput>) =>
      call(`reviews/${id}/decisions`, Decision, input),
  };
}
