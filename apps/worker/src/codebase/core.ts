import { matchesGlob } from "node:path";
import { z } from "zod";
import { GraphEntityKey, AttemptBudgetLimits } from "@issuelens/api-client";
import {
  tool,
  digest,
  type CodebaseGraphContribution,
  type CodebasePlugin,
  type ReviewToolContext,
} from "./plugin.ts";
import {
  fileKey,
  isIndexableFile,
  isManifest,
  isTest,
  locationsOf,
  searchLines,
} from "./files.ts";
import { safePath } from "./checkout.ts";

const str = { type: "string" },
  pos = { type: "integer", minimum: 1 };
const text = z.string().min(1).max(384);
const limit = z.number().int().min(1).max(40);
const exhausted = { truncated: true, reason: "Read budget exhausted" };
type QueryTool = Parameters<ReviewToolContext["recordQuery"]>[0]["tool"];
export async function logQuery(
  ctx: ReviewToolContext,
  tool: QueryTool,
  query: string,
  paths: string[],
) {
  const size = Buffer.byteLength(JSON.stringify({ query, paths }));
  const reservation = ctx.budget.reserveSourceRead(size, false);
  if (!reservation) return false;
  await ctx.recordQuery({
    evidenceKind: "code_query",
    commitSha: ctx.checkout.headSha,
    tool,
    query,
    paths,
    digestHash: digest(JSON.stringify([tool, query, paths])),
  });
  return true;
}
function repoTools(ctx: ReviewToolContext) {
  const fs = ctx.checkout;
  const paths = [...fs.files.keys()].sort(
    (a, b) => a.length - b.length || a.localeCompare(b),
  );
  const cache = new Map<string, Promise<Buffer | null>>();
  async function read(path: string, start: number, length: number) {
    const key = JSON.stringify([path, start, length]);
    const cached = cache.get(key);
    if (cached) return cached;
    const reservation = ctx.budget.reserveSourceRead(length, path);
    if (!reservation) return null;
    const pending = (async () => {
      try {
        ctx.signal.throwIfAborted();
        const bytes = await fs.read(path, length, start);
        if (bytes) reservation.settle(bytes.length);
        else reservation.cancel();
        return bytes;
      } catch (e) {
        reservation.cancel();
        cache.delete(key);
        throw e;
      }
    })();
    cache.set(key, pending);
    return pending;
  }
  async function window(path: string, start: number, end: number, cap = 8192) {
    const file = fs.files.get(path);
    if (!file) return null;
    const starts = locationsOf(fs, path)?.starts;
    const offset = starts ? starts[start - 1] : 0;
    if (offset === undefined || offset >= file.size) return null;
    const size = Math.min(cap, (starts?.[end] ?? file.size) - offset);
    if (size <= 0) return null;
    const bytes = await read(path, offset, size);
    if (!bytes || bytes.includes(0)) return null;
    const lines = bytes.toString("utf8").split(/\r?\n/);
    if (!lines.at(-1) || offset + bytes.length < file.size) lines.pop();
    const first = starts ? start : 1;
    const selected = lines.slice(start - first, end - first + 1);
    if (!selected.length) return null;
    return { path, blobSha: file.blobSha, startLine: start, lines: selected };
  }
  async function cite(path: string, startLine: number, lines: string[]) {
    const endLine = startLine + lines.length - 1,
      snippet = lines.join("\n");
    const receipt = await ctx.register({
      evidenceKind: "source_span",
      commitSha: fs.headSha,
      blobSha: fs.files.get(path)!.blobSha,
      path,
      startLine,
      endLine,
      snippet,
      digestHash: digest(snippet),
    });
    return { path, startLine, endLine, snippet, ...receipt };
  }
  return [
    tool(
      "list_files",
      "List tracked files at this commit. Optional directory, glob, and result limit.",
      { dir: str, pattern: str, limit: pos },
      async (args) => {
        const q = z
          .object({
            dir: text.optional(),
            pattern: text.optional(),
            limit: limit.default(24),
          })
          .parse(args);
        const dir = q.dir?.replace(/\/$/, "");
        const matches = paths
          .filter(
            (p) =>
              (!dir || dir === "." || p.startsWith(dir + "/")) &&
              (!q.pattern ||
                matchesGlob(p, q.pattern) ||
                matchesGlob(p.split("/").at(-1)!, q.pattern)),
          )
          .slice(0, q.limit);
        return (await logQuery(ctx, "list_files", JSON.stringify(q), matches))
          ? { paths: matches }
          : exhausted;
      },
      [],
    ),
    tool(
      "read_source_span",
      "Read and cite exact lines at the pinned commit. Use narrow line ranges.",
      { path: str, start: pos, end: pos },
      async (args) => {
        const q = z
          .object({
            path: text.refine(safePath),
            start: z.number().int().positive(),
            end: z.number().int().positive(),
          })
          .refine((v) => v.end >= v.start)
          .parse(args);
        const result = await window(q.path, q.start, q.end);
        return result
          ? cite(result.path, result.startLine, result.lines)
          : {
              truncated: true,
              reason: "Path or lines unavailable within the read budget",
            };
      },
    ),
    tool(
      "search_code",
      "Search a literal, case-insensitive string. Returns cited lines with context. Narrow the path prefix for common terms.",
      { query: str, pathPrefix: str, limit: pos },
      async (args) => {
        const q = z
          .object({
            query: text,
            pathPrefix: text.optional(),
            limit: limit.default(4),
          })
          .parse(args);
        const needle = q.query.toLowerCase();
        const candidates = paths.filter(
          (p) =>
            (!q.pathPrefix || p.startsWith(q.pathPrefix)) && isIndexableFile(p),
        );
        // Rank implementation before manifests and test fixtures for equally good text matches.
        const rank = (p: string) =>
          /^src\//.test(p) ? 0 : isManifest(p) ? 2 : isTest(p) ? 3 : 1;
        candidates.sort((a, b) => rank(a) - rank(b));
        const locations: { path: string; line: number }[] = [];
        for (const path of candidates) {
          for (const line of searchLines(
            fs,
            path,
            needle,
            Math.min(2, q.limit - locations.length),
          ))
            locations.push({ path, line });
          if (locations.length === q.limit) break;
        }
        const matched = [...new Set(locations.map((h) => h.path))];
        if (!(await logQuery(ctx, "search_code", JSON.stringify(q), matched)))
          return exhausted;
        const hits = [];
        for (const { path, line } of locations) {
          const result = await window(path, Math.max(1, line - 1), line + 1);
          if (result)
            hits.push(await cite(path, result.startLine, result.lines));
        }
        return {
          hits,
          truncated: hits.length < locations.length || hits.length === q.limit,
        };
      },
      ["query"],
    ),
    tool(
      "inspect_manifests",
      "Inspect pinned package engines, dependencies, scripts and build metadata. Each excerpt has citable line numbers.",
      {},
      async () => {
        const manifests = paths
          .filter(isManifest)
          .sort(
            (a, b) =>
              Number(b === "package.json") - Number(a === "package.json"),
          );
        const selected = manifests.slice(0, 3);
        if (!(await logQuery(ctx, "inspect_manifests", "", selected)))
          return exhausted;
        const results = [];
        for (const path of selected) {
          const result = await window(
            path,
            1,
            1000,
            Math.min(16384, AttemptBudgetLimits.maxBytes - ctx.budget.bytes),
          );
          if (!result) continue;
          const excerpts = [];
          if (path.endsWith("package.json")) {
            const { lines } = result;
            for (const [i, line] of lines.entries()) {
              if (
                !/^\s*"(?:engines|devEngines|dependencies|devDependencies|peerDependencies|optionalDependencies|scripts|packageManager|type|bin)"\s*:/.test(
                  line,
                )
              )
                continue;
              let end = i;
              if (line.trimEnd().endsWith("{"))
                while (
                  end + 1 < lines.length &&
                  end - i < 100 &&
                  !/^\s*}[,]?$/.test(lines[end]!)
                )
                  end++;
              excerpts.push(await cite(path, i + 1, lines.slice(i, end + 1)));
            }
          }
          if (!excerpts.length)
            excerpts.push(await cite(path, 1, result.lines.slice(0, 40)));
          results.push({ path, excerpts });
        }
        return {
          manifests: results,
          remaining: manifests.length - selected.length,
        };
      },
    ),
  ];
}
export const CoreRepoPlugin: CodebasePlugin = {
  id: "core",
  async index({ checkout }) {
    const paths = [...checkout.files.keys()].filter(isIndexableFile);
    const commit = GraphEntityKey.parse("commit:" + checkout.headSha);
    const nodes: CodebaseGraphContribution["nodes"] = [];
    for (const path of paths) {
      const bytes = await checkout.read(path, 2048);
      nodes.push({
        key: fileKey(path),
        label: path,
        ...(bytes && !bytes.includes(0)
          ? {
              preview: bytes.toString("utf8"),
              previewTruncated: bytes.length < checkout.files.get(path)!.size,
            }
          : {}),
      });
    }
    return {
      nodes,
      edges: nodes.map((n) => ({
        from: commit,
        to: n.key,
        relation: "contains_path",
        origin: "explicit",
      })),
    };
  },
  tools: repoTools,
};
