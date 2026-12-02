import {
  ApiClientError,
  ReviewConclusionStatus,
  type Decision,
  type Infer,
} from "@issuelens/api-client";

export function conclusionLabel(value: string) {
  if (value === "unreviewed") return "Not reviewed";
  const known = ReviewConclusionStatus.safeParse(value);
  return known.success
    ? {
        verified: "Verified",
        partial: "Partial",
        not_found: "Not Found",
        unknown: "Insufficient Evidence",
      }[known.data]
    : value + " · Needs review";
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
