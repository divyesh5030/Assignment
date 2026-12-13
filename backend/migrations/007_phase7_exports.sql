CREATE TABLE IF NOT EXISTS csv_exports (
  id CHAR(36) NOT NULL PRIMARY KEY,
  org_id CHAR(36) NOT NULL,
  requested_by CHAR(36) NOT NULL,
  filters_json JSON NOT NULL,
  status ENUM('queued', 'processing', 'done', 'failed') NOT NULL DEFAULT 'queued',
  row_count INT UNSIGNED NOT NULL DEFAULT 0,
  s3_key VARCHAR(512) NULL,
  error_message TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at DATETIME(3) NULL,
  KEY idx_exports_org_created (org_id, created_at),
  CONSTRAINT fk_exports_org FOREIGN KEY (org_id) REFERENCES organisations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_audit_org_action_created
  ON audit_logs (org_id, action, created_at, id);
