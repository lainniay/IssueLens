import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

function query(statement: string): string {
  return execFileSync("docker", ["compose", "exec", "-T", "oceanbase", "sh", "-c",
    'MYSQL_PWD="$OB_TENANT_PASSWORD" exec obclient -h127.0.0.1 -P2881 -uroot@test -Dissuelens -BN'],
  { input: statement + ";\n", encoding: "utf8", timeout: 120_000 }).trim();
}

const table = "il_smoke_" + randomUUID().replaceAll("-", "");
const diagnostics = query("SELECT VERSION(); SHOW VARIABLES LIKE 'ob_vector_memory_limit_percentage'; SHOW PARAMETERS LIKE 'ob_vector_memory_limit_percentage'; SELECT UNIT_ID, MEMORY_SIZE FROM oceanbase.GV$OB_UNITS");
console.log(diagnostics);
function vector(i: number) {
  const angle = i / 10;
  return JSON.stringify([Math.cos(angle), Math.sin(angle), ...Array<number>(1022).fill(0)]);
}
const ddl = `CREATE TABLE ${table} (
  id INT PRIMARY KEY, embedding VECTOR(1024) NOT NULL,
  VECTOR INDEX vidx (embedding) WITH (distance=cosine, type=hnsw, lib=vsag)
)`;
query(ddl);
let report: string;
try {
  const values = Array.from({ length: 10 }, (_, i) => `(${i}, '${vector(i)}')`);
  query(`INSERT INTO ${table} VALUES ${values.join(", ")}`);
  assert.equal(query(`SELECT COUNT(*) FROM ${table}`), "10");
  const select = `SELECT id FROM ${table} ORDER BY cosine_distance(embedding, '${vector(0)}')`;
  const exact = select + " LIMIT 5";
  const approximate = select + " APPROXIMATE LIMIT 5";
  const exactIds = query(exact).split("\n");
  const approximateIds = query(approximate).split("\n");
  assert.deepEqual(exactIds, ["0", "1", "2", "3", "4"]);
  assert.equal(approximateIds.length, 5);
  assert.equal(new Set(approximateIds).size, 5);
  assert.ok(approximateIds.every(id => /^[0-9]$/.test(id)));
  report = [
    "# OceanBase HNSW 冒烟实测", new Date().toISOString(), "## 实例与租户参数",
    "```text\n" + diagnostics + "\n```", "## 成功执行的建表语句", "```sql\n" + ddl + "\n```",
    "归一化向量 10 条，维度 1024。", "精确 Top-5：" + exactIds.join(", "),
    "近似 Top-5：" + approximateIds.join(", "), "## 精确检索计划",
    "```text\n" + query("EXPLAIN " + exact) + "\n```", "## 近似检索计划",
    "```text\n" + query("EXPLAIN " + approximate) + "\n```",
  ].join("\n\n");
} finally {
  query("DROP TABLE " + table);
}
writeFileSync(new URL("../docs/oceanbase-smoke-notes.md", import.meta.url), report + "\n");
console.log("HNSW 冒烟通过，已保存两份执行计划");
