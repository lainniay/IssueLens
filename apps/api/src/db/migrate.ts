import { readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { execAffecting, openPool, queryRows, type DbPool } from "./client.ts";
export async function migrate(pool: DbPool) {
  const dir = new URL("./migrations/", import.meta.url);
  await execAffecting(
    pool,
    "CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(120) PRIMARY KEY, digest CHAR(64) NOT NULL)",
  );
  for (const name of (await readdir(dir))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const source = await readFile(new URL(name, dir), "utf8");
    const digest = createHash("sha256").update(source).digest("hex");
    const [record] = await queryRows(
      pool,
      "SELECT digest FROM schema_migrations WHERE name=?",
      [name],
      z.object({ digest: z.string() }),
    );
    if (record) {
      if (record.digest !== digest)
        throw new Error("已执行的迁移被修改: " + name);
      continue;
    }
    for (const statement of source
      .split(/;\s*(?:\n|$)/)
      .map((part) => part.trim())
      .filter(Boolean)) {
      // OceanBase DDL commits independently of the migration ledger.
      const column = /^ALTER TABLE (\w+) ADD COLUMN (\w+) /i.exec(statement);
      if (column) {
        const existing = await queryRows(
          pool,
          "SELECT column_name AS name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name=?",
          [column[1]!, column[2]!],
          z.object({ name: z.string() }),
        );
        if (existing.length) continue;
      }
      await execAffecting(pool, statement);
    }
    await execAffecting(
      pool,
      "INSERT INTO schema_migrations(name,digest) VALUES (?,?)",
      [name, digest],
    );
  }
}
if (import.meta.main) {
  const pool = openPool();
  try {
    await migrate(pool);
  } finally {
    await pool.end();
  }
}
