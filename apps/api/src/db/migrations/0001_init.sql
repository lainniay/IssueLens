CREATE TABLE IF NOT EXISTS repositories (
 id CHAR(36) PRIMARY KEY, github_owner VARCHAR(100) NOT NULL, github_repo VARCHAR(100) NOT NULL,
 published_snapshot_id CHAR(36), sync_cursor_json JSON, UNIQUE(github_owner,github_repo)
);
CREATE TABLE IF NOT EXISTS tasks (
 id CHAR(36) PRIMARY KEY, repository_id CHAR(36) NOT NULL, idempotency_key VARCHAR(200) NOT NULL,
 payload_hash CHAR(64) NOT NULL, spec JSON NOT NULL, frozen_issue_version_id CHAR(36),
 status VARCHAR(16) NOT NULL, attempt_count INT NOT NULL DEFAULT 0, max_attempts INT NOT NULL DEFAULT 3,
 UNIQUE(repository_id,idempotency_key), FOREIGN KEY(repository_id) REFERENCES repositories(id)
);
CREATE TABLE IF NOT EXISTS task_attempts (
 id CHAR(36) PRIMARY KEY, task_id CHAR(36) NOT NULL, attempt_no INT NOT NULL, lease_token CHAR(36) NOT NULL UNIQUE,
 lease_owner VARCHAR(128) NOT NULL, lease_expires_at DATETIME(3) NOT NULL, status VARCHAR(16) NOT NULL,
 retryable BOOLEAN, usage_json JSON NOT NULL, error_code VARCHAR(128), error_message TEXT,
 UNIQUE(task_id,attempt_no), FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE TABLE IF NOT EXISTS snapshots (
 id CHAR(36) PRIMARY KEY, repository_id CHAR(36) NOT NULL, attempt_id CHAR(36) NOT NULL UNIQUE,
 parent_snapshot_id CHAR(36), head_sha CHAR(40), status VARCHAR(16) NOT NULL,
 window_since DATETIME(3), coverage_gaps_json JSON, published_at DATETIME(3),
 FOREIGN KEY(repository_id) REFERENCES repositories(id), FOREIGN KEY(attempt_id) REFERENCES task_attempts(id),
 FOREIGN KEY(parent_snapshot_id) REFERENCES snapshots(id)
);
CREATE TABLE IF NOT EXISTS issue_versions (
 id CHAR(36) PRIMARY KEY, repository_id CHAR(36) NOT NULL, github_issue_number INT NOT NULL,
 github_created_at DATETIME(3) NOT NULL, github_updated_at DATETIME(3) NOT NULL, captured_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 content_hash CHAR(64) NOT NULL, title TEXT NOT NULL, body MEDIUMTEXT NOT NULL, labels_json JSON NOT NULL,
 UNIQUE(repository_id,github_issue_number,github_updated_at,content_hash), FOREIGN KEY(repository_id) REFERENCES repositories(id)
);
CREATE TABLE IF NOT EXISTS snapshot_issues (
 snapshot_id CHAR(36) NOT NULL, github_issue_number INT NOT NULL, issue_version_id CHAR(36) NOT NULL,
 PRIMARY KEY(snapshot_id,github_issue_number), FOREIGN KEY(snapshot_id) REFERENCES snapshots(id), FOREIGN KEY(issue_version_id) REFERENCES issue_versions(id)
);
CREATE TABLE IF NOT EXISTS issue_embeddings (
 repository_id CHAR(36) NOT NULL, issue_version_id CHAR(36) NOT NULL, model_version VARCHAR(64) NOT NULL, embedding VECTOR(1024) NOT NULL,
 PRIMARY KEY(issue_version_id,model_version), KEY idx_repo_model(repository_id,model_version),
 FOREIGN KEY(issue_version_id) REFERENCES issue_versions(id), FOREIGN KEY(repository_id) REFERENCES repositories(id),
 VECTOR INDEX vidx_issue_embedding(embedding) WITH(distance=cosine,type=hnsw,lib=vsag)
);
CREATE TABLE IF NOT EXISTS graph_entities (
 snapshot_id CHAR(36) NOT NULL, entity_key VARCHAR(384) NOT NULL, label TEXT NOT NULL,
 PRIMARY KEY(snapshot_id,entity_key), FOREIGN KEY(snapshot_id) REFERENCES snapshots(id)
);
CREATE TABLE IF NOT EXISTS graph_edges (
 snapshot_id CHAR(36) NOT NULL, from_entity_key VARCHAR(384) NOT NULL, to_entity_key VARCHAR(384) NOT NULL,
 relation_type VARCHAR(32) NOT NULL, origin VARCHAR(16) NOT NULL,
 PRIMARY KEY(snapshot_id,from_entity_key,to_entity_key,relation_type,origin),
 FOREIGN KEY(snapshot_id,from_entity_key) REFERENCES graph_entities(snapshot_id,entity_key),
 FOREIGN KEY(snapshot_id,to_entity_key) REFERENCES graph_entities(snapshot_id,entity_key)
);
CREATE TABLE IF NOT EXISTS task_evidence_reads (
 id CHAR(36) PRIMARY KEY, repository_id CHAR(36) NOT NULL, snapshot_id CHAR(36) NOT NULL, attempt_id CHAR(36) NOT NULL,
 evidence_kind VARCHAR(16) NOT NULL, payload JSON NOT NULL, start_line INT, end_line INT,
 FOREIGN KEY(repository_id) REFERENCES repositories(id), FOREIGN KEY(snapshot_id) REFERENCES snapshots(id), FOREIGN KEY(attempt_id) REFERENCES task_attempts(id)
);
CREATE TABLE IF NOT EXISTS review_reports (
 id CHAR(36) PRIMARY KEY, task_id CHAR(36) NOT NULL UNIQUE, attempt_id CHAR(36) NOT NULL,
 issue_version_id CHAR(36) NOT NULL, snapshot_id CHAR(36) NOT NULL, conclusion_status VARCHAR(16) NOT NULL, execution_mode VARCHAR(16) NOT NULL,
 decision_version INT NOT NULL DEFAULT 0, report_payload_json JSON NOT NULL, budget_usage_json JSON NOT NULL,
 FOREIGN KEY(task_id) REFERENCES tasks(id), FOREIGN KEY(attempt_id) REFERENCES task_attempts(id),
 FOREIGN KEY(issue_version_id) REFERENCES issue_versions(id), FOREIGN KEY(snapshot_id) REFERENCES snapshots(id)
);
CREATE TABLE IF NOT EXISTS review_evidences (
 report_id CHAR(36) NOT NULL, citation_no INT NOT NULL, evidence_id CHAR(36) NOT NULL, cited_start_line INT, cited_end_line INT,
 PRIMARY KEY(report_id,citation_no), FOREIGN KEY(report_id) REFERENCES review_reports(id), FOREIGN KEY(evidence_id) REFERENCES task_evidence_reads(id)
);
CREATE TABLE IF NOT EXISTS review_decisions (
 id CHAR(36) PRIMARY KEY, report_id CHAR(36) NOT NULL, version_seq INT NOT NULL, reviewer_identity VARCHAR(128) NOT NULL,
 payload JSON NOT NULL, decided_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(report_id,version_seq), FOREIGN KEY(report_id) REFERENCES review_reports(id)
);
CREATE TABLE IF NOT EXISTS settings (
 config_version INT PRIMARY KEY, policy_json JSON NOT NULL, credential_ref VARCHAR(128)
);
