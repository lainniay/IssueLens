import { GraphEntityKey } from "@issuelens/api-client";
import { versionId, type GitHubSource, type SourceIndex } from "./source.ts";

export const demoRepo = "https://github.com/issuelens-demo/auth";
export function fixtureSource(repeat: boolean): GitHubSource {
  const sha = (repeat ? "2" : "1").repeat(40);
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
          title,
          body:
            i === 1 && repeat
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
          key: GraphEntityKey.parse("file:src/session.ts"),
          label: "src/session.ts",
        },
        {
          key: GraphEntityKey.parse("test:session.test.ts"),
          label: "session.test.ts",
        },
        ...issues.map((i) => ({
          key: GraphEntityKey.parse("issue:" + i.issueNumber),
          label: i.title,
        })),
      ];
      return {
        headSha: sha,
        issues: repeat ? issues.slice(0, 1) : issues,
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
    async read(path) {
      if (path !== "src/session.ts") return null;
      const content = Buffer.from(
        "export function refresh(token: string) {\n  return rotateSession(token);\n}\n",
      );
      return { content, consumedBytes: content.length };
    },
    async ci(sha) {
      return { runId: "demo-ci", runAttempt: 1, headSha: sha };
    },
  };
}
