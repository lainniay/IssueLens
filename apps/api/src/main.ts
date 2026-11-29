import { serve } from "@hono/node-server";
import { apiConfig } from "./config.ts";
import { createApp } from "./http/app.ts";
import { openPool } from "./db/client.ts";
const config = apiConfig();
serve({
  fetch: createApp(openPool(), config.WORKER_API_TOKEN).fetch,
  port: config.PORT,
});
