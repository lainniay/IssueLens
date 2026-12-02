import type { Infer, IssueTag, ListedIssue } from "@issuelens/api-client";

export type TagItem = Infer<typeof IssueTag>;
export type IssueRow = Infer<typeof ListedIssue>;

export function repoSlug(githubUrl: string) {
  return githubUrl.replace(/^https?:\/\/github\.com\//, "").replace(/\/$/, "");
}

export function githubIssueUrl(githubUrl: string, issueNumber: number) {
  return `${githubUrl.replace(/\/$/, "")}/issues/${issueNumber}`;
}

export function githubBlobUrl(
  githubUrl: string,
  sha: string | undefined,
  path: string,
  startLine?: number,
  endLine?: number,
) {
  if (!sha) return undefined;
  const cleanPath = path.replace(/^\/+/, "");
  const anchor =
    startLine !== undefined
      ? endLine !== undefined && endLine > startLine
        ? `#L${startLine}-L${endLine}`
        : `#L${startLine}`
      : "";
  return `${githubUrl.replace(/\/$/, "")}/blob/${sha}/${cleanPath}${anchor}`;
}

export function githubRunUrl(githubUrl: string, runId: string | number) {
  return `${githubUrl.replace(/\/$/, "")}/actions/runs/${runId}`;
}

const friendlyTagNames: Record<string, string> = {
  "priority:high": "高优",
  "priority:normal": "普通",
  "priority:low": "低优",
  useless: "低价值",
  "status:bug-confirmed": "确认缺陷",
  "status:implemented": "已实现",
  "status:not-implemented": "未实现",
  "status:needs-info": "缺信息",
  "test:covered": "有测试",
  "test:missing": "缺测试",
  "type:bug": "缺陷",
  "type:feature": "需求",
  "type:question": "咨询",
  "type:duplicate": "重复",
};

export function formatTagLabel(tagKey: string): string {
  if (tagKey in friendlyTagNames) return friendlyTagNames[tagKey]!;
  if (tagKey.startsWith("module:")) {
    return tagKey
      .slice("module:".length)
      .split("-")
      .map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : w))
      .join(" ");
  }
  return tagKey;
}

export interface TagGroup {
  id: string;
  label: string;
  tags: string[];
}

export function groupAvailableTags(tags: string[]): TagGroup[] {
  const priority: string[] = [];
  const status: string[] = [];
  const type: string[] = [];
  const tests: string[] = [];
  const modules: string[] = [];
  const custom: string[] = [];

  for (const t of tags) {
    if (t === "useless" || t.startsWith("priority:")) priority.push(t);
    else if (t.startsWith("status:")) status.push(t);
    else if (t.startsWith("test:")) tests.push(t);
    else if (t.startsWith("type:")) type.push(t);
    else if (t.startsWith("module:")) modules.push(t);
    else custom.push(t);
  }

  return [
    { id: "priority", label: "优先级", tags: priority },
    { id: "status", label: "代码核查", tags: status },
    { id: "type", label: "类型", tags: type },
    { id: "test", label: "测试覆盖", tags: tests },
    { id: "custom", label: "GitHub 标签", tags: custom },
    { id: "module", label: "所属模块", tags: modules },
  ].filter((g) => g.tags.length > 0);
}

export interface TriageBucket {
  id: string;
  title: string;
  tone: "urgent" | "success" | "info" | "warn" | "muted";
  defaultCollapsed?: boolean;
  items: IssueRow[];
}

export function bucketIssues(items: IssueRow[]): TriageBucket[] {
  const repeated: IssueRow[] = [];
  const urgent: IssueRow[] = [];
  const quickWins: IssueRow[] = [];
  const features: IssueRow[] = [];
  const needsInfo: IssueRow[] = [];
  const lowSignal: IssueRow[] = [];
  const rest: IssueRow[] = [];

  for (const item of items) {
    const keys = new Set(item.tags.map((t) => t.tagKey));
    if (item.cluster && item.cluster.memberCount >= 2) {
      repeated.push(item);
    } else if (keys.has("useless")) {
      lowSignal.push(item);
    } else if (keys.has("status:implemented")) {
      quickWins.push(item);
    } else if (
      keys.has("priority:high") ||
      keys.has("status:bug-confirmed") ||
      item.conclusionStatus === "verified"
    ) {
      urgent.push(item);
    } else if (
      keys.has("status:needs-info") ||
      item.conclusionStatus === "unknown"
    ) {
      needsInfo.push(item);
    } else if (
      keys.has("status:not-implemented") ||
      keys.has("type:feature") ||
      item.conclusionStatus === "not_found"
    ) {
      features.push(item);
    } else {
      rest.push(item);
    }
  }

  const buckets: TriageBucket[] = [
    {
      id: "repeated",
      title: "高频聚合问题",
      tone: "urgent",
      items: repeated,
    },
    {
      id: "urgent",
      title: "高优与已确认缺陷",
      tone: "urgent",
      items: urgent,
    },
    {
      id: "quick-wins",
      title: "疑似已修复（可关闭）",
      tone: "success",
      items: quickWins,
    },
    {
      id: "features",
      title: "待实现需求",
      tone: "info",
      items: features,
    },
    {
      id: "needs-info",
      title: "待补充信息",
      tone: "warn",
      items: needsInfo,
    },
    {
      id: "other",
      title: "其他问题",
      tone: "muted",
      items: rest,
    },
    {
      id: "low-signal",
      title: "低价值噪声",
      tone: "muted",
      defaultCollapsed: true,
      items: lowSignal,
    },
  ];

  return buckets.filter((b) => b.items.length > 0);
}

export function verdictMeta(
  status: string | null,
  tags?: readonly Pick<TagItem, "tagKey">[],
) {
  const keys = tags ? new Set(tags.map((t) => t.tagKey)) : null;
  if (keys?.has("status:implemented")) {
    return { label: "已实现", tone: "verified" as const };
  }
  if (keys?.has("status:bug-confirmed")) {
    return { label: "确认缺陷", tone: "verified" as const };
  }
  switch (status) {
    case "verified":
      return { label: "已确认", tone: "verified" as const };
    case "partial":
      return { label: "部分相关", tone: "partial" as const };
    case "not_found":
      return { label: "待实现", tone: "not_found" as const };
    case "unknown":
      return { label: "待补充", tone: "unknown" as const };
    default:
      return { label: "待分析", tone: "unreviewed" as const };
  }
}
