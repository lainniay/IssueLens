import type { ReportId } from "@issuelens/contracts";
import type { DbExecutor } from "../db/client.ts";
import { versionSummaries } from "../modules/issues/repo.ts";
import { readReport } from "../modules/reviews/repo.ts";
export async function reviewDetail(db: DbExecutor, id: ReportId) {
  const report = await readReport(db, id);
  const summaries = await versionSummaries(
    db,
    report.evidence.flatMap(({ evidence: e }) =>
      e.evidenceKind === "repo_event" && e.ref.eventType === "issue"
        ? [e.ref.issueVersionId]
        : [],
    ),
  );
  return {
    ...report,
    evidence: report.evidence.map((row) => {
      const ev = row.evidence;
      const version =
        ev.evidenceKind === "repo_event" && ev.ref.eventType === "issue"
          ? ev.ref.issueVersionId
          : undefined;
      const summary = summaries.find((s) => s.id === version);
      return summary
        ? {
            ...row,
            eventSummary: {
              title: summary.title,
              issueNumber: summary.issueNumber,
              body: summary.body,
            },
          }
        : row;
    }),
  };
}
