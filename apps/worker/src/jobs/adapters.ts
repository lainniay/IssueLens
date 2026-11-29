import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { WorkerConfig } from "../config.ts";
import { bgeProvider, offlineEmbedding } from "../indexing/embedding.ts";
import { demoRepo, fixtureSource } from "../scan/fixture.ts";
import { githubSource, type SourceHttpError } from "../scan/source.ts";
import { replayReviewer } from "../review/replay.ts";
import type { Claimed } from "../review/tools.ts";
import type { Reviewer } from "../review/runner.ts";

export function jobAdapters(
  config: WorkerConfig,
  job: Claimed,
  onUnavailable: (error: SourceHttpError) => void,
) {
  if (job.githubUrl === demoRepo) {
    return {
      source: fixtureSource(job.hasPublishedSnapshot),
      embedding: offlineEmbedding,
      reviewer: replayReviewer,
    };
  }
  const reviewer: Reviewer = () => {
    const models = builtinModels();
    const model = models.getModel(
      config.PI_PROVIDER ?? "",
      config.PI_MODEL ?? "",
    );
    if (!model) throw new Error("真实推理需要配置 PI_PROVIDER 和 PI_MODEL");
    return {
      executionMode: "live",
      model,
      streamFn: (model, context, options) =>
        models.streamSimple(
          model,
          context,
          config.PI_API_KEY
            ? { ...options, apiKey: config.PI_API_KEY }
            : options,
        ),
    };
  };
  return {
    source: githubSource(
      job.githubUrl,
      config.GITHUB_TOKEN,
      job.cursor,
      onUnavailable,
    ),
    embedding: config.EMBEDDING_URL
      ? bgeProvider(config.EMBEDDING_URL)
      : undefined,
    reviewer,
  };
}
