import { checkout, type Checkout } from "../codebase/checkout.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  GraphEntityKey,
  IssueVersionId,
  type Infer,
  type Issue,
  type Delta,
  type GraphEdge,
} from "@issuelens/api-client";
type IssueRow = Infer<typeof Issue>;
export interface SourceIndex {
  readme?: string;
  headSha: string;
  cursor?: string;
  issues: IssueRow[];
  nodes: Infer<typeof Delta>["nodes"];
  edges: Infer<typeof GraphEdge>[];
  gaps: string[];
}
export interface GitHubSource {
  index(signal: AbortSignal): Promise<SourceIndex>;
  checkout(sha: string, signal: AbortSignal): Promise<Checkout>;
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
const graphKey = (key: string) => GraphEntityKey.parse(key);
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
  onUnavailable?: (error: SourceHttpError) => void,
): GitHubSource {
  const root = "https://api.github.com/repos" + new URL(url).pathname;
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (token) headers.Authorization = "Bearer " + token;
  async function get(path: string, signal: AbortSignal) {
    const r = await fetch(root + path, {
      headers,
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
    state: z.enum(["open", "closed"]),
    pull_request: z.unknown().optional(),
  });
  return {
    checkout: (sha, signal) => checkout(url, sha, token, signal),
    async index(signal) {
      const started = new Date().toISOString();

      const commits = z
        .array(
          z.object({
            sha: z.string(),
            commit: z.object({
              message: z.string(),
            }),
          }),
        )
        .nonempty()
        .parse(await (await get("/commits?per_page=1", signal)).json());
      const issues: IssueRow[] = [],
        nodes: SourceIndex["nodes"] = [],
        edges: SourceIndex["edges"] = [],
        gaps: string[] = [];
      for (let page = 1; ; page++) {
        const res = await get(
          "/issues?state=open&sort=created&direction=asc&per_page=100&page=" +
            page,
          signal,
        );
        const records = meta.array().parse(await res.json());
        for (const raw of records) {
          if (raw.pull_request || raw.state !== "open") continue;
          nodes.push({
            key: graphKey("issue:" + raw.number),
            label: raw.title,
          });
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
      }
      const known = new Set(nodes.map((n) => n.key));
      for (const i of issues) {
        for (const m of i.body.matchAll(/#(\d+)/g)) {
          const to = graphKey("issue:" + m[1]);
          if (known.has(to))
            edges.push({
              from: graphKey("issue:" + i.issueNumber),
              to,
              relation: "references",
              origin: "explicit",
            });
        }
      }
      const headSha = commits[0].sha;
      const head = commits[0].commit;
      const commit = graphKey("commit:" + headSha);
      nodes.push({
        key: commit,
        label: head.message.split("\n")[0] ?? headSha,
      });
      for (const match of head.message.matchAll(/#(\d+)/g)) {
        const key = graphKey("issue:" + match[1]);
        if (known.has(key))
          edges.push({
            from: key,
            to: commit,
            relation: "references",
            origin: "explicit",
          });
      }
      return { issues, nodes, edges, gaps, cursor: started, headSha };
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
