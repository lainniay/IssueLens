import { z } from "zod";
export const workerConfig = () =>
  z
    .object({
      API_BASE_URL: z.string().url().default("http://127.0.0.1:3000"),
      WORKER_API_TOKEN: z.string().min(16),
      REVIEW_CONCURRENCY: z.coerce.number().int().min(1).max(12).default(3),
      CODEGRAPH_BIN: z.string().optional(),
      PI_PROVIDER: z.string().optional(),
      PI_MODEL: z.string().optional(),
      PI_API_KEY: z.string().optional(),
      GITHUB_TOKEN: z.string().optional(),
      EMBEDDING_MODEL: z.string().min(1).default("qwen3-embedding:0.6b"),
      EMBEDDING_URL: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().url().optional(),
      ),
    })
    .parse(process.env);
export type WorkerConfig = ReturnType<typeof workerConfig>;
