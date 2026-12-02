import type { Infer, Neighborhood } from "@issuelens/api-client";
import {
  IconExternalLink,
  IconFileCode,
  IconModule,
} from "../../ui/icons.tsx";
import { githubBlobUrl } from "../../ui/labels.ts";

export function Graph({
  data,
  githubUrl,
  headSha,
  currentIssue,
  onSelectIssue,
}: {
  data: Infer<typeof Neighborhood>;
  githubUrl: string;
  headSha: string | undefined;
  currentIssue: number;
  onSelectIssue: (issueNumber: number) => void;
}) {
  const issues = data.nodes.filter((n) => {
    const m = /^issue:(\d+)$/.exec(n.key);
    return m && Number(m[1]) !== currentIssue;
  });
  const modules = data.nodes.filter((n) => n.key.startsWith("module:"));
  const files = data.nodes.filter((n) => /^(file|test):/.test(n.key));

  return (
    <div className="graph-panel">
      {modules.length > 0 && (
        <div className="graph-group">
          <span className="graph-group-label">所属模块</span>
          <div className="graph-chips">
            {modules.map((m) => (
              <span className="graph-node is-module" key={m.key}>
                <IconModule size={12} />
                {m.label}
              </span>
            ))}
          </div>
        </div>
      )}

      {issues.length > 0 && (
        <div className="graph-group">
          <span className="graph-group-label">关联 Issue</span>
          <div className="graph-chips">
            {issues.map((n) => {
              const num = Number(/^issue:(\d+)$/.exec(n.key)![1]);
              return (
                <button
                  type="button"
                  className="graph-node is-link"
                  key={n.key}
                  onClick={() => onSelectIssue(num)}
                >
                  #{num} {n.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {files.length > 0 && (
        <div className="graph-group">
          <span className="graph-group-label">关联文件</span>
          <div className="graph-chips">
            {files.map((n) => {
              const path = n.key.slice(n.key.indexOf(":") + 1);
              const href = githubBlobUrl(githubUrl, headSha, path);
              return href ? (
                <a
                  className="graph-node is-file"
                  key={n.key}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                >
                  <IconFileCode size={12} />
                  <span>{path}</span>
                  <IconExternalLink size={11} />
                </a>
              ) : (
                <span className="graph-node is-file" key={n.key}>
                  <IconFileCode size={12} />
                  <span>{path}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {data.edges.length > 0 && (
        <p className="graph-summary">
          {data.nodes.length} 个节点 · {data.edges.length} 条关系
          {data.truncated ? "（已截断展示核心邻域）" : ""}
        </p>
      )}
    </div>
  );
}
