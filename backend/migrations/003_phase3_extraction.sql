CREATE TABLE IF NOT EXISTS application_values (
  id CHAR(36) NOT NULL PRIMARY KEY,
  org_id CHAR(36) NOT NULL,
  application_id CHAR(36) NOT NULL,
  field_name ENUM(
    'applicant_name',
    'charity_number',
    'project_title',
    'amount_requested',
    'project_start_date',
    'duration_months',
    'contact_email',
    'suggested_programme'
  ) NOT NULL,
  extracted_value TEXT NULL,
  extracted_currency CHAR(3) NULL,
  confidence DECIMAL(4,3) NOT NULL DEFAULT 0.000,
  corrected_value TEXT NULL,
  corrected_currency CHAR(3) NULL,
  corrected_by CHAR(36) NULL,
  corrected_at DATETIME(3) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_app_values_field (org_id, application_id, field_name),
  KEY idx_app_values_app (org_id, application_id),
  CONSTRAINT fk_app_values_org FOREIGN KEY (org_id) REFERENCES organisations(id) ON DELETE CASCADE,
  CONSTRAINT fk_app_values_app FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
