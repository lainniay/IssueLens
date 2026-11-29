import { createModels } from "@earendil-works/pi-ai";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  EvidenceId,
  type ReviewOutput,
  type Infer,
} from "@issuelens/api-client";
import { z } from "zod";
import type { Reviewer } from "./runner.ts";

export const replayReviewer: Reviewer = (n) => {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const known = n % 4 === 1;
  const duplicate = n === 5;
  faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall(
        duplicate
          ? "inspect_repo_event"
          : known
            ? "read_source_span"
            : "get_graph_neighborhood",
        duplicate
          ? { issueNumber: 1 }
          : known
            ? { path: "src/session.ts", start: 1, end: 3 }
            : { entityKey: "issue:" + n },
      ),
      { stopReason: "toolUse" },
    ),
    (context) => {
      const last = context.messages.at(-1);
      if (last?.role !== "toolResult" || last.isError)
        throw new Error("回放取证工具失败");
      const text = last.content.find((b) => b.type === "text");
      const citations: Infer<typeof ReviewOutput>["citations"] = [];
      if (known && text) {
        const ev = z
          .object({ evidenceId: EvidenceId })
          .parse(JSON.parse(text.text));
        if (duplicate) citations.push({ ...ev, evidenceKind: "repo_event" });
        else
          citations.push({
            ...ev,
            evidenceKind: "source_span",
            citedStartLine: 1,
            citedEndLine: 3,
          });
      }
      return fauxAssistantMessage(
        JSON.stringify({
          summary: duplicate
            ? "同快照历史议题描述了相同的刷新错误"
            : known
              ? "固定快照存在刷新逻辑"
              : "当前快照缺少可验证的实现线索",
          conclusionStatus: known ? "verified" : "unknown",
          modules: known ? ["session"] : [],
          duplicates: duplicate
            ? [{ issueNumber: 1, reason: "刷新令牌轮换场景与历史议题一致" }]
            : [],
          gaps: known ? [] : ["缺少实现证据"],
          citations,
        }),
      );
    },
  ]);
  return {
    executionMode: "offline_replay",
    model: faux.getModel(),
    streamFn: (model, context, options) =>
      models.streamSimple(model, context, options),
  };
};
