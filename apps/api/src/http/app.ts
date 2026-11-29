import { routes } from "./routes.ts";
import { Hono } from "hono";
import { z } from "zod";
import { type DbPool, queryRows } from "../db/client.ts";
import { snapshotCount } from "../modules/repositories/repo.ts";
import { vectorCount } from "../modules/retrieval/repo.ts";
import { queueCount } from "../modules/tasks/repo.ts";
import { workerAuth } from "./auth.ts";
import { errorResponse } from "./errors.ts";
export function createApp(pool: DbPool, token: string) {
  const app = new Hono();
  app.onError(errorResponse);
  app.use("/v1/internal/worker/*", workerAuth(token));
  app.get("/v1/health", async (c) => {
    const [identity, snapshots, vectors, queued] = await Promise.all([
      queryRows(
        pool,
        "SELECT VERSION() AS version, effective_tenant_id() AS tenant",
        [],
        z.object({ version: z.string(), tenant: z.coerce.string() }),
      ),
      snapshotCount(pool),
      vectorCount(pool),
      queueCount(pool),
    ]);
    return c.json({ ...identity[0], snapshots, vectors, queued });
  });
  return app.route("/v1", routes(pool));
}
