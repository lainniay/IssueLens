import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  ApiClientError,
  createPublicApiClient,
  createWorkerApiClient,
} from "@issuelens/api-client";
import { EmbeddingHttpError } from "../indexing/embedding.ts";
import { SourceHttpError } from "../scan/source.ts";
import { jobAdapters } from "./adapters.ts";
import { BudgetTracker } from "../review/budget.ts";
import { reviewJob } from "../review/runner.ts";
import { workerConfig, type WorkerConfig } from "../config.ts";
export async function runOne(
  config: WorkerConfig,
  workerId: string,
  signal: AbortSignal,
  type?: "review" | "scan",
) {
  const opts = {
    baseUrl: config.API_BASE_URL,
    workerToken: config.WORKER_API_TOKEN,
  };
  const supervisor = createWorkerApiClient({ ...opts, signal });
  const job = await supervisor.claimTask(workerId, type);
  if (!job) return false;
  const budget = new BudgetTracker(),
    control = new AbortController(),
    runSignal = AbortSignal.any([control.signal, signal]);
  const lease = {
    taskId: job.taskId,
    attemptId: job.attemptId,
    leaseToken: job.leaseToken,
  };
  const internal = createWorkerApiClient({ ...opts, signal: runSignal });
  const api = createPublicApiClient({ ...opts, signal: runSignal });
  const heartbeat = (async () => {
    try {
      while (!runSignal.aborted) {
        await delay(15000, undefined, { signal: runSignal });
        await internal.heartbeat({ ...lease, usage: budget.snapshot() });
      }
    } catch (error) {
      if (!runSignal.aborted) control.abort(error);
    }
  })();
  try {
    const { source, embedding, reviewer } = jobAdapters(config, job, (error) =>
      control.abort(error),
    );
    if (job.spec.type === "scan") {
      if (!embedding) throw new Error("真实扫描需要 EMBEDDING_URL");
      const index = await source.index(runSignal);
      const size = 25,
        nodeBatches = Math.ceil(index.nodes.length / 100),
        batches = Math.max(
          1,
          Math.ceil(index.issues.length / size),
          nodeBatches + Math.ceil(index.edges.length / 100),
        );
      for (let batch = 1; batch <= batches; batch++) {
        runSignal.throwIfAborted();
        const issues = index.issues.slice((batch - 1) * size, batch * size);
        const vectors = await Promise.all(
          issues.map(async (i) => ({
            issueVersionId: i.issueVersionId,
            modelVersion: embedding.version,
            embedding: await embedding.embed(i.title + " " + i.body, runSignal),
          })),
        );
        await internal.submitDelta({
          ...lease,
          batch,
          issues,
          vectors,
          nodes: index.nodes.slice((batch - 1) * 100, batch * 100),
          edges:
            batch > nodeBatches
              ? index.edges.slice(
                  (batch - nodeBatches - 1) * 100,
                  (batch - nodeBatches) * 100,
                )
              : [],
          deletedIssues: [],
          deletedNodes: [],
          deletedEdges: [],
        });
      }
      await internal.publish({
        ...lease,
        headSha: index.headSha,
        batches,
        cursor: index.cursor ?? new Date().toISOString(),
        coverageGaps: index.gaps,
      });
    } else
      await reviewJob(job, api, internal, source, budget, reviewer, runSignal);
  } catch (error) {
    if (signal.aborted) return true;
    const cause: unknown = control.signal.aborted
      ? control.signal.reason
      : error;
    if (cause instanceof ApiClientError && cause.code === "LeaseInvalid")
      return true;
    const http =
      cause instanceof SourceHttpError ||
      cause instanceof EmbeddingHttpError ||
      cause instanceof ApiClientError;
    const transient = http
      ? cause.status === 429 || cause.status >= 500
      : cause instanceof TypeError && cause.message === "fetch failed";
    const stage = job.spec.type === "scan" ? "扫描" : "审查";
    const message = http
      ? stage + "请求失败（HTTP " + cause.status + "）"
      : transient
        ? stage + "网络连接失败"
        : stage + "执行失败";
    control.abort();
    await supervisor.fail({
      ...lease,
      usage: budget.snapshot(),
      failure: {
        retryable: transient,
        code: transient ? "transient" : "execution_failed",
        message: message.slice(0, 160),
      },
    });
  } finally {
    control.abort();
    await heartbeat;
  }
  return true;
}
if (import.meta.main) {
  const config = workerConfig(),
    id = randomUUID(),
    controller = new AbortController();
  process.once("SIGTERM", () => controller.abort());
  process.once("SIGINT", () => controller.abort());
  await Promise.all(
    (["scan", "review"] as const).map(async (type) => {
      let backoff = 700;
      while (!controller.signal.aborted) {
        try {
          const worked = await runOne(config, id, controller.signal, type);
          backoff = 700;
          if (!worked) await delay(700);
        } catch (error) {
          if (controller.signal.aborted) break;
          if (error instanceof ApiClientError && error.code === "LeaseInvalid")
            continue;
          if (
            !(
              (error instanceof TypeError &&
                error.message === "fetch failed") ||
              (error instanceof ApiClientError &&
                (error.status >= 500 || error.status === 429))
            )
          )
            throw error;
          console.error(
            type,
            "轮询暂时失败",
            error instanceof ApiClientError ? error.status : "network",
            backoff,
          );
          await delay(backoff);
          backoff = Math.min(backoff * 2, 15000);
        }
      }
    }),
  );
}
