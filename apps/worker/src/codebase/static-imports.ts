import ts from "typescript";
import { basename, dirname, extname, join } from "node:path/posix";
import type { CodebasePlugin, CodebaseGraphContribution } from "./plugin.ts";
import { fileKey, isTest, isIndexableFile, rememberLines } from "./files.ts";

const jsExtensions = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
];
export const StaticImportGraphPlugin: CodebasePlugin = {
  id: "static-imports",
  async index({ checkout: fs, signal }) {
    const paths = [...fs.files.keys()].filter(isIndexableFile);
    const byName = Map.groupBy(
      paths.filter((p) => !isTest(p)),
      (p) => basename(p),
    );
    const goPackages = Map.groupBy(
      paths.filter((p) => p.endsWith(".go") && !isTest(p)),
      (p) => dirname(p),
    );
    const goModules = [];
    for (const p of paths.filter((p) => basename(p) === "go.mod")) {
      const bytes = await fs.read(p, 8192);
      const name = /^module\s+(\S+)/m.exec(bytes?.toString() ?? "")?.[1];
      if (name) goModules.push({ name, dir: dirname(p) });
    }
    const edges: CodebaseGraphContribution["edges"] = [],
      seen = new Set<string>();
    function add(from: string, relation: string, to: string | undefined) {
      if (!to || from === to || !fs.files.has(to) || !isIndexableFile(to))
        return;
      const key = JSON.stringify([from, relation, to]);
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({
        from: fileKey(from),
        to: fileKey(to),
        relation,
        origin: relation === "covers" ? "inferred" : "explicit",
      });
    }
    for (const path of paths) {
      signal.throwIfAborted();
      if (fs.files.get(path)!.size > 512 * 1024) continue;
      const buf = await fs.read(path, 512 * 1024);
      if (!buf || buf.includes(0)) continue;
      rememberLines(fs, path, buf);
      const source = buf.toString("utf8"),
        dir = dirname(path);
      const dep = (candidates: string[]) => {
        const target = candidates.find((p) => fs.files.has(p));
        add(path, "imports", target);
        if (isTest(path) && target && !isTest(target))
          add(path, "covers", target);
      };
      if (jsExtensions.includes(extname(path))) {
        for (const { fileName } of ts.preProcessFile(source, true, true)
          .importedFiles) {
          if (!fileName.startsWith("./") && !fileName.startsWith("../"))
            continue;
          const base = join(dir, fileName);
          const stem = base.replace(/\.[cm]?jsx?$/, "");
          dep([
            base,
            ...jsExtensions.map((e) => stem + e),
            ...jsExtensions.map((e) => join(base, "index" + e)),
          ]);
        }
      } else if (path.endsWith(".py")) {
        for (const m of source.matchAll(
          /^\s*(?:from\s+([\w.]+)\s+import\s+([\w]+)|import\s+([\w.]+))/gm,
        )) {
          const spec = m[1] ?? m[3]!,
            dots = spec.match(/^\.+/)?.[0].length ?? 0;
          const module = spec.slice(dots).replaceAll(".", "/");
          const roots = dots
            ? [join(dir, "../".repeat(dots - 1), module)]
            : [module, join("src", module), join(dir, module)];
          dep(
            roots.flatMap((root) => [
              ...(m[2] ? [join(root, m[2]!) + ".py"] : []),
              root + ".py",
              join(root, "__init__.py"),
            ]),
          );
        }
      } else if (path.endsWith(".go")) {
        for (const block of source.matchAll(
          /^\s*import\s+(\([^)]*\)|[^\n]+)/gm,
        ))
          for (const m of block[1]!.matchAll(/"([^"]+)"/g)) {
            const spec = m[1]!;
            const mod = goModules.find(
              (m) => spec === m.name || spec.startsWith(m.name + "/"),
            );
            const local = mod
              ? join(mod.dir, spec.slice(mod.name.length))
              : spec.startsWith(".")
                ? join(dir, spec)
                : "";
            for (const file of goPackages.get(local) ?? [])
              add(path, "imports", file);
          }
      } else if (path.endsWith(".rs")) {
        for (const m of source.matchAll(/\bmod\s+(\w+)\s*;/g)) {
          const parent = /\/(?:lib|main|mod)\.rs$/.test("/" + path)
            ? dir
            : path.slice(0, -3);
          dep([join(parent, m[1]! + ".rs"), join(parent, m[1]!, "mod.rs")]);
        }
        for (const m of source.matchAll(
          /\buse\s+(crate|super|self)::([\w:]+)/g,
        )) {
          const base =
            m[1] === "crate"
              ? (path.match(/^(.*?\bsrc)\//)?.[1] ?? dir)
              : m[1] === "super"
                ? basename(path) === "mod.rs"
                  ? dirname(dir)
                  : dir
                : dir;
          const parts = m[2]!.split("::").filter(Boolean);
          const candidates = [];
          while (parts.length) {
            const stem = join(base, ...parts);
            candidates.push(stem + ".rs", join(stem, "mod.rs"));
            parts.pop();
          }
          dep(candidates);
        }
      }
      if (isTest(path)) {
        const name = basename(path)
          .replace(/^test_/, "")
          .replace(/_test\.|[.-](?:spec|test)\./, ".");
        const options = byName.get(name) ?? [];
        const target =
          options.find((p) => dirname(p) === dir) ??
          (options.length === 1 ? options[0] : undefined);
        add(path, "covers", target);
      }
    }
    return { nodes: [], edges };
  },
};
