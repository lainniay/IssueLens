import { z } from "zod";
import { GraphEntityKey, ModuleKey } from "@issuelens/api-client";
import type { SourceIndex } from "./source.ts";

export const Modules = z
  .array(
    z.object({
      key: ModuleKey,
      title: z.string(),
      summary: z.string(),
      paths: z.string().array(),
    }),
  )
  .min(1)
  .max(8);
export type ModuleMap = z.infer<typeof Modules>;
export type Ask = (
  instruction: string,
  data: unknown,
  signal: AbortSignal,
) => Promise<unknown>;
// Retry malformed provider output at the request boundary, without discarding indexed batches.
export async function askStructured<T>(
  ask: Ask,
  schema: { parse(v: unknown): T },
  instruction: string,
  data: unknown,
  signal: AbortSignal,
): Promise<T> {
  let feedback = "";
  for (let attempt = 1; ; attempt++) {
    try {
      return schema.parse(await ask(instruction + feedback, data, signal));
    } catch (error) {
      if (
        attempt === 3 ||
        !(error instanceof SyntaxError || error instanceof z.ZodError)
      )
        throw error;
      signal.throwIfAborted();
      const problem =
        error instanceof z.ZodError
          ? error.issues
              .slice(0, 3)
              .map((i) => i.path.join(".") + " " + i.code)
              .join(", ")
          : "invalid JSON syntax";
      feedback =
        " The previous response failed validation (" +
        problem +
        "). Use short strings, double-quoted keys and valid JSON.";
    }
  }
}
export function moduleMapper(ask: Ask) {
  return async (index: SourceIndex, signal: AbortSignal) =>
    askStructured(
      ask,
      Modules,
      '根据 README 和文件路径划分 3–8 个核心代码模块。所有 title 和 summary 必须使用简洁、专业的简体中文（不要使用英文句子）。仅返回 JSON 数组 [{"key":"module:slug","title":"模块中文名","summary":"一句话中文职责概述","paths":["目录前缀或文件路径"]}]。需包含测试模块及 "." 兜底项。key 必须保持小写英文单词加短横线格式（如 module:mcp-server）。',
      {
        readme: index.readme,
        paths: [
          ...new Set(
            index.nodes
              .filter(isFile)
              .map((n) => n.label.split("/").slice(0, 3).join("/")),
          ),
        ].slice(0, 1000),
      },
      signal,
    );
}
export const isFile = (node: SourceIndex["nodes"][number]) =>
  /^(file|test):/.test(node.key);
export function mapFiles(index: SourceIndex, modules: ModuleMap) {
  const files = index.nodes.filter(isFile);
  const rules = modules
    .flatMap((m) =>
      m.paths.map((path) => ({
        path: path.replace(/^\.\//, "").replace(/\/$/, ""),
        m,
      })),
    )
    .sort((a, b) => b.path.length - a.path.length);
  for (const m of modules)
    index.nodes.push({
      key: GraphEntityKey.parse(m.key),
      label: m.title,
      summary: m.summary,
    });
  const titles = new Map(index.nodes.map((n) => [n.key, n.label]));
  for (const node of files) {
    const rule =
      rules.find(
        (r) => r.path === node.label || node.label.startsWith(r.path + "/"),
      ) ?? rules.find((r) => r.path === ".");
    const prs = index.edges
      .filter((e) => e.to === node.key && e.relation === "modifies")
      .map((e) => titles.get(e.from));
    node.summary = [
      node.key.startsWith("test:") ? "Test" : "Source",
      node.label,
      rule?.m.title,
      rule?.m.summary,
      ...prs,
    ]
      .filter(Boolean)
      .join(" · ");
    if (rule)
      index.edges.push({
        from: GraphEntityKey.parse(rule.m.key),
        to: node.key,
        relation: "owns_file",
        origin: "inferred",
      });
  }
}
