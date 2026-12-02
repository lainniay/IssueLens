import { registry } from "../codebase/registry.ts";
import { ZodError } from "zod";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ApiClientError, createWorkerApiClient } from "@issuelens/api-client";
import { EmbeddingHttpError } from "../indexing/embedding.ts";
import { SourceHttpError } from "../scan/source.ts";
import { mapFiles, isFile } from "../scan/module-map.ts";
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
  const stage = async (stage: number, done = 0, total = 0) => {
    await internal.heartbeat({
      ...lease,
      usage: budget.snapshot(),
      stage,
      progress: { done, total },
    });
  };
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
    const { source, embedding, reviewer, mapModules, tagger, modelVersion } =
      jobAdapters(config, job, (error) => control.abort(error));
    if (job.spec.type === "scan") {
      if (!embedding) throw new Error("Live analysis requires EMBEDDING_URL");
      const index = await source.index(runSignal);
      const fs = await source.checkout(index.headSha, runSignal);
      await stage(2);
      const plugins = registry(fs, config.CODEGRAPH_BIN);
      const graph = await plugins.index(fs, runSignal);
      index.nodes.push(...graph.nodes);
      index.edges.push(...graph.edges);
      if (plugins.status() === "unavailable")
        index.gaps.push("Optional Codegraph CLI unavailable");
      const readme = await fs.read("README.md", 8192);
      if (readme) index.readme = readme.toString("utf8");
      const modules = await mapModules(index, runSignal);
      mapFiles(index, modules);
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
            embedding: await embedding.embed(
              i.title + " " + i.body.slice(0, 6000),
              runSignal,
            ),
          })),
        );
        const nodes = index.nodes.slice((batch - 1) * 100, batch * 100);
        const files = nodes.filter(isFile);
        const fileVectors = [];
        for (let start = 0; start < files.length; start += 10) {
          const group = files.slice(start, start + 10);
          const vectors = await embedding.embedBatch(
            group.map((n) => n.summary ?? n.label),
            runSignal,
          );
          fileVectors.push(
            ...group.map((n, j) => ({
              key: n.key,
              modelVersion: embedding.version,
              embedding: vectors[j]!,
            })),
          );
        }
        const delta = {
          ...lease,
          batch,
          issues,
          vectors,
          nodes,
          fileVectors,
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
        };
        for (let attempt = 1; ; attempt++) {
          try {
            await internal.submitDelta(delta);
            break;
          } catch (error) {
            if (
              attempt === 3 ||
              !(error instanceof ApiClientError && error.status >= 500)
            )
              throw error;
            await delay(500 * attempt, undefined, { signal: runSignal });
          }
        }
        await stage(2, batch, batches);
      }
      await stage(3);
      const context = await internal.triage({
        ...lease,
        action: "candidates",
      });
      const result = await tagger(context, modules, runSignal, (done, total) =>
        stage(3, done, total),
      );
      await internal.triage({
        ...lease,
        action: "save",
        modelVersion,
        result,
        pairs: context.pairs,
      });
      await internal.publish({
        ...lease,
        headSha: index.headSha,
        batches,
        cursor: index.cursor ?? new Date().toISOString(),
        pluginStatus: {
          core: "ready",
          "static-imports": "ready",
          codegraph: plugins.status(),
        },
        coverageGaps: index.gaps,
      });
    } else
      await reviewJob(
        job,
        internal,
        source,
        budget,
        reviewer,
        runSignal,
        config.CODEGRAPH_BIN,
      );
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
      : cause instanceof SyntaxError ||
        cause instanceof ZodError ||
        cause instanceof TypeError ||
        (cause instanceof Error &&
          /fetch|network|timeout|ECONN|rate limit|turn limit|evidence reference|model response|terminated|overloaded/i.test(
            cause.message,
          ));
    const message = http
      ? cause.message
      : cause instanceof ZodError
        ? "Invalid response: " +
          cause.issues
            .slice(0, 3)
            .map((i) => i.path.join(".") + " " + i.code)
            .join(", ")
        : cause instanceof Error
          ? cause.message.split("\n")[0]!
          : "Task execution failed";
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
    (
      [
        "scan",
        ...Array<"review">(config.REVIEW_CONCURRENCY).fill("review"),
      ] as const
    ).map(async (type) => {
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
            "Temporary polling failure",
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
