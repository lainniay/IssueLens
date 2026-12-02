import { registry } from "../codebase/registry.ts";
import { z } from "zod";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  AttemptBudgetLimits,
  BuiltinTag,
  TagKey,
  categoryOf,
  ReviewOutput,
  type Infer,
  type ExecutionMode,
} from "@issuelens/api-client";
import type { Api, Model } from "@earendil-works/pi-ai";
import { runReview } from "./loop.ts";
import {
  reviewTools,
  type Claimed,
  type Citation,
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
  internal: WorkerClient,
  source: GitHubSource,
  budget: BudgetTracker,
  reviewer: Reviewer,
  signal: AbortSignal,
  bin?: string,
) {
  if (job.spec.type !== "review" || !job.headSha)
    throw new Error("Expected a pinned review task");
  const n = job.spec.params.issueNumber;
  const { issue, tags, cluster, nodes } = await internal.issue(
    job.spec.repositoryId,
    n,
    job.snapshotId,
  );
  const references = new Map<string, Citation>();
  const fs = await source.checkout(job.headSha, signal);
  await registry(fs, bin).index(fs, signal);
  const tools = reviewTools(
    job,
    fs,
    internal,
    source,
    budget,
    signal,
    references,
    bin,
  );
  const { model, streamFn, executionMode } = reviewer(n);
  const request = {
    issue: { ...issue, body: issue.body.slice(0, 16000) },
    bodyTruncated: issue.body.length > 16000,
    triage: {
      labels: tags.map((t) => t.tagKey),
      modules: nodes
        .filter((n) => n.key.startsWith("module:"))
        .map((n) => n.key),
      cluster: cluster?.summary,
    },
    allowedLabels: BuiltinTag.options,
    output: {
      summary: "string",
      conclusionStatus: "verified|partial|not_found|unknown",
      modules: ["module:<slug>"],
      suggestedLabels: [
        {
          tagKey: "status:implemented",
          category: "status",
          reason: "Explain using the inspected source or tests.",
        },
      ],
      duplicates: [{ issueNumber: "positive integer", reason: "string" }],
      gaps: ["string"],
      citations: ["E1"],
    },
    instruction:
      "在当前固定提交上核查该问题。涉及运行时、安装或依赖问题时，先调用 inspect_manifests，再通过 search_code 或 read_source_span 检查实现代码；版本兼容性问题需对比报告版本与 semver 范围上下界并核查实现文件。对于广告、灌水或低价值帖子，调用 inspect_repo_event 并读取根 manifest 或 README 开头确认项目范围。不要仅凭目录列表断定功能缺失；优先使用 list_files、search_code、search_related_files 定位源码或测试并读取具体行号。所有自然语言字段（summary、gaps、duplicates[].reason、suggestedLabels[].reason）必须使用简洁、专业的简体中文，禁止输出英文句子；summary 控制在 2–4 句中文内，直接给出面向维护者的问题诊断、涉及的文件路径和行号；未核实之处写入 gaps；引用编号 E1/E2 等仅放在 citations 数组中。仅在有证据支持时输出 status:bug-confirmed、status:implemented、status:not-implemented、test:covered 或 test:missing，仅使用已知 module:slug。只输出一个符合 schema 的 JSON 对象；verified 结论必须包含 citations。",
  };
  const options = {
    model,
    signal,
    streamFn: ((model, context, options) => {
      budget.turns++;
      return streamFn(model, context, options);
    }) satisfies StreamFn,
    onTokens: (count: number) => {
      budget.tokens = (budget.tokens ?? 0) + count;
    },
  };
  const instructions = () =>
    "只返回一个 JSON 对象，包含 summary（2–4 句简洁简体中文）、conclusionStatus、modules、duplicates、gaps（简体中文）、suggestedLabels（reason 用简体中文）和 citations。仅引用已登记的证据编号 " +
    JSON.stringify([...references.keys()]);
  const text = await runReview(JSON.stringify(request), {
    ...options,
    tools,
    maxTurns: AttemptBudgetLimits.maxTurns - 1,
    summarizeLastTurn: true,
    finalInstructions: instructions,
  });
  let report: ReturnType<typeof parseReview>;
  try {
    report = parseReview(text, references);
  } catch (error) {
    if (
      budget.turns >= AttemptBudgetLimits.maxTurns ||
      !(
        error instanceof SyntaxError ||
        error instanceof z.ZodError ||
        (error instanceof Error &&
          error.message === "Unregistered evidence reference")
      )
    )
      throw error;
    const repaired = await runReview(
      JSON.stringify({
        instruction:
          instructions() +
          " 请用简洁简体中文直接输出面向维护者的独立诊断结论，不要提及前一次响应、修改过程或 JSON 格式说明。",
        issue: {
          number: n,
          title: issue.title,
          body: issue.body.slice(0, 2000),
        },
        allowedLabels: BuiltinTag.options,
        output: request.output,
        previous: text.slice(0, 10000),
      }),
      { ...options, maxTurns: 1 },
    );
    report = parseReview(repaired, references);
  }
  return internal.deliver({
    taskId: job.taskId,
    attemptId: job.attemptId,
    leaseToken: job.leaseToken,
    report,
    executionMode,
    usage: budget.snapshot(),
  });
}

const modelReport = ReviewOutput.extend({
  citations: z.array(z.string()),
  suggestedLabels: z
    .array(z.object({ tagKey: z.string(), reason: z.string().min(1) }))
    .transform((labels) =>
      labels.flatMap(({ tagKey, reason }) => {
        const tag = TagKey.safeParse(tagKey);
        return tag.success
          ? [{ tagKey: tag.data, category: categoryOf(tag.data), reason }]
          : [];
      }),
    )
    .optional(),
}).refine(
  (r) => r.conclusionStatus !== "verified" || r.citations.length > 0,
  "Verified findings require evidence",
);
export function parseReview(
  text: string,
  references: ReadonlyMap<string, Citation> = new Map(),
) {
  const json = text.trim();
  const fenced = /^```(?:json)?[^\S\r\n]*\r?\n([\s\S]*?)\r?\n```$/i.exec(json);
  const report = modelReport.parse(JSON.parse(fenced?.[1] ?? json));
  const citations = [...new Set(report.citations)].map((ref) => {
    const citation = references.get(ref);
    if (!citation) throw new Error("Unregistered evidence reference");
    return citation;
  });
  return { ...report, citations };
}
