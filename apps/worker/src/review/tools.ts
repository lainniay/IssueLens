import { tool, digest } from "../codebase/plugin.ts";
import { registry } from "../codebase/registry.ts";
import type { Checkout } from "../codebase/checkout.ts";
import type { AgentState } from "@earendil-works/pi-agent-core";
import { z } from "zod";
import {
  GraphEntityKey,
  type Claim,
  type Infer,
  type createWorkerApiClient,
  type EvidenceInput,
  type ReviewOutput,
} from "@issuelens/api-client";
import type { GitHubSource } from "../scan/source.ts";
import type { BudgetTracker } from "./budget.ts";
export type Claimed = NonNullable<Infer<typeof Claim>>;
export type WorkerClient = ReturnType<typeof createWorkerApiClient>;
export type Citation = Infer<typeof ReviewOutput>["citations"][number];
export function reviewTools(
  job: Claimed,
  fs: Checkout,
  internal: WorkerClient,
  source: GitHubSource,
  budget: BudgetTracker,
  signal: AbortSignal,
  references: Map<string, Citation> = new Map(),
  bin?: string,
): AgentState["tools"] {
  const spec = job.spec;
  if (spec.type !== "review" || !job.headSha)
    throw new Error("Missing review context");
  const sha = job.headSha,
    addr = {
      repositoryId: spec.repositoryId,
      snapshotId: job.snapshotId,
      issueNumber: spec.params.issueNumber,
    };
  const lease = {
    attemptId: job.attemptId,
    taskId: job.taskId,
    leaseToken: job.leaseToken,
  };
  const register = async (
    evidence: Exclude<
      Infer<typeof EvidenceInput>,
      { evidenceKind: "code_query" }
    >,
  ) => {
    const { evidenceId } = await internal.evidence({ ...lease, evidence });
    const reference = "E" + (references.size + 1);
    references.set(
      reference,
      evidence.evidenceKind === "source_span"
        ? {
            evidenceId,
            evidenceKind: "source_span",
            citedStartLine: evidence.startLine,
            citedEndLine: evidence.endLine,
          }
        : { evidenceId, evidenceKind: evidence.evidenceKind },
    );
    return { reference };
  };
  return [
    ...registry(fs, bin).tools({
      checkout: fs,
      signal,
      budget,
      register,
      recordQuery: async (evidence) => {
        await internal.evidence({ ...lease, evidence });
      },
    }),
    tool(
      "search_related_files",
      "Retrieve related source and test files with their module responsibilities",
      {},
      () => internal.files({ ...addr, limit: 8 }),
    ),
    tool(
      "search_similar_issues",
      "Find similar issues and register their versions",
      {},
      async () => {
        const hits = await internal.candidates({ ...addr, limit: 5 });
        return Promise.all(
          hits.items.map(async (hit) => ({
            ...hit,
            ...(await register({
              evidenceKind: "repo_event",
              digestHash: digest(JSON.stringify(hit)),
              ref: { eventType: "issue", issueVersionId: hit.issueVersionId },
            })),
          })),
        );
      },
    ),
    tool(
      "inspect_repo_event",
      "Read the issue version in this snapshot",
      { issueNumber: { type: "integer", minimum: 1 } },
      async (args) => {
        const { issueNumber } = z
          .object({ issueNumber: z.number().int().positive() })
          .parse(args);
        const { issue } = await internal.issue(
          addr.repositoryId,
          issueNumber,
          job.snapshotId,
        );
        return {
          ...issue,
          ...(await register({
            evidenceKind: "repo_event",
            digestHash: digest(JSON.stringify(issue)),
            ref: { eventType: "issue", issueVersionId: issue.issueVersionId },
          })),
        };
      },
    ),
    tool(
      "get_graph_neighborhood",
      "Explore relationships in the snapshot graph",
      { entityKey: { type: "string" } },
      async (args) =>
        internal.graph({
          snapshotId: job.snapshotId,
          entityKey: z.object({ entityKey: GraphEntityKey }).parse(args)
            .entityKey,
          depth: 2,
          limit: 30,
        }),
    ),
    tool("inspect_ci_run", "Inspect CI for this commit", {}, async () => {
      const run = await source.ci(sha, signal);
      if (!run) return { found: false };
      return {
        ...run,
        ...(await register({
          evidenceKind: "ci_run",
          provider: "github",
          ...run,
          digestHash: digest(JSON.stringify(run)),
        })),
      };
    }),
  ];
}
