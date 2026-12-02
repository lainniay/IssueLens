import { basename } from "node:path";
import { GraphEntityKey } from "@issuelens/api-client";
import type { Checkout } from "./checkout.ts";

export const isManifest = (path: string) =>
  /^(package\.json|tsconfig(?:\.[\w.-]+)?\.json|Cargo\.toml|pyproject\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|Dockerfile(?:\..+)?|Makefile)$/.test(
    basename(path),
  ) || /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
export const isTest = (path: string) =>
  /(^|\/)(__tests__|tests?|specs?)\/|(^|[./_])(test|spec)[._]/i.test(path);
export const isIndexableFile = (path: string) =>
  isManifest(path) ||
  /\.(?:[cm]?[jt]sx?|pyi?|go|rs|java|kt|kts|c|cc|cpp|h|hpp|cs|swift|rb|php|scala|sh|bash|lua|r|sql|html?|css|scss|vue|svelte|dart|ex|exs|clj|hs|zig|sol|mli?|fsx?)$/i.test(
    path,
  );
export const fileKey = (path: string) =>
  GraphEntityKey.parse((isTest(path) ? "test:" : "file:") + path);

// Search the index for line locations. A citation always reads the original pinned blob.
interface Locations {
  starts: number[];
  searchable: string;
}
const locations = new WeakMap<Checkout, Map<string, Locations>>();
export function rememberLines(fs: Checkout, path: string, bytes: Buffer) {
  let index = locations.get(fs);
  if (!index) {
    index = new Map();
    locations.set(fs, index);
  }
  const starts = [0];
  for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1))
    starts.push(i + 1);
  if (starts.at(-1)! < bytes.length) starts.push(bytes.length);
  index.set(path, { starts, searchable: bytes.toString("utf8").toLowerCase() });
}
export const locationsOf = (fs: Checkout, path: string) =>
  locations.get(fs)?.get(path);
export function searchLines(
  fs: Checkout,
  path: string,
  needle: string,
  limit: number,
) {
  const source = locationsOf(fs, path)?.searchable;
  if (!source) return [];
  const hits: number[] = [];
  let line = 1,
    start = 0;
  for (
    let at = source.indexOf(needle);
    at >= 0 && hits.length < limit;
    at = source.indexOf(needle, start)
  ) {
    for (
      let next = source.indexOf("\n", start);
      next >= 0 && next < at;
      next = source.indexOf("\n", next + 1)
    )
      line++;
    hits.push(line);
    const end = source.indexOf("\n", at);
    if (end < 0) break;
    start = end + 1;
    line++;
  }
  return hits;
}
