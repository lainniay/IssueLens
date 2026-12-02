import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AttemptBudgetLimits,
  type EvidenceInput,
  type Infer,
} from "@issuelens/api-client";
import { BudgetTracker } from "../review/budget.ts";
import {
  memoryCheckout,
  safePath,
  checkout,
  type Checkout,
} from "./checkout.ts";
import { codebasePlugins } from "./registry.ts";
import { CodegraphPlugin } from "./codegraph.ts";
import { githubSource } from "../scan/source.ts";
import type { CodebasePlugin, ReviewToolContext } from "./plugin.ts";

const headSha = "a".repeat(40);
const signal = new AbortController().signal;
const manifest =
  '{\n  "engines": {"node": ">=20 <25"},\n  "dependencies": {"parser": "1"}\n}';
const entries = {
  "package.json": manifest,
  "tsconfig.json": "{}",
  Dockerfile: "FROM scratch",
  Makefile: "all:",
  "Cargo.toml": "[package]",
  "pyproject.toml": "[project]",
  "pom.xml": "<project/>",
  "build.gradle": "plugins {}",
  ".github/workflows/ci.yml": "name: Build",
  "src/foo.ts": "export const foo = 1;",
  "src/foo.test.ts": 'import { foo } from "./foo.js";',
  "src/bar.js": '// require("./fake");\nconst m = require("./foo");',
  "src/fake.js": "export default 1;",
  "pkg/foo.py": "def sample(): pass",
  "pkg/test_foo.py": "from .foo import sample",
  "go.mod": "module example.org/demo",
  "cmd/main.go": 'package main\nimport (\n "example.org/demo/tools"\n)',
  "tools/foo.go": "package tools",
  "tools/foo_test.go": "package tools",
  "rust/src/lib.rs": "mod parser;",
  "rust/src/parser.rs": "pub fn parse() {}",
  "rust/src/run.rs": "use crate::parser::parse;",
};
function context(fs: Checkout) {
  const ledger: Infer<typeof EvidenceInput>[] = [];
  const ctx: ReviewToolContext = {
    checkout: fs,
    budget: new BudgetTracker(),
    signal,
    register: async (ev) => {
      ledger.push(ev);
      return { reference: "E" + ledger.length };
    },
    recordQuery: async (ev) => {
      ledger.push(ev);
    },
  };
  return { ctx, ledger };
}
function invoke(
  plugin: Pick<CodebasePlugin, "tools">,
  ctx: ReviewToolContext,
  name: string,
  args: object,
) {
  const tool = plugin.tools?.(ctx).find((t) => t.name === name);
  assert.ok(tool, name);
  return tool.execute("call", args);
}
test("manifests, static imports and source-test pairings use tracked files", async () => {
  const fs = memoryCheckout(headSha, entries),
    plugins = codebasePlugins();
  const graph = await plugins.index(fs, signal);
  for (const path of Object.keys(entries))
    assert.ok(
      graph.nodes.some((n) => n.label === path && n.preview),
      path,
    );
  for (const [from, to, relation] of [
    ["test:src/foo.test.ts", "file:src/foo.ts", "imports"],
    ["test:src/foo.test.ts", "file:src/foo.ts", "covers"],
    ["file:src/bar.js", "file:src/foo.ts", "imports"],
    ["test:pkg/test_foo.py", "file:pkg/foo.py", "imports"],
    ["test:pkg/test_foo.py", "file:pkg/foo.py", "covers"],
    ["file:cmd/main.go", "file:tools/foo.go", "imports"],
    ["test:tools/foo_test.go", "file:tools/foo.go", "covers"],
    ["file:rust/src/lib.rs", "file:rust/src/parser.rs", "imports"],
    ["file:rust/src/run.rs", "file:rust/src/parser.rs", "imports"],
  ])
    assert.ok(
      graph.edges.some(
        (e) => e.from === from && e.to === to && e.relation === relation,
      ),
      from + " " + relation + " " + to,
    );
  assert.ok(
    !graph.edges.some(
      (e) => e.from === "file:src/bar.js" && e.to === "file:src/fake.js",
    ),
  );
  assert.equal(plugins.status(), "disabled");
});
test("all local tools account for reads and log pinned, verifiable locations", async () => {
  const fs = memoryCheckout(headSha, {
    ...entries,
    "src/large.ts":
      "let pad=0;\n".repeat(1800) + "export const interesting = 42;\n",
  });
  const plugins = codebasePlugins(),
    { ctx, ledger } = context(fs);
  await plugins.index(fs, signal);
  await invoke(plugins, ctx, "list_files", { dir: "src", pattern: "*.ts" });
  await invoke(plugins, ctx, "search_code", { query: "interesting" });
  await invoke(plugins, ctx, "inspect_manifests", {});
  await invoke(plugins, ctx, "read_source_span", {
    path: "package.json",
    start: 2,
    end: 2,
  });
  for (const name of ["list_files", "search_code", "inspect_manifests"])
    assert.ok(
      ledger.some((e) => e.evidenceKind === "code_query" && e.tool === name),
      name,
    );
  assert.ok(
    ledger.some(
      (e) =>
        e.evidenceKind === "source_span" &&
        e.path === "src/large.ts" &&
        e.endLine === 1801,
    ),
  );
  const sha = createHash("sha1")
    .update("blob " + Buffer.byteLength(manifest) + "\0" + manifest)
    .digest("hex");
  assert.ok(
    ledger.some(
      (e) =>
        e.evidenceKind === "source_span" &&
        e.blobSha === sha &&
        e.startLine === 2 &&
        e.endLine === 2 &&
        e.snippet === manifest.split("\n")[1],
    ),
  );
  assert.ok(
    ctx.budget.bytes > 0 && ctx.budget.bytes < 8192 && ctx.budget.files <= 12,
  );
});
test("parallel cache hits share a reservation, failed reads release it, exhausted tools stay under budget", async () => {
  const fs = memoryCheckout(headSha, entries),
    plugins = codebasePlugins(),
    { ctx, ledger } = context(fs);
  await plugins.index(fs, signal);
  const tools = plugins.tools(ctx);
  const review = { tools: () => tools };
  const args = { path: "package.json", start: 2, end: 2 },
    read = fs.read;
  fs.read = async () => {
    throw Error("disk failure");
  };
  await assert.rejects(
    invoke(review, ctx, "read_source_span", args),
    /disk failure/,
  );
  assert.equal(ctx.budget.files, 0);
  fs.read = read;
  await Promise.all(
    [1, 2].map(() => invoke(review, ctx, "read_source_span", args)),
  );
  assert.equal(ctx.budget.files, 1);
  ctx.budget.bytes = AttemptBudgetLimits.maxBytes;
  const before = ledger.length;
  await invoke(review, ctx, "list_files", {});
  await invoke(review, ctx, "search_code", { query: "const" });
  await invoke(review, ctx, "inspect_manifests", {});
  await invoke(review, ctx, "read_source_span", {
    path: "src/foo.ts",
    start: 1,
    end: 1,
  });
  assert.equal(ctx.budget.bytes, AttemptBudgetLimits.maxBytes);
  assert.equal(ledger.length, before);
});
test("checkout addresses and paths cannot escape their repository", () => {
  for (const p of [
    "../foo",
    "/etc/passwd",
    "lib/../../secret",
    "lib/.git/config",
    "dir\\file",
  ])
    assert.equal(safePath(p), false);
  assert.throws(() =>
    checkout("https://github.com/../repo", headSha, undefined, signal),
  );
  assert.throws(() =>
    checkout("https://elsewhere.test/owner/repo", headSha, undefined, signal),
  );
  assert.throws(() =>
    checkout("https://github.com/owner/repo", "main", undefined, signal),
  );
});
test("optional CLI contributes symbols and calls or falls back when unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "issuelens-cli-test-"));
  try {
    const name = "main.ts";
    await writeFile(join(root, name), "export function main(){}");
    const fs = {
      ...memoryCheckout(headSha, { [name]: "export function main(){}" }),
      root,
    };
    const closed = CodegraphPlugin(join(root, "absent"));
    assert.deepEqual(await closed.index?.({ checkout: fs, signal }), {
      nodes: [],
      edges: [],
    });
    assert.equal(closed.getStatus(), "unavailable");
    assert.deepEqual(closed.tools?.(context(fs).ctx), []);
    const bin = join(root, "codegraph");
    await writeFile(
      bin,
      [
        "#!/bin/sh",
        'case "$1" in',
        "  --version|init) exit 0;;",
        '  query) echo \'[{"node":{"name":"main","filePath":"main.ts","startLine":1}}]\';;',
        '  callers) echo \'{"callers":[{"name":"run","filePath":"main.ts","startLine":2}]}\';;',
        "  *) exit 1;;",
        "esac",
      ].join("\n"),
    );
    await chmod(bin, 0o700);
    const plugin = CodegraphPlugin(bin),
      graph = await plugin.index?.({ checkout: fs, signal });
    assert.equal(plugin.getStatus(), "ready");
    assert.ok(graph?.edges.some((e) => e.relation === "calls"));
    const { ctx, ledger } = context(fs);
    await invoke(plugin, ctx, "find_symbol", { symbol: "main" });
    await invoke(plugin, ctx, "get_symbol_references", { symbol: "main" });
    assert.equal(ledger.length, 2);
    await writeFile(bin, "#!/bin/sh\nexit 1");
    const incompatible = CodegraphPlugin(bin);
    assert.deepEqual(await incompatible.index?.({ checkout: fs, signal }), {
      nodes: [],
      edges: [],
    });
    assert.equal(incompatible.getStatus(), "unavailable");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("every open issue page is scanned; PRs and closed records stay outside membership", async (t) => {
  let pages = 0;
  const date = "2025-01-01T00:00:00Z";
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/commits"))
      return Response.json([
        {
          sha: headSha,
          commit: { message: "Snapshot", tree: { sha: headSha } },
        },
      ]);
    assert.equal(url.searchParams.get("state"), "open");
    assert.equal(url.searchParams.has("since"), false);
    const page = ++pages,
      record = {
        number: page,
        title: "open",
        body: null,
        created_at: date,
        updated_at: date,
        state: "open",
        labels: [],
      };
    return Response.json(
      [
        record,
        { ...record, number: 100 + page, pull_request: {} },
        { ...record, number: 200 + page, state: "closed" },
      ],
      { headers: page < 7 ? { link: '<next>; rel="next"' } : {} },
    );
  });
  const index = await githubSource(
    "https://github.com/test/repo",
    undefined,
  ).index(signal);
  assert.equal(pages, 7);
  assert.deepEqual(
    index.issues.map((i) => i.issueNumber),
    [1, 2, 3, 4, 5, 6, 7],
  );
});
