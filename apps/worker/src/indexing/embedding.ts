import { createHash } from "node:crypto";
import { z } from "zod";
export interface EmbeddingProvider {
  version: string;
  embedBatch(texts: string[], signal: AbortSignal): Promise<number[][]>;
  embed(text: string, signal: AbortSignal): Promise<number[]>;
}
export const offlineEmbedding: EmbeddingProvider = {
  embedBatch(texts, signal) {
    return Promise.all(texts.map((t) => this.embed(t, signal)));
  },
  version: "fixture-hash-v1",
  async embed(text) {
    const values = Array<number>(1024).fill(0);
    for (const term of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const index =
        createHash("sha256").update(term).digest().readUInt16LE() % 1024;
      values[index] = (values[index] ?? 0) + 1;
    }
    const norm = Math.hypot(...values);
    if (!norm) throw new Error("Cannot embed empty text");
    return values.map((v) => v / norm);
  },
};
export class EmbeddingHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("Embedding HTTP " + status);
    this.status = status;
  }
}
export function httpEmbedding(url: string, model: string): EmbeddingProvider {
  return {
    version: model,
    async embed(text, signal) {
      return (await this.embedBatch([text], signal))[0]!;
    },
    async embedBatch(texts, signal) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: texts }),
        signal,
      });
      if (!response.ok) throw new EmbeddingHttpError(response.status);
      return z
        .object({
          data: z
            .array(z.object({ embedding: z.number().array().length(1024) }))
            .length(texts.length),
        })
        .parse(await response.json())
        .data.map((d) => d.embedding);
    },
  };
}
