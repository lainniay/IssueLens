ALTER TABLE repositories ADD COLUMN deleting BOOLEAN NOT NULL DEFAULT 0;
CREATE OR REPLACE VIEW available_repositories AS SELECT id FROM repositories WHERE deleting=0;
CREATE OR REPLACE VIEW available_snapshots AS SELECT s.id,s.repository_id FROM snapshots s JOIN available_repositories r ON r.id=s.repository_id;

CREATE TABLE IF NOT EXISTS repository_cleanup (
 repository_id CHAR(36) NOT NULL, unit_id VARCHAR(36) NOT NULL, step INT NOT NULL DEFAULT 0,
 remaining_snapshots INT NOT NULL DEFAULT 0, ready_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(repository_id,unit_id), KEY idx_cleanup_ready(remaining_snapshots,ready_at)
);
CREATE INDEX IF NOT EXISTS idx_edges_target ON graph_edges(snapshot_id,to_entity_key);
CREATE INDEX IF NOT EXISTS idx_read_attempt ON task_evidence_reads(attempt_id);
CREATE INDEX IF NOT EXISTS idx_read_snapshot ON task_evidence_reads(snapshot_id);
CREATE INDEX IF NOT EXISTS idx_member_version ON snapshot_issues(issue_version_id);
CREATE INDEX IF NOT EXISTS idx_report_snapshot ON review_reports(snapshot_id);
CREATE INDEX IF NOT EXISTS idx_report_version ON review_reports(issue_version_id);
CREATE INDEX IF NOT EXISTS idx_report_attempt ON review_reports(attempt_id);
CREATE INDEX IF NOT EXISTS idx_cited_evidence ON review_evidences(evidence_id);
