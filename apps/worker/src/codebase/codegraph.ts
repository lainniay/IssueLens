import { execFile } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { GraphEntityKey } from "@issuelens/api-client";
import { fileKey, isIndexableFile, isTest } from "./files.ts";
import { logQuery } from "./core.ts";
import {
  digest,
  tool,
  type CodebaseContext,
  type CodebaseGraphContribution,
  type CodebasePlugin,
} from "./plugin.ts";

const exec = promisify(execFile);
const symbol = z.object({
  name: z.string(),
  filePath: z.string(),
  startLine: z.number().int().positive(),
});
const match = z.union([
  symbol,
  z.object({ node: symbol }).transform((x) => x.node),
]);
const matches = z.union([
  match.array(),
  z.object({ callers: match.array() }).transform((x) => x.callers),
]);
type SymbolHit = z.infer<typeof symbol>;
export function CodegraphPlugin(bin: string | undefined) {
  let status: "disabled" | "unavailable" | "ready" = bin
    ? "unavailable"
    : "disabled";
  let project: string | undefined;
  let scratch: string | undefined;
  async function invoke(cwd: string, args: string[], signal: AbortSignal) {
    return (
      await exec(bin!, args, {
        cwd,
        signal,
        timeout: 60000,
        maxBuffer: 512 * 1024,
        env: {
          PATH: process.env.PATH,
          HOME: join(dirname(cwd), "home"),
          CODEGRAPH_NO_DAEMON: "1",
          DO_NOT_TRACK: "1",
        },
      })
    ).stdout;
  }
  async function query(
    cmd: string,
    name: string,
    ctx: CodebaseContext,
    path?: string,
  ) {
    const raw = await invoke(
      project!,
      [
        cmd,
        "--limit",
        "8",
        "--json",
        ...(path ? ["--file", path] : []),
        "--",
        name,
      ],
      ctx.signal,
    );
    return matches
      .parse(JSON.parse(raw))
      .filter(
        (x) =>
          ctx.checkout.files.has(x.filePath) && isIndexableFile(x.filePath),
      );
  }
  const key = (s: SymbolHit) => GraphEntityKey.parse("symbol:" + digestKey(s));
  function digestKey(s: SymbolHit) {
    return digest(JSON.stringify([s.filePath, s.startLine, s.name]));
  }
  async function disable() {
    status = "unavailable";
    if (scratch) await rm(scratch, { recursive: true, force: true });
    project = undefined;
  }
  const plugin: CodebasePlugin = {
    id: "codegraph",
    async index(ctx) {
      const empty = { nodes: [], edges: [] };
      if (!bin || !ctx.checkout.root) return empty;
      const graph: CodebaseGraphContribution = { nodes: [], edges: [] };
      try {
        await exec(bin, ["--version"], {
          signal: ctx.signal,
          timeout: 5000,
          env: { PATH: process.env.PATH },
        });
        scratch = await mkdtemp(join(tmpdir(), "issuelens-codegraph-"));
        project = join(scratch, "project");
        await mkdir(project);
        await mkdir(join(scratch, "home"));
        // The external index lives in a disposable project, separate from the immutable checkout.
        for (const path of ctx.checkout.files.keys()) {
          if (!isIndexableFile(path)) continue;
          const dest = join(project, path);
          await mkdir(dirname(dest), { recursive: true });
          await copyFile(join(ctx.checkout.root, path), dest);
          await chmod(dest, 0o444);
        }
        await invoke(
          project,
          ["init", ".", "--yes", "--local-only"],
          ctx.signal,
        );
        function define(s: SymbolHit) {
          graph.nodes.push({
            key: key(s),
            label: s.name,
            summary: s.filePath + ":" + s.startLine,
          });
          graph.edges.push({
            from: fileKey(s.filePath),
            to: key(s),
            relation: "defines",
            origin: "explicit",
          });
        }
        // Also seed the symbol graph from declarations in this repository’s entry files.
        const names = new Set(["main", "init"]);
        const sources = [...ctx.checkout.files.keys()]
          .filter((p) => /\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(p) && !isTest(p))
          .sort(
            (a, b) =>
              Number(/(?:^|\/)(?:index|main|app|lib)\./.test(b)) -
                Number(/(?:^|\/)(?:index|main|app|lib)\./.test(a)) ||
              a.length - b.length,
          );
        for (const path of sources.slice(0, 12)) {
          const text = await ctx.checkout.read(path, 8192);
          const declaration =
            /^(?:(?:export|default|async|pub|public)\s+)*(?:function|class|def|func|fn)\s+([A-Za-z_]\w*)/m.exec(
              text?.toString("utf8") ?? "",
            );
          if (declaration) names.add(declaration[1]!);
          if (names.size >= 8) break;
        }
        for (const name of names)
          for (const hit of await query("query", name, ctx)) {
            define(hit);
            for (const caller of await query(
              "callers",
              hit.name,
              ctx,
              hit.filePath,
            )) {
              define(caller);
              graph.edges.push({
                from: key(caller),
                to: key(hit),
                relation: "calls",
                origin: "explicit",
              });
            }
          }
        status = "ready";
        return graph;
      } catch {
        await disable();
        ctx.signal.throwIfAborted();
        return empty;
      }
    },
    tools(ctx) {
      if (status !== "ready") return [];
      return (["find_symbol", "get_symbol_references"] as const).map(
        (name, i) =>
          tool(
            name,
            "Locate pinned symbol definitions or callers. Read the returned source lines for evidence.",
            { symbol: { type: "string" } },
            async (args) => {
              const q = z
                .object({ symbol: z.string().min(1).max(200) })
                .parse(args);
              let hits: SymbolHit[];
              try {
                hits = await query(
                  i === 0 ? "query" : "callers",
                  q.symbol,
                  ctx,
                );
              } catch {
                ctx.signal.throwIfAborted();
                status = "unavailable";
                return { available: false };
              }
              return (await logQuery(
                ctx,
                name,
                q.symbol,
                hits.map((h) => h.filePath + ":" + h.startLine + " " + h.name),
              ))
                ? hits
                : { truncated: true };
            },
          ),
      );
    },
  };
  return Object.assign(plugin, { getStatus: () => status });
}
