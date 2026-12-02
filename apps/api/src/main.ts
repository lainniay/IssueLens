import { serve } from "@hono/node-server";
import { apiConfig } from "./config.ts";
import { createApp } from "./http/app.ts";
import { openPool } from "./db/client.ts";
import { runRepositoryCleanup } from "./usecases/delete-repository.ts";
const config = apiConfig();
const pool = openPool();
for (let lane = 0; lane < 2; lane++) void runRepositoryCleanup(pool);
serve({
  fetch: createApp(pool, config.WORKER_API_TOKEN).fetch,
  port: config.PORT,
});
