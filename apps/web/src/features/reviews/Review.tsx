import { useState } from "react";
import type { Infer, ReviewView } from "@issuelens/api-client";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCheckCircle,
  IconChevronDown,
  IconChevronRight,
  IconCircleSlash,
  IconExternalLink,
  IconFileCode,
  IconHelpCircle,
  IconLayers,
  IconSparkles,
} from "../../ui/icons.tsx";
import { InlineText } from "../../ui/markdown.tsx";
import { githubBlobUrl, githubRunUrl, verdictMeta } from "../../ui/labels.ts";

type Report = Infer<typeof ReviewView>;

export function VerdictIcon({
  status,
  size = 16,
}: {
  status: string | null;
  size?: number;
}) {
  switch (status) {
    case "verified":
      return (
        <IconCheckCircle size={size} className="verdict-icon is-verified" />
      );
    case "partial":
      return (
        <IconAlertCircle size={size} className="verdict-icon is-partial" />
      );
    case "not_found":
      return (
        <IconCircleSlash size={size} className="verdict-icon is-not-found" />
      );
    case "unknown":
      return <IconHelpCircle size={size} className="verdict-icon is-unknown" />;
    default:
      return (
        <IconHelpCircle size={size} className="verdict-icon is-unreviewed" />
      );
  }
}

export function Review({
  report,
  changed,
  githubUrl,
  tags,
  onSelectIssue,
}: {
  report: Report;
  changed: boolean;
  githubUrl: string;
  tags?: readonly { tagKey: string }[];
  onSelectIssue: (issueNumber: number) => void;
}) {
  const [openSnippets, setOpenSnippets] = useState<Record<string, boolean>>({});
  const meta = verdictMeta(report.conclusionStatus, tags);

  function toggleSnippet(id: string) {
    setOpenSnippets((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  return (
    <section className="card brief-card">
      <div className="card-header">
        <div className="card-title-row">
          <IconSparkles size={15} className="brief-sparkle" />
          <h3>问题诊断</h3>
        </div>
        <span className="verdict-pill" data-tone={meta.tone}>
          <VerdictIcon status={report.conclusionStatus} size={13} />
          {meta.label}
        </span>
      </div>

      <div className="card-body brief-body">
        {(changed || report.changedSinceSnapshot) && (
          <div className="callout callout-warn">
            <IconAlertTriangle size={15} />
            <span>仓库已有更新快照，以下证据对应当前分析的提交版本。</span>
          </div>
        )}

        <p className="brief-summary">
          <InlineText text={report.summary} />
        </p>

        {report.duplicates.length > 0 && (
          <div className="brief-section">
            <h4 className="brief-subheading">
              <IconLayers size={14} />
              疑似重复 Issue
            </h4>
            <ul className="dup-list">
              {report.duplicates.map((d) => (
                <li key={d.issueNumber}>
                  <button
                    type="button"
                    className="issue-ref-btn"
                    onClick={() => onSelectIssue(d.issueNumber)}
                  >
                    #{d.issueNumber}
                  </button>
                  <span>
                    <InlineText text={d.reason} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {report.evidence.length > 0 && (
          <div className="brief-section">
            <h4 className="brief-subheading">
              <IconFileCode size={14} />
              代码证据（{report.evidence.length}）
            </h4>
            <div className="evidence-list">
              {report.evidence.map((row) => {
                if (row.evidence.evidenceKind === "source_span") {
                  const ev = row.evidence;
                  const cited = report.citations.find(
                    (
                      c,
                    ): c is Extract<
                      Report["citations"][number],
                      { evidenceKind: "source_span" }
                    > =>
                      c.evidenceId === row.evidenceId &&
                      c.evidenceKind === "source_span",
                  );
                  const start = cited?.citedStartLine ?? ev.startLine;
                  const end = cited?.citedEndLine ?? ev.endLine;
                  const ghHref = githubBlobUrl(
                    githubUrl,
                    ev.commitSha,
                    ev.path,
                    start,
                    end,
                  );
                  const isOpen = Boolean(openSnippets[row.evidenceId]);
                  return (
                    <div className="evidence-card" key={row.evidenceId}>
                      <div className="evidence-row">
                        <div className="evidence-ref">
                          <IconFileCode size={14} className="muted-icon" />
                          <code className="evidence-path">{ev.path}</code>
                          <span className="line-tag">
                            L{start}
                            {end > start ? `–${end}` : ""}
                          </span>
                          <span className="sha-tag">
                            {ev.commitSha.slice(0, 7)}
                          </span>
                        </div>
                        <div className="evidence-actions">
                          {ev.snippet && (
                            <button
                              type="button"
                              className="text-btn"
                              onClick={() => toggleSnippet(row.evidenceId)}
                            >
                              {isOpen ? (
                                <IconChevronDown size={13} />
                              ) : (
                                <IconChevronRight size={13} />
                              )}
                              {isOpen ? "收起代码" : "代码片段"}
                            </button>
                          )}
                          {ghHref && (
                            <a
                              className="gh-jump-link"
                              href={ghHref}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <span>GitHub</span>
                              <IconExternalLink size={12} />
                            </a>
                          )}
                        </div>
                      </div>
                      {isOpen && ev.snippet && (
                        <pre className="snippet-pre">
                          {ev.snippet.split("\n").map((line, i) => {
                            const n = ev.startLine + i;
                            const isCited = n >= start && n <= end;
                            return (
                              <span
                                className="code-line"
                                data-cited={isCited}
                                key={n}
                              >
                                <small>{n}</small>
                                <span>{line}</span>
                              </span>
                            );
                          })}
                        </pre>
                      )}
                    </div>
                  );
                }

                if (row.evidence.evidenceKind === "ci_run") {
                  const ciHref = githubRunUrl(githubUrl, row.evidence.runId);
                  return (
                    <div className="evidence-card" key={row.evidenceId}>
                      <div className="evidence-row">
                        <div className="evidence-ref">
                          <span>
                            GitHub Actions #{row.evidence.runId}（第{" "}
                            {row.evidence.runAttempt} 次）
                          </span>
                          <span className="sha-tag">
                            {row.evidence.headSha.slice(0, 7)}
                          </span>
                        </div>
                        <a
                          className="gh-jump-link"
                          href={ciHref}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <span>GitHub</span>
                          <IconExternalLink size={12} />
                        </a>
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="evidence-card" key={row.evidenceId}>
                    <div className="evidence-row">
                      <div className="evidence-ref">
                        {row.eventSummary ? (
                          <button
                            type="button"
                            className="issue-ref-btn"
                            onClick={() =>
                              onSelectIssue(row.eventSummary!.issueNumber)
                            }
                          >
                            #{row.eventSummary.issueNumber}{" "}
                            {row.eventSummary.title}
                          </button>
                        ) : (
                          <span>仓库记录</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {report.gaps.length > 0 && (
          <div className="callout callout-subtle">
            <div className="callout-title">
              <IconAlertTriangle size={14} />
              <span>待核实缺口</span>
            </div>
            <ul className="gap-list">
              {report.gaps.map((g, idx) => (
                <li key={idx}>
                  <InlineText text={g.replace(/^Gap:\s*/i, "")} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
