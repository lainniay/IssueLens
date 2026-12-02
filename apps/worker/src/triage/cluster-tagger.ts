import { z } from "zod";
import {
  categoryOf,
  TagKey,
  BuiltinTag,
  TriageResult,
  type Infer,
  type TriageContext,
} from "@issuelens/api-client";
import { askStructured, type Ask, type ModuleMap } from "../scan/module-map.ts";

// The provider supplies tag keys. Category follows uniquely from the vocabulary.
const cluster = TriageResult.shape.clusters.element;
const batchOutput = TriageResult.extend({
  // Providers sometimes emit a singleton for an issue explicitly marked as unique.
  clusters: z
    .array(
      cluster.extend({
        duplicates: cluster.shape.duplicates.element.array(),
      }),
    )
    .transform((groups) =>
      groups.filter((group) => group.duplicates.length > 0),
    ),
  tags: z.array(
    z.object({
      issueNumber: z.number().int().positive(),
      labels: z.array(
        z
          .object({ tagKey: TagKey, reason: z.string().min(1) })
          .transform((l) => ({ ...l, category: categoryOf(l.tagKey) })),
      ),
    }),
  ),
});
export type Tagger = (
  context: Infer<typeof TriageContext>,
  modules: ModuleMap,
  signal: AbortSignal,
  progress?: (done: number, total: number) => Promise<void>,
) => Promise<Infer<typeof TriageResult>>;

type ClusterEntry = Infer<typeof TriageResult>["clusters"][number];

export function clusterTagger(ask: Ask): Tagger {
  return async ({ issues, pairs }, modules, signal, progress) => {
    const tags: Infer<typeof TriageResult>["tags"] = [];
    const clusters: ClusterEntry[] = [];
    const assigned = new Set<number>();
    const clusterByMember = new Map<number, ClusterEntry>();

    for (let offset = 0; offset < issues.length; offset += 12) {
      const batch = issues.slice(offset, offset + 12);
      const ids = new Set(batch.map((i) => i.issueNumber));
      const candidates = pairs
        .filter((p) => ids.has(p.first) || ids.has(p.second))
        .slice(0, 60);
      const neighbors = new Set(candidates.flatMap((p) => [p.first, p.second]));
      const validBatch = batchOutput.refine((r) => {
        const tagged = new Set(
          r.tags.filter((t) => t.labels.length).map((t) => t.issueNumber),
        );
        return [...ids].every((n) => tagged.has(n));
      }, "Return nonempty labels for every issue in the batch");

      const result = await askStructured(
        ask,
        validBatch,
        '你是帮助开源维护者减轻 Issue 审查压力的 AI 助手。请为 batch 中每条 Issue 分配准确标签，并把反映同一底层问题、故障现象、安装环境报错或高度重叠需求的多条 Issue 收敛合并为一个问题簇（即使用户措辞不同）。所有自然语言字段（title、summary、reason）必须使用简洁、专业的简体中文输出，不要使用英文句子；tagKey 和 moduleKey 必须严格保留系统给定的英文枚举键。每个问题簇的 title 应写成清晰的“问题陈述”（例如“Node 24+ 环境下原生依赖安装失败”），summary 用中文概括用户遇到的共性问题与合并依据。可将新发现的同类 Issue 附加到 existingClusters 中已有的 canonical 编号下。仅使用提供的 Issue 编号与合法标签键，严格返回 JSON：{"tags":[{"issueNumber":1,"labels":[{"tagKey":"priority:high","reason":"具体中文理由"}]}],"clusters":[{"canonical":1,"title":"清晰的问题中文标题","summary":"面向维护者的中文问题综述","moduleKey":null,"duplicates":[{"issueNumber":2,"reason":"与主问题关联的中文说明"}]}]}。',
        {
          tags: BuiltinTag.options,
          modules: modules.map(({ key, summary }) => ({ key, summary })),
          batch: batch.map((i) => ({
            n: i.issueNumber,
            title: i.title,
            body: i.body.slice(0, 700),
          })),
          candidates,
          neighbors: issues
            .filter(
              (i) => neighbors.has(i.issueNumber) && !ids.has(i.issueNumber),
            )
            .map((i) => ({
              n: i.issueNumber,
              title: i.title,
              snippet: i.body.slice(0, 240),
            })),
          existingClusters: clusters.map((c) => ({
            canonical: c.canonical,
            title: c.title,
            members: [c.canonical, ...c.duplicates.map((d) => d.issueNumber)],
          })),
        },
        signal,
      );

      tags.push(...result.tags.filter((t) => ids.has(t.issueNumber)));

      for (const c of result.clusters) {
        const existing = clusterByMember.get(c.canonical);
        if (existing) {
          const fresh = c.duplicates.filter(
            (d) =>
              (ids.has(d.issueNumber) || neighbors.has(d.issueNumber)) &&
              d.issueNumber !== existing.canonical &&
              !assigned.has(d.issueNumber),
          );
          for (const d of fresh) {
            existing.duplicates.push(d);
            assigned.add(d.issueNumber);
            clusterByMember.set(d.issueNumber, existing);
          }
          continue;
        }

        if (
          (!ids.has(c.canonical) && !neighbors.has(c.canonical)) ||
          assigned.has(c.canonical)
        )
          continue;

        const duplicates = c.duplicates.filter(
          (d) =>
            (ids.has(d.issueNumber) || neighbors.has(d.issueNumber)) &&
            d.issueNumber !== c.canonical &&
            !assigned.has(d.issueNumber),
        );
        if (!duplicates.length) continue;

        const entry: ClusterEntry = { ...c, duplicates };
        clusters.push(entry);
        for (const n of [entry.canonical, ...duplicates.map((d) => d.issueNumber)]) {
          assigned.add(n);
          clusterByMember.set(n, entry);
        }
      }

      await progress?.(offset + batch.length, issues.length);
    }
    return { tags, clusters };
  };
}
