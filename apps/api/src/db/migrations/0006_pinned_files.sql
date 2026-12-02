ALTER TABLE graph_entities ADD COLUMN preview TEXT NULL;
ALTER TABLE graph_entities ADD COLUMN preview_truncated BOOLEAN NOT NULL DEFAULT 0;
ALTER TABLE snapshots ADD COLUMN plugin_status_json JSON NULL;

CREATE OR REPLACE VIEW pinned_files AS
 SELECT f.*,EXISTS(SELECT 1 FROM graph_edges c WHERE c.snapshot_id=f.snapshot_id AND c.to_entity_key=f.entity_key AND c.relation_type='covers') AS covered
 FROM file_metadata f WHERE f.entity_key LIKE 'file:%' OR f.entity_key LIKE 'test:%';
CREATE OR REPLACE VIEW published_snapshots AS SELECT id FROM snapshots WHERE status='published';


ALTER TABLE tasks ADD COLUMN stage_done INT NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN stage_total INT NOT NULL DEFAULT 0;
