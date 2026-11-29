import { z } from "zod";
export const workerConfig = () =>
  z
    .object({
      API_BASE_URL: z.string().url().default("http://127.0.0.1:3000"),
      WORKER_API_TOKEN: z.string().min(16),
      PI_PROVIDER: z.string().optional(),
      PI_MODEL: z.string().optional(),
      PI_API_KEY: z.string().optional(),
      GITHUB_TOKEN: z.string().optional(),
      EMBEDDING_URL: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().url().optional(),
      ),
    })
    .parse(process.env);
export type WorkerConfig = ReturnType<typeof workerConfig>;
