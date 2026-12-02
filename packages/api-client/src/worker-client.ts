import {
  Ack,
  IssueDetail,
  FileCandidates,
  Candidates,
  Neighborhood,
  type FileCandidatesQuery,
  type CandidateQuery,
  type GraphQuery,
  type RepositoryId,
  type SnapshotId,
  TriageRequest,
  TriageContext,
  Claim,
  Deliver,
  Delta,
  EvidenceReceipt,
  Fail,
  Heartbeat,
  Publish,
  RegisterEvidence,
  ReportId,
  type Infer,
} from "@issuelens/contracts";
import { transport, type ClientOptions } from "./transport.ts";
export function createWorkerApiClient(
  options: ClientOptions & { workerToken: string },
) {
  const call = transport(options, options.workerToken);
  return {
    issue: (
      repositoryId: RepositoryId,
      issueNumber: number,
      snapshotId: SnapshotId,
    ) =>
      call(
        "internal/worker/issue?" +
          new URLSearchParams({
            repositoryId,
            issueNumber: String(issueNumber),
            snapshotId,
          }),
        IssueDetail,
      ),
    files: (q: Infer<typeof FileCandidatesQuery>) =>
      call("internal/worker/retrieval/files", FileCandidates, q),
    candidates: (q: Infer<typeof CandidateQuery>) =>
      call("internal/worker/retrieval/candidates", Candidates, q),
    graph: (q: Infer<typeof GraphQuery>) =>
      call(
        "internal/worker/graph/neighborhood?" +
          new URLSearchParams({
            snapshotId: q.snapshotId,
            entityKey: q.entityKey,
            depth: String(q.depth),
            limit: String(q.limit),
          }),
        Neighborhood,
      ),
    triage: (input: Infer<typeof TriageRequest>) =>
      call("internal/worker/triage", TriageContext, input),
    claimTask: (workerId: string, type?: "scan" | "review") =>
      call("internal/worker/claim", Claim, { workerId, type }),
    heartbeat: (data: Infer<typeof Heartbeat>) =>
      call("internal/worker/heartbeat", Ack, data),
    submitDelta: (data: Infer<typeof Delta>) =>
      call("internal/worker/delta", Ack, data),
    publish: (data: Infer<typeof Publish>) =>
      call("internal/worker/publish", Ack, data),
    evidence: (data: Infer<typeof RegisterEvidence>) =>
      call("internal/worker/evidence", EvidenceReceipt, data),
    deliver: (data: Infer<typeof Deliver>) =>
      call("internal/worker/deliver", ReportId, data),
    fail: (data: Infer<typeof Fail>) => call("internal/worker/fail", Ack, data),
  };
}
