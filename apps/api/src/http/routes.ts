import { issueView } from "../usecases/issue-view.ts";
import { Hono } from "hono";
import { z } from "zod";
import {
  CandidateQuery,
  FileCandidatesQuery,
  TriageRequest,
  DecisionInput,
  Deliver,
  Delta,
  Fail,
  GraphQuery,
  Heartbeat,
  Publish,
  RegisterEvidence,
  RepositoryId,
  SnapshotId,
  ReportId,
  TaskId,
  TaskSpec,
} from "@issuelens/contracts";
import { type DbPool } from "../db/client.ts";
import { enqueue } from "../usecases/enqueue-task.ts";
import { claim } from "../usecases/claim-task.ts";
import { publish } from "../usecases/publish-snapshot.ts";
import { submitDelta } from "../usecases/submit-scan-delta.ts";
import { registerEvidence } from "../usecases/register-evidence.ts";
import { deliver } from "../usecases/deliver-review.ts";
import { triage } from "../usecases/triage.ts";
import { files, candidates } from "../usecases/search-candidates.ts";

import { issueRoutes } from "../modules/issues/routes.ts";
import { repositoryRoutes } from "../modules/repositories/routes.ts";
import { view } from "../modules/tasks/repo.ts";
import { failTask } from "../usecases/fail-task.ts";
import { heartbeat } from "../usecases/heartbeat.ts";
import { submitDecision } from "../usecases/submit-decision.ts";
import { graphNeighborhood } from "../usecases/graph-neighborhood.ts";
import { reviewDetail } from "../usecases/review-detail.ts";
import { settings } from "../modules/settings/repo.ts";
import { parseBody } from "./parse.ts";
export function routes(pool: DbPool) {
  const app = new Hono();
  app
    .route("/repositories", repositoryRoutes(pool))
    .route("/repositories", issueRoutes(pool));
  app.post("/tasks", async (c) =>
    c.json(await enqueue(pool, await parseBody(c, TaskSpec)), 202),
  );
  app.get("/tasks/:id", async (c) =>
    c.json(await view(pool, TaskId.parse(c.req.param("id")))),
  );
  app.get("/settings", async (c) => c.json(await settings(pool)));
  app.route("/", reviewReads(pool, false));
  app.get("/reviews/:id", async (c) =>
    c.json(await reviewDetail(pool, ReportId.parse(c.req.param("id")))),
  );
  app.post("/reviews/:id/decisions", async (c) => {
    const id = ReportId.parse(c.req.param("id")),
      input = await parseBody(c, DecisionInput);
    return c.json(await submitDecision(pool, id, input));
  });
  const internal = new Hono();
  internal.route("/", reviewReads(pool, true));
  internal.post("/triage", async (c) =>
    c.json(await triage(pool, await parseBody(c, TriageRequest))),
  );
  internal.post("/claim", async (c) => {
    const input = await parseBody(
      c,
      z.object({
        workerId: z.string().min(1),
        type: z.enum(["scan", "review"]).optional(),
      }),
    );
    return c.json(await claim(pool, input.workerId, input.type));
  });
  internal.post("/delta", async (c) => {
    await submitDelta(pool, await parseBody(c, Delta));
    return c.json({ ok: true });
  });
  internal.post("/publish", async (c) => {
    await publish(pool, await parseBody(c, Publish));
    return c.json({ ok: true });
  });
  internal.post("/evidence", async (c) =>
    c.json(await registerEvidence(pool, await parseBody(c, RegisterEvidence))),
  );
  internal.post("/deliver", async (c) =>
    c.json(await deliver(pool, await parseBody(c, Deliver))),
  );
  internal.post("/heartbeat", async (c) => {
    const i = await parseBody(c, Heartbeat);
    await heartbeat(pool, i);
    return c.json({ ok: true });
  });
  internal.post("/fail", async (c) => {
    const i = await parseBody(c, Fail);
    await failTask(pool, i);
    return c.json({ ok: true });
  });
  return app.route("/internal/worker", internal);
}

function reviewReads(pool: DbPool, indexed: boolean) {
  const reads = new Hono();
  if (indexed)
    reads.get("/issue", async (c) =>
      c.json(
        await issueView(
          pool,
          RepositoryId.parse(c.req.query("repositoryId")),
          z.coerce.number().int().positive().parse(c.req.query("issueNumber")),
          SnapshotId.parse(c.req.query("snapshotId")),
          true,
        ),
      ),
    );
  reads.post("/retrieval/files", async (c) =>
    c.json(await files(pool, await parseBody(c, FileCandidatesQuery), indexed)),
  );
  reads.post("/retrieval/candidates", async (c) =>
    c.json(await candidates(pool, await parseBody(c, CandidateQuery), indexed)),
  );
  reads.get("/graph/neighborhood", async (c) => {
    const input = GraphQuery.extend({
      depth: z.coerce.number().int().min(1).max(2),
      limit: z.coerce.number().int().min(1).max(100),
    }).parse(c.req.query());
    return c.json(await graphNeighborhood(pool, input, indexed));
  });
  return reads;
}
