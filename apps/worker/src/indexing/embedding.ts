import { createHash } from "node:crypto";
import { z } from "zod";
export interface EmbeddingProvider {
  version: string;
  embed(text: string, signal: AbortSignal): Promise<number[]>;
}
export const offlineEmbedding: EmbeddingProvider = {
  version: "fixture-hash-v1",
  async embed(text) {
    const values = Array<number>(1024).fill(0);
    for (const term of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
      const index =
        createHash("sha256").update(term).digest().readUInt16LE() % 1024;
      values[index] = (values[index] ?? 0) + 1;
    }
    const norm = Math.hypot(...values);
    if (!norm) throw new Error("无法对空文本生成向量");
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
export function bgeProvider(url: string): EmbeddingProvider {
  return {
    version: "bge-m3",
    async embed(text, signal) {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "bge-m3", input: text }),
        signal,
      });
      if (!response.ok) throw new EmbeddingHttpError(response.status);
      return z
        .object({
          data: z
            .array(z.object({ embedding: z.number().array().length(1024) }))
            .nonempty(),
        })
        .parse(await response.json()).data[0].embedding;
    },
  };
}
