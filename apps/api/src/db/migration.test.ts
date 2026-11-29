import { test } from "node:test";
import assert from "node:assert/strict";
import { Health } from "@issuelens/contracts";
import { migrate } from "./migrate.ts";
import { openPool } from "./client.ts";
import { createApp } from "../http/app.ts";
test("独立 OceanBase 重放迁移并读取真实 HTTP 健康状态", async () => {
  assert.equal(process.env.OB_DATABASE, "issuelens_test");
  const pool = openPool();
  try {
    await migrate(pool);
    await migrate(pool);
    const response = await createApp(pool, "integration-test-token").request(
      "/v1/health",
    );
    assert.equal(response.status, 200);
    const health = Health.parse(await response.json());
    assert.match(health.version, /4\.3\.5\.6/);
    console.log(health);
  } finally {
    await pool.end();
  }
});
