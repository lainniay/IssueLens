ALTER TABLE snapshots ADD COLUMN open_analysis BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN analysis_parent CHAR(36) NULL;
ALTER TABLE tasks ADD COLUMN analysis_stage INT NULL;
ALTER TABLE tasks ADD COLUMN review_total INT NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN review_done INT NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN review_failed INT NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN analysis_error VARCHAR(255) NULL;

CREATE OR REPLACE VIEW active_analyses AS
 SELECT repository_id,id FROM tasks WHERE JSON_UNQUOTE(JSON_EXTRACT(spec,'$.type'))='scan' AND status IN ('queued','leased','reviewing');

CREATE OR REPLACE VIEW issue_review_status AS
 SELECT snapshot_id,issue_version_id,conclusion_status,summary FROM (
 SELECT snapshot_id,issue_version_id,conclusion_status,JSON_UNQUOTE(JSON_EXTRACT(report_payload_json,'$.summary')) AS summary,
 ROW_NUMBER() OVER (PARTITION BY snapshot_id,issue_version_id ORDER BY created_at DESC,id) AS report_rank FROM review_reports
 ) ranked WHERE report_rank=1;

CREATE OR REPLACE VIEW linked_issue_files AS
 SELECT DISTINCT snapshot_id,from_entity_key AS issue_key,to_entity_key AS file_key FROM graph_edges
 WHERE from_entity_key LIKE 'issue:%' AND (to_entity_key LIKE 'file:%' OR to_entity_key LIKE 'test:%');

CREATE OR REPLACE VIEW module_coverage AS
 SELECT m.snapshot_id,m.entity_key AS module_key,m.label AS title,m.summary,
 COUNT(DISTINCT CASE WHEN f.entity_key LIKE 'file:%' THEN f.entity_key END) AS files,
 COUNT(DISTINCT c.to_entity_key) AS covered
 FROM graph_entities m LEFT JOIN file_metadata f ON f.snapshot_id=m.snapshot_id AND f.module_key=m.entity_key
 LEFT JOIN graph_edges c ON c.snapshot_id=f.snapshot_id AND c.to_entity_key=f.entity_key AND c.relation_type='covers'
 WHERE m.entity_key LIKE 'module:%' GROUP BY m.snapshot_id,m.entity_key,m.label,m.summary;

