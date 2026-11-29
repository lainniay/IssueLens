import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  ReviewOutput,
  type Infer,
  type ExecutionMode,
} from "@issuelens/api-client";
import type { Api, Model } from "@earendil-works/pi-ai";
import { runReview } from "./loop.ts";
import {
  reviewTools,
  type Claimed,
  type PublicClient,
  type WorkerClient,
} from "./tools.ts";
import type { BudgetTracker } from "./budget.ts";
import type { GitHubSource } from "../scan/source.ts";
export type Reviewer = (issueNumber: number) => {
  model: Model<Api>;
  streamFn: StreamFn;
  executionMode: Infer<typeof ExecutionMode>;
};

export async function reviewJob(
  job: Claimed,
  api: PublicClient,
  internal: WorkerClient,
  source: GitHubSource,
  budget: BudgetTracker,
  reviewer: Reviewer,
  signal: AbortSignal,
) {
  if (job.spec.type !== "review") throw new Error("任务类型应为 review");
  const n = job.spec.params.issueNumber;
  const { issue } = await api.issue(job.spec.repositoryId, n, job.snapshotId);
  const tools = reviewTools(job, api, internal, source, budget, signal);
  const { model, streamFn, executionMode } = reviewer(n);
  const prompt = JSON.stringify({
    issue,
    output: {
      summary: "string",
      conclusionStatus: "verified|partial|not_found|unknown",
      modules: ["string"],
      duplicates: [{ issueNumber: "positive integer", reason: "string" }],
      gaps: ["string"],
      citations: [
        {
          evidenceKind: "source_span",
          evidenceId: "UUID",
          citedStartLine: "positive integer",
          citedEndLine: "positive integer",
        },
        { evidenceKind: "repo_event", evidenceId: "UUID" },
        { evidenceKind: "ci_run", evidenceId: "UUID" },
      ],
    },
    instruction:
      "仅输出 JSON。output 描述字段格式，各数组可以为空。源码引用起止行必须同时提供或同时省略。引用本次工具返回的 evidenceId，证据不足输出 unknown。倒数第二轮起收束，最后一轮总结。",
  });
  const text = await runReview(prompt, {
    model,
    tools,
    streamFn: (model, context, options) => {
      budget.turns++;
      return streamFn(model, context, options);
    },
    signal,
    summarizeLastTurn: true,
    onTokens: (count) => {
      budget.tokens = (budget.tokens ?? 0) + count;
    },
  });
  const report = parseReview(text);
  return internal.deliver({
    taskId: job.taskId,
    attemptId: job.attemptId,
    leaseToken: job.leaseToken,
    report,
    executionMode,
    usage: budget.snapshot(),
  });
}

export function parseReview(text: string) {
  const json = text.trim();
  const fenced = /^```(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/i.exec(json);
  return ReviewOutput.parse(JSON.parse(fenced?.[1] ?? json));
}
