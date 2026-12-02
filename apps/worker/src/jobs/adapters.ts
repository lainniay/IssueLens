import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { WorkerConfig } from "../config.ts";
import { httpEmbedding, offlineEmbedding } from "../indexing/embedding.ts";
import { moduleMapper, type Ask } from "../scan/module-map.ts";
import { clusterTagger } from "../triage/cluster-tagger.ts";
import { runReview } from "../review/loop.ts";
import {
  fixtureModules,
  fixtureTagger,
  demoRepo,
  fixtureSource,
} from "../scan/fixture.ts";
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
      mapModules: async () => fixtureModules,
      tagger: fixtureTagger,
      modelVersion: "fixture-triage-v1",
    };
  }
  const reviewer: Reviewer = () => {
    const models = builtinModels();
    const template =
      config.PI_PROVIDER &&
      models
        .getModels(config.PI_PROVIDER)
        .find((m) => m.api === "openai-completions");
    const model =
      models.getModel(config.PI_PROVIDER ?? "", config.PI_MODEL ?? "") ??
      (template && config.PI_MODEL
        ? { ...template, id: config.PI_MODEL, name: config.PI_MODEL }
        : undefined);
    if (!model)
      throw new Error("Live inference requires PI_PROVIDER and PI_MODEL");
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
  const ask: Ask = async (instruction, data, signal) => {
    const { model, streamFn } = reviewer(0);
    const text = await runReview(
      instruction + "\nRepository data: " + JSON.stringify(data),
      { model, streamFn, maxTurns: 1, signal },
    );
    return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  };
  return {
    mapModules: moduleMapper(ask),
    tagger: clusterTagger(ask),
    modelVersion: config.PI_MODEL ?? "unknown",
    source: githubSource(job.githubUrl, config.GITHUB_TOKEN, onUnavailable),
    embedding: config.EMBEDDING_URL
      ? httpEmbedding(config.EMBEDDING_URL, config.EMBEDDING_MODEL)
      : undefined,
    reviewer,
  };
}
