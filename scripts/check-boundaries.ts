import { readFileSync } from "node:fs";
import { globSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";

const dependencies: Record<string, readonly string[]> = {
  web: ["api-client"],
  worker: ["api-client"],
  api: ["contracts"],
  "api-client": ["contracts"],
  contracts: [],
};
const ownership: Record<string, string> = {
  file_embeddings: "retrieval",
  issue_tags: "triage",
  issue_clusters: "triage",
  issue_cluster_members: "triage",
  repositories: "repositories",
  snapshots: "repositories",
  snapshot_issues: "issues",
  issue_versions: "issues",
  issue_embeddings: "retrieval",
  graph_entities: "graph",
  graph_edges: "graph",
  tasks: "tasks",
  task_attempts: "tasks",
  scan_batches: "tasks",
  task_evidence_reads: "reviews",
  retrieval_members: "retrieval",
  review_reports: "reviews",
  review_evidences: "reviews",
  review_decisions: "reviews",
  settings: "settings",
};
let errors = 0;
for (const file of globSync([
  "apps/*/src/**/*.{ts,tsx}",
  "packages/*/src/**/*.{ts,tsx}",
  "scripts/*.ts",
])) {
  const [group, pkg = ""] = file.split("/");
  const root = resolve(group === "scripts" ? group : group + "/" + pkg);
  const ast = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  function inspect(node: ts.Node) {
    function reject(reason: string) {
      console.error(
        file +
          ":" +
          (ast.getLineAndCharacterOfPosition(node.getStart()).line + 1) +
          " " +
          reason,
      );
      errors++;
    }
    if (node.kind === ts.SyntaxKind.AnyKeyword) reject("禁止显式 any");
    if (ts.isStringLiteralLike(node)) {
      const id = node.text;
      const parent = node.parent;
      if (
        ts.isImportDeclaration(parent) ||
        ts.isExportDeclaration(parent) ||
        ts.isExternalModuleReference(parent) ||
        (ts.isCallExpression(parent) &&
          (parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
            parent.expression.getText() === "require")) ||
        (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent))
      ) {
        const local = relative(root, resolve(dirname(file), id));
        if (
          id.startsWith(".") &&
          (local === ".." || local.startsWith(".." + sep))
        )
          reject("跨包相对导入");
        if (
          id.startsWith("@issuelens/") &&
          !dependencies[pkg]?.includes(id.slice("@issuelens/".length))
        )
          reject("非法工作区依赖或子路径");
        if (/^mysql2(?:\/|$)/.test(id) && pkg !== "api" && group !== "scripts")
          reject("数据库驱动越界");
      }
    }
    if (
      file.startsWith("apps/api/src/modules/") &&
      (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))
    ) {
      const sql = node.getText();
      for (const match of sql.matchAll(
        /\b(?:FROM|JOIN|UPDATE|INTO|DELETE\s+FROM)\s+`?(\w+)/gi,
      )) {
        const owner = ownership[(match[1] ?? "").toLowerCase()];
        if (owner && file !== "apps/api/src/modules/" + owner + "/repo.ts")
          reject("SQL 表归属 " + owner);
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(ast);
}
if (errors) process.exitCode = 1;
