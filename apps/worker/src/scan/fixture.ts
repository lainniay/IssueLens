import { createHash } from "node:crypto";
import { GraphEntityKey } from "@issuelens/api-client";
import { memoryCheckout } from "../codebase/checkout.ts";
import { versionId, type GitHubSource, type SourceIndex } from "./source.ts";

export const demoRepo = "https://github.com/issuelens-demo/auth";
export function fixtureSource(repeat: boolean): GitHubSource {
  const sha = demoSha;
  return {
    async index() {
      const issues = Array.from({ length: 24 }, (_, index) => {
        const i = index + 1,
          kind = index % 4;
        const title =
          [
            "Refresh token rotation fails",
            "Missing pagination cursor",
            "Unexpected webhook timeout",
            "Clarify session behavior",
          ][kind] ?? "";
        const date = new Date(Date.UTC(2025, 0, i)).toISOString();
        const item = {
          issueNumber: i,
          title:
            i === 23
              ? "Just checking in"
              : i === 24
                ? "Test post, please ignore"
                : title,
          body:
            i >= 23
              ? "A check-in without reproduction steps or a maintenance request."
              : i === 1 && repeat
                ? "Updated evidence: refresh token rotation fails after retry."
                : title + " in scenario " + i,
          labels: [],
          createdAt: date,
          updatedAt: i === 1 && repeat ? "2025-02-01T00:00:00.000Z" : date,
        };
        return { ...item, issueVersionId: versionId(demoRepo, item) };
      });
      const nodes: SourceIndex["nodes"] = [
        {
          key: GraphEntityKey.parse("commit:" + sha),
          label: "Update demo modules",
        },
        ...issues.map((i) => ({
          key: GraphEntityKey.parse("issue:" + i.issueNumber),
          label: i.title,
        })),
      ];
      return {
        headSha: sha,
        issues,
        nodes,
        edges: issues
          .filter((i) => i.issueNumber % 4 === 1)
          .map((i) => ({
            from: GraphEntityKey.parse("issue:" + i.issueNumber),
            to: GraphEntityKey.parse("file:src/session.ts"),
            relation: "references",
            origin: "explicit" as const,
          })),
        gaps: [],
      };
    },
    async checkout(headSha) {
      return demoCheckouts.get(headSha)!;
    },
    async ci(sha) {
      return { runId: "demo-ci", runAttempt: 1, headSha: sha };
    },
  };
}

import { type ModuleMap } from "./module-map.ts";
import { type Tagger } from "../triage/cluster-tagger.ts";
import { categoryOf } from "@issuelens/api-client";
export const fixtureModules: ModuleMap = [
  {
    key: "module:auth",
    title: "Authentication",
    summary: "Refreshes sessions and rotates access tokens.",
    paths: ["src/session.ts", "session.test.ts"],
  },
  {
    key: "module:webhook",
    title: "Webhooks",
    summary: "Delivers webhooks and handles timeouts.",
    paths: ["src/webhook.ts", "webhook.test.ts"],
  },
  {
    key: "module:pagination",
    title: "Pagination",
    summary: "Builds page responses and carries the next cursor.",
    paths: ["src/pagination.ts", "pagination.test.ts"],
  },
];
export const fixtureTagger: Tagger = async ({ issues }) => ({
  tags: issues.map(({ issueNumber }) => {
    const scenarios = [
      {
        keys: ["priority:high", "type:bug", "module:auth"],
        reason: "Refresh retries can invalidate a session.",
      },
      {
        keys: [
          "priority:normal",
          "type:bug",
          "module:pagination",
          "test:missing",
        ],
        reason: "The page test checks items but omits the continuation cursor.",
      },
      {
        keys: ["priority:normal", "type:bug", "module:webhook", "test:missing"],
        reason:
          "The webhook test exercises a successful send without a timeout.",
      },
      {
        keys: ["priority:low", "type:question", "module:auth"],
        reason: "The reporter asks about the expected session behavior.",
      },
    ];
    const { keys, reason } =
      issueNumber >= 23
        ? {
            keys: ["useless", "status:needs-info"],
            reason: "No reproducible symptom or maintenance request.",
          }
        : scenarios[(issueNumber - 1) % 4]!;
    return {
      issueNumber,
      labels: keys.map((tagKey) => ({
        tagKey,
        category: categoryOf(tagKey),
        reason,
      })),
    };
  }),
  clusters: [
    {
      canonical: 1,
      title: "Refresh token rotation fails",
      summary:
        "Repeated refreshes invalidate the new token on the same rotation path.",
      moduleKey: "module:auth",
      duplicates: [5, 9, 13].map((issueNumber) => ({
        issueNumber,
        reason: "Same session rotation sequence.",
      })),
    },
    {
      canonical: 2,
      title: "Missing pagination cursor",
      summary:
        "Page responses omit the next cursor, preventing clients from reading further results.",
      moduleKey: "module:pagination",
      duplicates: [6, 10].map((issueNumber) => ({
        issueNumber,
        reason: "The response omits the continuation cursor.",
      })),
    },
  ],
});

const demoFiles = {
  "package.json": JSON.stringify(
    {
      name: "demo-auth",
      type: "module",
      engines: { node: ">=22" },
      scripts: { test: "node --test" },
    },
    null,
    2,
  ),
  "src/session.ts":
    "export function refresh(token: string) {\n  return rotateSession(token);\n}\n\nfunction rotateSession(_token: string) { return crypto.randomUUID(); }\n",
  "src/webhook.ts":
    "export const deliver = (send: () => Promise<void>) => send();",
  "src/pagination.ts": "export const page = (items: string[]) => ({ items });",
  "session.test.ts":
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { refresh } from "./src/session.js";\ntest("rotates the session", () => assert.notEqual(refresh("old"), "old"));',
  "webhook.test.ts":
    'import { test } from "node:test";\nimport { deliver } from "./src/webhook.js";\ntest("sends a webhook", () => deliver(async () => {}));',
  "pagination.test.ts":
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { page } from "./src/pagination.js";\ntest("returns items", () => assert.deepEqual(page([]).items, []));',
};

// Keep the two previously published virtual commits readable when reports are rerun.
const previousFiles = {
  ...demoFiles,
  "src/session.ts":
    "export function refresh(token: string) {\n  return rotateSession(token);\n}\n",
  "session.test.ts":
    'import { refresh } from "./src/session.js";\ntest("rotates the session", () => expect(refresh("old")).not.toBe("old"));',
  "webhook.test.ts":
    'import { deliver } from "./src/webhook.js";\ntest("sends a webhook", () => deliver(send));',
  "pagination.test.ts":
    'import { page } from "./src/pagination.js";\ntest("returns items", () => expect(page([]).items).toEqual([]));',
};
const demoSha = createHash("sha1")
  .update(JSON.stringify(demoFiles))
  .digest("hex");
const demoCheckouts = new Map(
  ["1", "2"].map((n) => [
    n.repeat(40),
    memoryCheckout(n.repeat(40), previousFiles),
  ]),
);
demoCheckouts.set(demoSha, memoryCheckout(demoSha, demoFiles));
