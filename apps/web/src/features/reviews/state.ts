import {
  ApiClientError,
  ReviewConclusionStatus,
  type Decision,
  type Infer,
} from "@issuelens/api-client";
export function conclusionLabel(value: string) {
  const known = ReviewConclusionStatus.safeParse(value);
  return known.success
    ? {
        verified: "实现证据已定位",
        partial: "部分实现",
        not_found: "范围内未找到",
        unknown: "证据不足",
      }[known.data]
    : value + " · 待复核";
}
export function decisionConflict(error: unknown) {
  if (
    error instanceof ApiClientError &&
    error.status === 409 &&
    error.conflict &&
    "currentVersion" in error.conflict
  )
    return error.conflict;
  return undefined;
}

export interface DecisionForm {
  draft: string;
  version: number;
  latestDecision: Infer<typeof Decision> | null;
}

export function updateDecision(
  form: DecisionForm,
  version: number,
  latestDecision: DecisionForm["latestDecision"],
  submittedDraft?: string,
): DecisionForm {
  return {
    version,
    latestDecision,
    draft: form.draft === submittedDraft ? "" : form.draft,
  };
}
