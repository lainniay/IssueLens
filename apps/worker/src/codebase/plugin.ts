import { createHash } from "node:crypto";
import type { AgentState } from "@earendil-works/pi-agent-core";
import type {
  EvidenceInput,
  GraphEdge,
  Delta,
  Infer,
} from "@issuelens/api-client";
import type { Checkout } from "./checkout.ts";
import type { BudgetTracker } from "../review/budget.ts";

export interface CodebaseContext {
  checkout: Checkout;
  signal: AbortSignal;
}
export interface ReviewToolContext extends CodebaseContext {
  budget: BudgetTracker;
  recordQuery(
    query: Extract<Infer<typeof EvidenceInput>, { evidenceKind: "code_query" }>,
  ): Promise<void>;
  register(
    evidence: Exclude<
      Infer<typeof EvidenceInput>,
      { evidenceKind: "code_query" }
    >,
  ): Promise<{ reference: string }>;
}
export interface CodebaseGraphContribution {
  nodes: Infer<typeof Delta>["nodes"];
  edges: Infer<typeof GraphEdge>[];
}
export interface CodebasePlugin {
  readonly id: string;
  index?(ctx: CodebaseContext): Promise<CodebaseGraphContribution>;
  tools?(ctx: ReviewToolContext): AgentState["tools"];
}
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export function tool(
  name: string,
  description: string,
  properties: Record<string, object>,
  execute: (args: unknown) => Promise<unknown>,
  required = Object.keys(properties),
): AgentState["tools"][number] {
  return {
    name,
    label: name,
    description,
    parameters: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    execute: async (_id, args) => ({
      content: [{ type: "text", text: JSON.stringify(await execute(args)) }],
      details: {},
    }),
  };
}
