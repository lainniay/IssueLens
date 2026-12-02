import type { Infer, TaskView } from "@issuelens/api-client";
import {
  IconAlertTriangle,
  IconCheck,
  IconRefresh,
  IconSparkles,
} from "../../ui/icons.tsx";

const steps = [
  {
    title: "拉取开放 Issue 与代码快照",
    detail: "同步 GitHub 开放 Issue 并固定当前 Commit 代码树",
  },
  {
    title: "构建代码图谱与 OceanBase 向量索引",
    detail: "划分代码模块、解析依赖关系并写入 1024 维向量",
  },
  {
    title: "聚合重复问题与自动打标",
    detail: "收敛同类反馈为问题簇，过滤低价值噪声",
  },
  {
    title: "逐项检索源码并生成诊断结论",
    detail: "结合固定提交中的源码与测试输出可溯源证据",
  },
];

export function AnalysisProgress({
  repoSlug,
  task,
  retry,
}: {
  repoSlug: string;
  task: Infer<typeof TaskView> | undefined;
  retry: () => void;
}) {
  const stage = task?.analysis?.stage ?? 1;
  const stage4Total = task?.analysis?.total ?? 0;
  const stage4Done = task?.analysis?.completed ?? 0;
  const pct =
    stage === 4 && stage4Total > 0
      ? Math.round((stage4Done / stage4Total) * 100)
      : stage < 4 && (task?.analysis?.stageTotal ?? 0) > 0
        ? Math.round(
            ((task?.analysis?.stageDone ?? 0) /
              (task?.analysis?.stageTotal ?? 1)) *
              100,
          )
        : undefined;

  return (
    <main className="progress-shell" aria-live="polite">
      <div className="card progress-card">
        <div className="progress-head">
          <span className="progress-badge">
            <IconSparkles size={15} />
            全量分析
          </span>
          <h1>正在分析 {repoSlug}</h1>
          <p className="muted">
            正在构建模块视图、聚合重复问题并核查代码证据
          </p>
        </div>

        <ol className="progress-steps">
          {steps.map((step, i) => {
            const state =
              i + 1 < stage ? "done" : i + 1 === stage ? "active" : "pending";
            return (
              <li
                key={step.title}
                className={"progress-step is-" + state}
                aria-current={state === "active" ? "step" : undefined}
              >
                <span className="step-indicator">
                  {state === "done" ? (
                    <IconCheck size={14} />
                  ) : state === "active" ? (
                    <IconRefresh size={14} className="spin" />
                  ) : (
                    <span>{i + 1}</span>
                  )}
                </span>
                <div className="step-content">
                  <strong>{step.title}</strong>
                  <p>{step.detail}</p>
                  {state === "active" &&
                    i < 3 &&
                    Boolean(task?.analysis?.stageTotal) && (
                      <div className="step-meter">
                        <div className="meter-track">
                          <div
                            className="meter-fill"
                            style={{ width: `${pct ?? 0}%` }}
                          />
                        </div>
                        <span>
                          {task?.analysis?.stageDone} /{" "}
                          {task?.analysis?.stageTotal}{" "}
                          {stage === 2 ? "批次" : "条"}
                        </span>
                      </div>
                    )}
                  {i === 3 && stage === 4 && stage4Total > 0 && (
                    <div className="step-meter">
                      <div className="meter-track">
                        <div
                          className="meter-fill"
                          style={{ width: `${pct ?? 0}%` }}
                        />
                      </div>
                      <span>
                        已完成 {stage4Done} / {stage4Total}
                        {task?.analysis?.failed
                          ? ` · 失败 ${task.analysis.failed}`
                          : ""}
                      </span>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ol>

        {task?.status === "failed" && (
          <div className="callout callout-error" role="alert">
            <IconAlertTriangle size={16} />
            <div className="callout-error-body">
              <p>
                {task.analysis?.error ??
                  task.attempts.at(-1)?.failure?.message ??
                  "分析任务失败"}
              </p>
              <button
                type="button"
                className="btn btn-dark btn-sm"
                onClick={retry}
              >
                <IconRefresh size={13} />
                重试失败阶段
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
