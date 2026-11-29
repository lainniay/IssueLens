import { useState } from "react";
import {
  type Infer,
  type ReviewView,
  type DecisionInput,
} from "@issuelens/api-client";
import { api } from "../../app/api.ts";
import { conclusionLabel, decisionConflict, updateDecision } from "./state.ts";
export function Review({
  initial,
  changed,
}: {
  initial: Infer<typeof ReviewView>;
  changed: boolean;
}) {
  const report = initial;
  const [form, setForm] = useState({
      draft: "",
      version: report.decisionVersion,
      latestDecision: report.latestDecision,
    }),
    [labels, setLabels] = useState(""),
    [conflict, setConflict] = useState(""),
    [error, setError] = useState(""),
    [submitting, setSubmitting] = useState(false);
  async function submit(action: Infer<typeof DecisionInput>["action"]) {
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const decision = await api.decide(report.reportId, {
        action,
        rationale: form.draft,
        labels: labels
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean),
        expectedVersion: form.version,
      });
      setForm((current) =>
        updateDecision(current, decision.version, decision, form.draft),
      );
      setConflict("");
    } catch (error) {
      const conflict = decisionConflict(error);
      if (conflict) {
        setForm((current) =>
          updateDecision(
            current,
            conflict.currentVersion,
            conflict.latestDecision,
          ),
        );
        setConflict("版本冲突，请对照最新裁决后重新提交。");
      } else {
        setError(String(error));
      }
    } finally {
      setSubmitting(false);
    }
  }
  return (
    <section>
      <h2>{conclusionLabel(report.conclusionStatus)}</h2>
      <small>
        {report.executionMode ?? "历史报告"} · 复核版本 {form.version}
      </small>
      <p>
        本次审查用量 · {report.usage.turns} 轮 · {report.usage.files} 文件 ·{" "}
        {report.usage.bytes} B · {report.usage.tokens ?? "未记录"} tokens
      </p>
      <p>{report.summary}</p>
      {(changed || report.changedSinceSnapshot) && (
        <p>仓库已有更新，请对照原报告证据。</p>
      )}
      <p>{report.modules.join(" · ")}</p>
      {report.duplicates.map((d) => (
        <p key={d.issueNumber}>
          #{d.issueNumber} {d.reason}
        </p>
      ))}
      {report.gaps.map((g) => (
        <p key={g}>{g}</p>
      ))}
      {report.evidence.map((row) => (
        <details key={row.evidenceId}>
          <summary>
            {row.evidence.evidenceKind} · {row.evidenceId}
          </summary>
          {row.evidence.evidenceKind === "source_span" ? (
            <>
              <code>
                {row.evidence.commitSha} · {row.evidence.path}:
                {row.evidence.startLine}–{row.evidence.endLine}
              </code>
              {report.citations.map((cite, index) =>
                cite.evidenceId === row.evidenceId &&
                cite.evidenceKind === "source_span" &&
                cite.citedStartLine !== undefined ? (
                  <p key={index}>
                    引用行 {cite.citedStartLine}–{cite.citedEndLine}
                  </p>
                ) : null,
              )}
              <pre>{row.evidence.snippet ?? row.evidence.snippetRef}</pre>
            </>
          ) : (
            <pre>{JSON.stringify(row.evidence, null, 2)}</pre>
          )}
        </details>
      ))}
      <h3>人工复核</h3>
      {form.latestDecision && (
        <p>
          最新裁决：{form.latestDecision.action} ·{" "}
          {form.latestDecision.rationale}
        </p>
      )}
      <label>
        复核依据
        <textarea
          value={form.draft}
          onChange={(e) => {
            const draft = e.target.value;
            setForm((f) => ({ ...f, draft }));
          }}
        />
      </label>
      <label>
        覆盖标签（逗号分隔）
        <input value={labels} onChange={(e) => setLabels(e.target.value)} />
      </label>
      {conflict && <p role="alert">{conflict}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="nodes">
        {(["accept", "override", "reject"] as const).map((a, i) => (
          <button disabled={submitting} key={a} onClick={() => void submit(a)}>
            {["接受", "修改", "驳回"][i]}
          </button>
        ))}
      </div>
    </section>
  );
}
