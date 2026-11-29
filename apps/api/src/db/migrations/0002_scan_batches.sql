CREATE TABLE IF NOT EXISTS scan_batches (
 attempt_id CHAR(36) NOT NULL, batch_no INT NOT NULL, digest CHAR(64) NOT NULL,
 PRIMARY KEY(attempt_id,batch_no), FOREIGN KEY(attempt_id) REFERENCES task_attempts(id)
);
