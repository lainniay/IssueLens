import { useEffect, useRef, useState } from "react";
import {
  BuiltinTag,
  type IssueTag,
  type IssueTagMutation,
  type Infer,
} from "@issuelens/api-client";
import { IconCheck, IconPlus, IconTag, IconX } from "../../ui/icons.tsx";
import { formatTagLabel, groupAvailableTags } from "../../ui/labels.ts";

type Edit =
  | Omit<
      Extract<Infer<typeof IssueTagMutation>, { action: "accept_suggested" }>,
      "snapshotId"
    >
  | Omit<
      Extract<Infer<typeof IssueTagMutation>, { action: "add" }>,
      "snapshotId"
    >
  | Omit<
      Extract<Infer<typeof IssueTagMutation>, { action: "remove" }>,
      "snapshotId"
    >;

export function Tag({ tag }: { tag: Infer<typeof IssueTag> }) {
  const tone =
    tag.tagKey === "useless"
      ? "muted"
      : tag.tagKey === "priority:high" || tag.tagKey === "status:bug-confirmed"
        ? "danger"
        : tag.tagKey === "status:implemented" || tag.tagKey === "test:covered"
          ? "success"
          : tag.tagKey === "test:missing" || tag.tagKey === "status:needs-info"
            ? "warn"
            : tag.category === "module"
              ? "module"
              : "neutral";

  return (
    <span
      className="chip"
      data-tone={tone}
      title={
        tag.tagKey +
        (tag.origin === "ai_suggested" ? "（AI 建议）" : "") +
        (tag.rationale ? " — " + tag.rationale : "")
      }
    >
      {formatTagLabel(tag.tagKey)}
    </span>
  );
}

export function Tags({
  tags,
  edit,
  modules,
}: {
  tags: Infer<typeof IssueTag>[];
  edit: (e: Edit) => Promise<void>;
  modules: string[];
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function apply(e: Edit) {
    setBusy(true);
    try {
      await edit(e);
    } finally {
      setBusy(false);
    }
  }

  const allOptions = [...new Set([...BuiltinTag.options, ...modules])];
  const groups = groupAvailableTags(allOptions);
  const activeMap = new Map(tags.map((t) => [t.tagKey, t]));
  const hasSuggested = tags.some((t) => t.origin === "ai_suggested");

  return (
    <div className="tags-bar" ref={ref}>
      {tags.map((t) => (
        <Tag key={t.tagKey} tag={t} />
      ))}

      <div className="dropdown">
        <button
          type="button"
          className="chip-action"
          aria-expanded={open}
          disabled={busy}
          onClick={() => setOpen((v) => !v)}
        >
          <IconPlus size={12} />
          <span>编辑标签</span>
        </button>

        {open && (
          <div className="popover-panel tag-popover">
            <div className="popover-header">
              <span className="popover-title-row">
                <IconTag size={14} />
                管理标签
              </span>
              {hasSuggested && (
                <button
                  type="button"
                  className="text-btn"
                  disabled={busy}
                  onClick={() => void apply({ action: "accept_suggested" })}
                >
                  确认 AI 标签
                </button>
              )}
            </div>
            <div className="tag-popover-groups">
              {groups.map((g) => (
                <div className="tag-group" key={g.id}>
                  <div className="tag-group-title">{g.label}</div>
                  <div className="tag-group-items">
                    {g.tags.map((k) => {
                      const existing = activeMap.get(k);
                      return (
                        <button
                          key={k}
                          type="button"
                          disabled={busy}
                          className={
                            "tag-option" + (existing ? " is-selected" : "")
                          }
                          onClick={() => {
                            if (existing) {
                              void apply({ action: "remove", tagKey: k });
                            } else {
                              void apply({
                                action: "add",
                                tagKey: k as Extract<
                                  Edit,
                                  { action: "add" }
                                >["tagKey"],
                              });
                            }
                          }}
                        >
                          <span className="tag-option-check">
                            {existing ? <IconCheck size={12} /> : null}
                          </span>
                          <span>{formatTagLabel(k)}</span>
                          {existing?.origin === "ai_suggested" && (
                            <span className="ai-dot" title="AI 建议">
                              AI
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            {tags.some((t) => !allOptions.includes(t.tagKey)) && (
              <div className="tag-group">
                <div className="tag-group-title">GitHub 原有标签</div>
                <div className="tag-group-items">
                  {tags
                    .filter((t) => !allOptions.includes(t.tagKey))
                    .map((t) => (
                      <button
                        key={t.tagKey}
                        type="button"
                        disabled={busy}
                        className="tag-option is-selected"
                        onClick={() =>
                          void apply({ action: "remove", tagKey: t.tagKey })
                        }
                      >
                        <IconX size={12} />
                        <span>{t.tagKey}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
