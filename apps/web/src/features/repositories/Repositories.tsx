import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Health, Infer, Repository } from "@issuelens/api-client";
import {
  BrandLogo,
  IconCheck,
  IconChevronDown,
  IconDatabase,
  IconExternalLink,
  IconGitRepo,
  IconRefresh,
  IconSearch,
  IconSparkles,
  IconTrash,
} from "../../ui/icons.tsx";
import { repoSlug } from "../../ui/labels.ts";

type Repo = Infer<typeof Repository>;

function normalizeRepoInput(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "").replace(/\.git$/, "");
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^github\.com\/[\w.-]+\/[\w.-]+$/i.test(trimmed))
    return "https://" + trimmed;
  if (/^[\w.-]+\/[\w.-]+$/.test(trimmed))
    return "https://github.com/" + trimmed;
  return trimmed;
}

export function Repositories({
  current,
  children,
  repositories,
  browse,
  remove,
  health,
  scan,
  busy,
  rescan,
  onHome,
}: {
  current: Repo | undefined;
  children: ReactNode;
  repositories: Repo[];
  browse: (r: Repo) => void;
  remove: (r: Repo) => void;
  health: Infer<typeof Health> | null;
  scan: (url: string) => Promise<boolean | undefined>;
  busy: boolean;
  rescan?: (() => void) | undefined;
  onHome?: () => void;
}) {
  const [url, setUrl] = useState("");
  const [openMenu, setOpenMenu] = useState<"repos" | "system" | null>(null);
  const controlsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    function onDocClick(e: MouseEvent) {
      if (
        controlsRef.current &&
        !controlsRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpenMenu(null);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  const obVersion =
    health?.version.split("OceanBase_CE-v")[1]?.split(" ")[0] ??
    health?.version ??
    "—";

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="brand-btn"
          onClick={() => onHome?.()}
          title="返回总览"
        >
          <BrandLogo size={26} />
          <span className="brand-name">IssueLens</span>
        </button>
      </div>

      <form
        className="topbar-search"
        onSubmit={(e) => {
          e.preventDefault();
          const normalized = normalizeRepoInput(url);
          if (!normalized) return;
          void scan(normalized).then((opened) => {
            if (opened) setUrl("");
          });
        }}
      >
        <IconSearch size={15} className="search-icon" />
        <input
          required
          type="text"
          aria-label="GitHub 仓库地址"
          placeholder="输入 GitHub 仓库（owner/repo 或链接）"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button type="submit" className="btn btn-dark btn-sm" disabled={busy}>
          {busy ? "分析中…" : "分析"}
        </button>
      </form>

      <div className="topbar-right" ref={controlsRef}>
        <div className="dropdown">
          <button
            type="button"
            className="btn btn-ghost topbar-pill"
            aria-expanded={openMenu === "repos"}
            onClick={() => setOpenMenu((m) => (m === "repos" ? null : "repos"))}
          >
            <IconGitRepo size={15} />
            <span className="pill-label">
              {current ? repoSlug(current.githubUrl) : "选择仓库"}
            </span>
            <IconChevronDown size={14} className="chevron" />
          </button>

          {openMenu === "repos" && (
            <div className="popover-panel repo-popover">
              <div className="popover-header">
                <span>已分析仓库</span>
                <span className="muted-count">{repositories.length}</span>
              </div>
              <div className="repo-list">
                {repositories.length === 0 && (
                  <p className="popover-empty">暂无已导入仓库</p>
                )}
                {repositories.map((r) => {
                  const active = current?.repositoryId === r.repositoryId;
                  const slug = repoSlug(r.githubUrl);
                  return (
                    <div
                      className={"repo-item" + (active ? " is-active" : "")}
                      key={r.repositoryId}
                    >
                      <button
                        type="button"
                        className="repo-select"
                        onClick={() => {
                          setOpenMenu(null);
                          browse(r);
                        }}
                      >
                        <IconGitRepo size={14} />
                        <span className="repo-slug">{slug}</span>
                        {active && (
                          <IconCheck size={14} className="repo-check" />
                        )}
                      </button>
                      <a
                        className="icon-btn"
                        href={r.githubUrl}
                        target="_blank"
                        rel="noreferrer"
                        title={`在 GitHub 打开 ${slug}`}
                      >
                        <IconExternalLink size={13} />
                      </a>
                      <button
                        type="button"
                        className="icon-btn icon-btn-danger"
                        aria-label={"移除 " + slug}
                        title="移除仓库"
                        onClick={() => {
                          if (
                            window.confirm(
                              `确认移除 ${slug} 及其所有快照与分析报告？`,
                            )
                          ) {
                            setOpenMenu(null);
                            remove(r);
                          }
                        }}
                      >
                        <IconTrash size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="popover-footer">
                <button
                  type="button"
                  className="btn btn-subtle btn-full"
                  disabled={busy}
                  onClick={() => {
                    setOpenMenu(null);
                    void scan("https://github.com/issuelens-demo/auth");
                  }}
                >
                  <IconSparkles size={14} />
                  加载示例仓库
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="dropdown">
          <button
            type="button"
            className="btn btn-ghost topbar-pill"
            aria-expanded={openMenu === "system"}
            onClick={() =>
              setOpenMenu((m) => (m === "system" ? null : "system"))
            }
          >
            <span
              className={"status-dot" + (health ? " is-online" : "")}
              aria-hidden="true"
            />
            <IconDatabase size={15} />
            <span className="pill-label">OceanBase</span>
            <IconChevronDown size={14} className="chevron" />
          </button>

          {openMenu === "system" && (
            <div className="popover-panel system-popover">
              <div className="popover-header">
                <span>OceanBase 状态</span>
                <span className="ob-tag">v{obVersion}</span>
              </div>
              <div className="metric-grid">
                <div className="metric-cell">
                  <span className="metric-label">快照数</span>
                  <strong className="metric-val">
                    {health?.snapshots ?? "—"}
                  </strong>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">Issue 向量</span>
                  <strong className="metric-val">
                    {health?.vectors?.toLocaleString("en-US") ?? "—"}
                  </strong>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">文件向量</span>
                  <strong className="metric-val">
                    {health?.fileVectors?.toLocaleString("en-US") ?? "—"}
                  </strong>
                </div>
                <div className="metric-cell">
                  <span className="metric-label">排队任务</span>
                  <strong className="metric-val">{health?.queued ?? "—"}</strong>
                </div>
              </div>
              <div className="system-body">{children}</div>
              {rescan && (
                <div className="popover-footer">
                  <button
                    type="button"
                    className="btn btn-subtle btn-full"
                    disabled={busy}
                    onClick={() => {
                      setOpenMenu(null);
                      rescan();
                    }}
                  >
                    <IconRefresh size={14} />
                    重新分析当前仓库
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
