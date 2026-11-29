CREATE OR REPLACE VIEW retrieval_members AS
SELECT s.snapshot_id, s.issue_version_id, s.github_issue_number, v.title, v.github_created_at, v.github_updated_at
FROM snapshot_issues s JOIN issue_versions v ON v.id=s.issue_version_id;
