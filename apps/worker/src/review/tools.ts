import { createHash } from "node:crypto";
import type { AgentState } from "@earendil-works/pi-agent-core";
import { z } from "zod";
import {
  GraphEntityKey,
  type Claim,
  type Infer,
  type createPublicApiClient,
  type createWorkerApiClient,
  type EvidenceInput,
} from "@issuelens/api-client";
import type { GitHubSource } from "../scan/source.ts";
import type { BudgetTracker } from "./budget.ts";
export type Claimed = NonNullable<Infer<typeof Claim>>;
export type PublicClient = ReturnType<typeof createPublicApiClient>;
export type WorkerClient = ReturnType<typeof createWorkerApiClient>;
export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
  details: {},
});
export function reviewTools(
  job: Claimed,
  api: PublicClient,
  internal: WorkerClient,
  source: GitHubSource,
  budget: BudgetTracker,
  signal: AbortSignal,
): AgentState["tools"] {
  const spec = job.spec;
  if (spec.type !== "review" || !job.headSha) throw new Error("审查上下文缺失");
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
  const register = (evidence: Infer<typeof EvidenceInput>) =>
    internal.evidence({ ...lease, evidence });
  const cache = new Map<string, Promise<Buffer | null>>();
  function readBlob(path: string) {
    const cached = cache.get(path);
    if (cached) return cached;
    const maxContentBytes = 8192;
    // One additional byte distinguishes an exact fit from a truncated stream.
    const reservation = budget.reserveSourceRead(maxContentBytes + 1);
    if (!reservation) return undefined;
    const pending = Promise.resolve().then(async () => {
      try {
        const read = await source.read(path, sha, maxContentBytes, signal);
        if (read) {
          reservation.settle(read.consumedBytes);
          return read.content;
        }
        reservation.cancel();
        cache.delete(path);
        return null;
      } catch (error) {
        reservation.cancel();
        cache.delete(path);
        throw error;
      }
    });
    cache.set(path, pending);
    return pending;
  }
  function tool(
    name: string,
    description: string,
    properties: Record<string, object>,
    execute: (args: unknown) => Promise<unknown>,
  ) {
    return {
      name,
      label: name,
      description,
      parameters: {
        type: "object",
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
      },
      execute: async (_id: string, args: unknown) =>
        result(await execute(args)),
    };
  }
  return [
    tool("search_similar_issues", "检索相似议题并登记证据", {}, async () => {
      const hits = await api.candidates({ ...addr, limit: 5 });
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
    }),
    tool(
      "inspect_repo_event",
      "读取同一快照的 Issue 版本",
      { issueNumber: { type: "integer", minimum: 1 } },
      async (args) => {
        const { issueNumber } = z
          .object({ issueNumber: z.number().int().positive() })
          .parse(args);
        const { issue } = await api.issue(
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
      "查找快照内关系",
      { entityKey: { type: "string" } },
      async (args) =>
        api.graph({
          snapshotId: job.snapshotId,
          entityKey: z.object({ entityKey: GraphEntityKey }).parse(args)
            .entityKey,
          depth: 2,
          limit: 30,
        }),
    ),
    tool(
      "read_source_span",
      "读取固定版本源码并登记实际行范围",
      {
        path: { type: "string" },
        start: { type: "integer", minimum: 1 },
        end: { type: "integer", minimum: 1 },
      },
      async (args) => {
        const { path, start, end } = z
          .object({
            path: z.string(),
            start: z.number().int().positive(),
            end: z.number().int().positive(),
          })
          .refine((i) => i.end >= i.start)
          .parse(args);
        const read = readBlob(path);
        if (!read)
          return {
            truncated: true,
            reason: "读取预算已用尽，请依据已有证据总结",
          };
        const bytes = await read;
        if (!bytes)
          return { truncated: true, reason: "文件不可读或超过本次预算" };
        if (bytes.includes(0)) return { truncated: true, reason: "二进制文件" };
        const lines = bytes.toString("utf8").split(/\r?\n/);
        if (lines.at(-1) === "") lines.pop();
        if (start > lines.length)
          return { truncated: true, reason: "起始行越界" };
        const endLine = Math.min(end, lines.length),
          snippet = lines.slice(start - 1, endLine).join("\n");
        const blobSha = createHash("sha1")
          .update("blob " + bytes.length + "\0")
          .update(bytes)
          .digest("hex");
        return {
          path,
          startLine: start,
          endLine,
          snippet,
          ...(await register({
            evidenceKind: "source_span",
            commitSha: sha,
            blobSha,
            path,
            startLine: start,
            endLine,
            snippet,
            digestHash: digest(snippet),
          })),
        };
      },
    ),
    tool("inspect_ci_run", "获取该提交的 CI 记录", {}, async () => {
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
