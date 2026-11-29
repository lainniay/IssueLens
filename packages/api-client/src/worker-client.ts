import {
  Ack,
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
