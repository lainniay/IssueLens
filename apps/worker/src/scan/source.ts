import { createHash } from "node:crypto";
import { z } from "zod";
import {
  IssueVersionId,
  type Infer,
  type Issue,
  type GraphNode,
  type GraphEdge,
} from "@issuelens/api-client";
type IssueRow = Infer<typeof Issue>;
export interface SourceIndex {
  headSha: string;
  cursor?: string;
  issues: IssueRow[];
  nodes: Infer<typeof GraphNode>[];
  edges: Infer<typeof GraphEdge>[];
  gaps: string[];
}
export interface GitHubSource {
  index(signal: AbortSignal): Promise<SourceIndex>;
  read(
    path: string,
    sha: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ content: Buffer | null; consumedBytes: number } | null>;
  ci(
    sha: string,
    signal: AbortSignal,
  ): Promise<{ runId: string; runAttempt: number; headSha: string } | null>;
}
export function versionId(
  repo: string,
  issue: Omit<IssueRow, "issueVersionId">,
) {
  const hex = createHash("sha256")
    .update(JSON.stringify([repo, issue]))
    .digest("hex");
  return IssueVersionId.parse(
    [
      hex.slice(0, 8),
      hex.slice(8, 12),
      "4" + hex.slice(13, 16),
      "8" + hex.slice(17, 20),
      hex.slice(20, 32),
    ].join("-"),
  );
}
import { GraphEntityKey as graphSchema } from "@issuelens/api-client";
const graphKey = (key: string) => graphSchema.parse(key);
export class SourceHttpError extends Error {
  readonly status: number;
  constructor(status: number) {
    super("GitHub HTTP " + status);
    this.status = status;
  }
}
export function githubSource(
  url: string,
  token: string | undefined,
  since?: string | null,
  onUnavailable?: (error: SourceHttpError) => void,
): GitHubSource {
  const root = "https://api.github.com/repos" + new URL(url).pathname;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (token) headers.Authorization = "Bearer " + token;
  async function get(path: string, signal: AbortSignal, accept?: string) {
    const r = await fetch(root + path, {
      headers: accept ? { ...headers, Accept: accept } : headers,
      signal,
    });
    if (!r.ok) {
      const error = new SourceHttpError(r.status);
      // Pi can turn tool exceptions into model input. Stop the attempt on upstream unavailability.
      if (r.status === 429 || r.status >= 500) onUnavailable?.(error);
      throw error;
    }
    return r;
  }
  const meta = z.object({
    number: z.number(),
    title: z.string(),
    body: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    labels: z.array(z.object({ name: z.string() })),
    pull_request: z.unknown().optional(),
  });
  return {
    async index(signal) {
      const started = new Date().toISOString();
      let cursor = started;
      const commits = z
        .array(
          z.object({
            sha: z.string(),
            commit: z.object({
              message: z.string(),
              tree: z.object({ sha: z.string() }),
            }),
          }),
        )
        .nonempty()
        .parse(await (await get("/commits?per_page=1", signal)).json());
      const issues: IssueRow[] = [],
        nodes: SourceIndex["nodes"] = [],
        edges: SourceIndex["edges"] = [],
        gaps: string[] = [];
      for (let page = 1; page <= 5; page++) {
        const res = await get(
          "/issues?state=all&sort=updated&direction=asc&per_page=100&page=" +
            page +
            (since ? "&since=" + encodeURIComponent(since) : ""),
          signal,
        );
        const records = meta.array().parse(await res.json());
        for (const raw of records) {
          const key = graphKey(
            (raw.pull_request ? "pr:" : "issue:") + raw.number,
          );
          nodes.push({ key, label: raw.title });
          if (raw.pull_request) continue;
          const item = {
            issueNumber: raw.number,
            title: raw.title,
            body: raw.body ?? "",
            labels: raw.labels.map((l) => l.name),
            createdAt: raw.created_at,
            updatedAt: raw.updated_at,
          };
          issues.push({ ...item, issueVersionId: versionId(url, item) });
        }
        if (!res.headers.get("link")?.includes('rel="next"')) break;
        if (page === 5) {
          cursor = records.at(-1)?.updated_at ?? started;
          gaps.push(
            "Issue/PR metadata capped at 500 entries; resume from last updated time",
          );
        }
      }
      const known = new Set(nodes.map((n) => n.key));
      for (const i of issues)
        for (const m of i.body.matchAll(/#(\d+)/g)) {
          const to = graphKey("pr:" + m[1]);
          if (known.has(to))
            edges.push({
              from: graphKey("issue:" + i.issueNumber),
              to,
              relation: "references",
              origin: "explicit",
            });
        }
      const headSha = commits[0].sha;
      const head = commits[0].commit;
      const tree = z
        .object({
          truncated: z.boolean(),
          tree: z.array(z.object({ type: z.string(), path: z.string() })),
        })
        .parse(
          await (
            await get("/git/trees/" + head.tree.sha + "?recursive=1", signal)
          ).json(),
        );
      if (tree.truncated || tree.tree.length > 500)
        gaps.push("File path metadata limited to 500 tree entries");
      const commit = graphKey("commit:" + headSha);
      nodes.push({
        key: commit,
        label: head.message.split("\n")[0] ?? headSha,
      });
      for (const match of head.message.matchAll(/#(\d+)/g)) {
        for (const kind of ["issue", "pr"]) {
          const key = graphKey(kind + ":" + match[1]);
          if (known.has(key))
            edges.push({
              from: key,
              to: commit,
              relation: "references",
              origin: "explicit",
            });
        }
      }
      for (const file of tree.tree.slice(0, 500)) {
        if (file.type !== "blob") continue;
        const kind = /(^|\/)(__tests__|tests?)\/|[._](test|spec)\./i.test(
          file.path,
        )
          ? "test"
          : "file";
        const key = graphKey(kind + ":" + file.path);
        nodes.push({ key, label: file.path });
        edges.push({
          from: commit,
          to: key,
          relation: "contains_path",
          origin: "explicit",
        });
      }
      return { issues, nodes, edges, gaps, cursor, headSha };
    },
    async read(path, sha, limit, signal) {
      if (
        path.split("/").some((p) => !p || p === "." || p === "..") ||
        /(^|\/)(dist|vendor|node_modules|build)\//.test(path)
      )
        return null;
      const response = await get(
        "/contents/" +
          path.split("/").map(encodeURIComponent).join("/") +
          "?ref=" +
          encodeURIComponent(sha),
        signal,
        "application/vnd.github.raw+json",
      );
      const reader = response.body?.getReader({ mode: "byob" });
      if (!reader) return null;
      const parts: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read(new Uint8Array(limit + 1 - size));
          if (part.done)
            return { content: Buffer.concat(parts), consumedBytes: size };
          size += part.value.byteLength;
          if (size > limit) return { content: null, consumedBytes: size };
          parts.push(part.value);
        }
      } finally {
        await reader.cancel();
      }
    },
    async ci(sha, signal) {
      const res = z
        .object({
          workflow_runs: z.array(
            z.object({
              id: z.number(),
              run_attempt: z.number(),
              head_sha: z.string(),
            }),
          ),
        })
        .parse(
          await (
            await get("/actions/runs?per_page=1&head_sha=" + sha, signal)
          ).json(),
        );
      const r = res.workflow_runs[0];
      return r
        ? {
            runId: String(r.id),
            runAttempt: r.run_attempt,
            headSha: r.head_sha,
          }
        : null;
    },
  };
}
