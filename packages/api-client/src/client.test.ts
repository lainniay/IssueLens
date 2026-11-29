import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiClientError,
  createWorkerApiClient,
  createPublicApiClient,
} from "./index.ts";
test("worker claim 注入服务凭据", async () => {
  const client = createWorkerApiClient({
    baseUrl: "http://fixture",
    workerToken: "demo",
    fetch: async (_url, init) => {
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer demo",
      );
      return Response.json(null);
    },
  });
  assert.equal(await client.claimTask("worker-1"), null);
});
test("返回结构化复核冲突", async () => {
  const client = createPublicApiClient({
    baseUrl: "http://fixture",
    fetch: async () =>
      Response.json(
        {
          code: "conflict",
          message: "stale",
          conflict: { currentVersion: 1, latestDecision: null },
        },
        { status: 409 },
      ),
  });
  await assert.rejects(
    client.health(),
    (error) =>
      error instanceof ApiClientError &&
      error.status === 409 &&
      error.conflict !== undefined &&
      "currentVersion" in error.conflict,
  );
});
