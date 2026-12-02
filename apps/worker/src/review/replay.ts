import { createModels } from "@earendil-works/pi-ai";
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { z } from "zod";
import type { Reviewer } from "./runner.ts";

const findings = [
  {
    module: "auth",
    path: "src/session.ts",
    status: "verified",
    label: "status:implemented",
    summary:
      "The refresh function delegates rotation to rotateSession (src/session.ts, lines 1–3).",
  },
  {
    module: "pagination",
    path: "src/pagination.ts",
    status: "verified",
    label: "status:bug-confirmed",
    summary:
      "The page builder returns only items. Its response has no continuation cursor (src/pagination.ts, line 1).",
  },
  {
    module: "webhook",
    path: "src/webhook.ts",
    status: "partial",
    label: "status:needs-info",
    summary:
      "Webhook delivery delegates to the supplied send function. Its timeout behavior depends on that callback (src/webhook.ts, line 1).",
  },
  {
    module: "auth",
    path: "src/session.ts",
    status: "unknown",
    label: "status:needs-info",
    summary:
      "The refresh entry point is present (src/session.ts, lines 1–3). The issue does not specify which session outcome it expects.",
  },
] as const;
export const replayReviewer: Reviewer = (n) => {
  const faux = fauxProvider(),
    models = createModels();
  models.setProvider(faux.provider);
  const issue = findings[(n - 1) % 4]!,
    lowSignal = n >= 23,
    duplicate = n === 5;
  const calls = lowSignal
    ? []
    : [
        fauxToolCall("read_source_span", {
          path: issue.path,
          start: 1,
          end: 3,
        }),
      ];
  if (duplicate || lowSignal)
    calls.push(
      fauxToolCall("inspect_repo_event", { issueNumber: duplicate ? 1 : n }),
    );
  faux.setResponses([
    fauxAssistantMessage(calls, { stopReason: "toolUse" }),
    (context) => {
      const citations = context.messages.flatMap((m) => {
        if (m.role !== "toolResult") return [];
        const text = m.content.find((b) => b.type === "text");
        if (!text || m.isError) throw new Error("Replay evidence tool failed");
        return [
          z.object({ reference: z.string() }).parse(JSON.parse(text.text))
            .reference,
        ];
      });
      const summary = lowSignal
        ? "The issue provides neither a reproducible symptom nor a maintenance request."
        : issue.summary;
      return fauxAssistantMessage(
        JSON.stringify({
          summary,
          conclusionStatus: lowSignal ? "unknown" : issue.status,
          suggestedLabels: [
            {
              tagKey: lowSignal ? "status:needs-info" : issue.label,
              category: "status",
              reason: summary,
            },
          ],
          modules: lowSignal ? [] : ["module:" + issue.module],
          duplicates: duplicate
            ? [
                {
                  issueNumber: 1,
                  reason:
                    "Both reports describe the same refresh token rotation sequence.",
                },
              ]
            : [],
          gaps: lowSignal
            ? ["A concrete request or reproduction is needed."]
            : issue.status === "partial"
              ? ["The sender implementation and timeout trace are missing."]
              : issue.status === "unknown"
                ? ["Expected behavior is unspecified."]
                : [],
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
