ALTER TABLE graph_entities ADD COLUMN summary TEXT;
ALTER TABLE review_reports ADD COLUMN created_at DATETIME(3) NULL DEFAULT NULL;

CREATE TABLE IF NOT EXISTS file_embeddings (
 repository_id CHAR(36) NOT NULL, snapshot_id CHAR(36) NOT NULL, entity_key VARCHAR(384) NOT NULL,
 model_version VARCHAR(64) NOT NULL, embedding VECTOR(1024) NOT NULL,
 PRIMARY KEY(snapshot_id,entity_key,model_version), KEY idx_file_snap_model(snapshot_id,model_version),
 FOREIGN KEY(snapshot_id,entity_key) REFERENCES graph_entities(snapshot_id,entity_key) ON DELETE CASCADE,
 VECTOR INDEX vidx_file_embedding(embedding) WITH(distance=cosine,type=hnsw,lib=vsag)
);
CREATE TABLE IF NOT EXISTS issue_tags (
 snapshot_id CHAR(36) NOT NULL, github_issue_number INT NOT NULL, tag_key VARCHAR(64) NOT NULL,
 category VARCHAR(16) NOT NULL, origin VARCHAR(16) NOT NULL, rationale TEXT,
 updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 PRIMARY KEY(snapshot_id,github_issue_number,tag_key), KEY idx_snap_tag(snapshot_id,tag_key,origin),
 FOREIGN KEY(snapshot_id,github_issue_number) REFERENCES snapshot_issues(snapshot_id,github_issue_number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS issue_clusters (
 id CHAR(36) PRIMARY KEY, repository_id CHAR(36) NOT NULL, snapshot_id CHAR(36) NOT NULL,
 canonical_issue_number INT NOT NULL, title VARCHAR(255) NOT NULL, summary TEXT NOT NULL, module_key VARCHAR(384),
 model_version VARCHAR(64) NOT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
 UNIQUE(snapshot_id,id), UNIQUE(snapshot_id,canonical_issue_number),
 FOREIGN KEY(snapshot_id) REFERENCES snapshots(id),
 FOREIGN KEY(snapshot_id,canonical_issue_number) REFERENCES snapshot_issues(snapshot_id,github_issue_number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS issue_cluster_members (
 cluster_id CHAR(36) NOT NULL, snapshot_id CHAR(36) NOT NULL, github_issue_number INT NOT NULL,
 role VARCHAR(16) NOT NULL, reason TEXT, similarity DOUBLE,
 PRIMARY KEY(snapshot_id,github_issue_number),
 FOREIGN KEY(snapshot_id,cluster_id) REFERENCES issue_clusters(snapshot_id,id) ON DELETE CASCADE,
 FOREIGN KEY(snapshot_id,github_issue_number) REFERENCES snapshot_issues(snapshot_id,github_issue_number) ON DELETE CASCADE
);
CREATE OR REPLACE VIEW triage_issues AS
 SELECT m.snapshot_id,m.github_issue_number,v.id,v.title,v.body,v.labels_json,v.github_updated_at,
 v.github_created_at,c.id AS cluster_id,c.title AS cluster_title,c.summary AS cluster_summary,c.module_key,c.canonical_issue_number,
 (SELECT COUNT(*) FROM issue_cluster_members peers WHERE peers.cluster_id=c.id) AS member_count,
 EXISTS(SELECT 1 FROM issue_tags t WHERE t.snapshot_id=m.snapshot_id AND t.github_issue_number=m.github_issue_number AND t.tag_key='useless') AS useless,
 EXISTS(SELECT 1 FROM issue_tags t WHERE t.snapshot_id=m.snapshot_id AND t.github_issue_number=m.github_issue_number AND t.tag_key='test:missing') AS missing_tests
 FROM snapshot_issues m JOIN issue_versions v ON v.id=m.issue_version_id
 LEFT JOIN issue_cluster_members cm ON cm.snapshot_id=m.snapshot_id AND cm.github_issue_number=m.github_issue_number
 LEFT JOIN issue_clusters c ON c.id=cm.cluster_id;
CREATE OR REPLACE VIEW file_metadata AS
 SELECT f.snapshot_id,f.entity_key,f.label,f.summary,m.entity_key AS module_key,m.summary AS module_summary
 FROM graph_entities f LEFT JOIN graph_edges e ON e.snapshot_id=f.snapshot_id AND e.to_entity_key=f.entity_key AND e.relation_type='owns_file'
 LEFT JOIN graph_entities m ON m.snapshot_id=e.snapshot_id AND m.entity_key=e.from_entity_key;
