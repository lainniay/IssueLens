import type { Checkout } from "./checkout.ts";
import { CoreRepoPlugin } from "./core.ts";
import { StaticImportGraphPlugin } from "./static-imports.ts";
import { CodegraphPlugin } from "./codegraph.ts";
import type { CodebaseGraphContribution, ReviewToolContext } from "./plugin.ts";

export function codebasePlugins(bin?: string) {
  const external = CodegraphPlugin(bin);
  const plugins = [CoreRepoPlugin, StaticImportGraphPlugin, external];
  let indexed: Promise<CodebaseGraphContribution> | undefined;
  async function build(checkout: Checkout, signal: AbortSignal) {
    const result: CodebaseGraphContribution = { nodes: [], edges: [] };
    for (const plugin of plugins) {
      const part = await plugin.index?.({ checkout, signal });
      if (part) {
        result.nodes.push(...part.nodes);
        result.edges.push(...part.edges);
      }
    }
    return result;
  }
  return {
    index(checkout: Checkout, signal: AbortSignal) {
      indexed ??= build(checkout, signal).catch((error) => {
        indexed = undefined;
        throw error;
      });
      return indexed;
    },
    tools: (ctx: ReviewToolContext) =>
      plugins.flatMap((p) => p.tools?.(ctx) ?? []),
    status: external.getStatus,
  };
}
const registries = new WeakMap<Checkout, ReturnType<typeof codebasePlugins>>();
export function registry(fs: Checkout, bin?: string) {
  let plugins = registries.get(fs);
  if (!plugins) {
    plugins = codebasePlugins(bin);
    registries.set(fs, plugins);
  }
  return plugins;
}
