import {
  Candidates,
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
    repositories: () => call("repositories",Repository.array()),
    health: () => call("health", Health),
    importRepository: (input: Infer<typeof ImportRepository>) =>
      call("repositories", Repository, input),
    snapshots: (id: RepositoryId) =>
      call(`repositories/${id}/snapshots`, SnapshotId.array()),
    issues: (
      id: RepositoryId,
      filters: {
        snapshotId?: SnapshotId;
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
