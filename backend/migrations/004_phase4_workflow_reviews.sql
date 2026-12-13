CREATE TABLE IF NOT EXISTS review_rules (
  id CHAR(36) NOT NULL PRIMARY KEY,
  org_id CHAR(36) NOT NULL,
  name VARCHAR(255) NOT NULL,
  sort_order INT NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  combine_operator ENUM('AND', 'OR') NOT NULL DEFAULT 'AND',
  conditions_json JSON NOT NULL,
  outcome_type ENUM('review', 'decline') NOT NULL,
  review_count TINYINT UNSIGNED NULL,
  reviewer_group_type ENUM('all_reviewers', 'all_admins', 'named_users') NULL,
  named_user_ids_json JSON NULL,
  priority ENUM('Low', 'Normal', 'High', 'Urgent') NULL,
  decline_reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_rules_org_order (org_id, sort_order),
  CONSTRAINT fk_rules_org FOREIGN KEY (org_id) REFERENCES organisations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS reviews (
  id CHAR(36) NOT NULL PRIMARY KEY,
  org_id CHAR(36) NOT NULL,
  application_id CHAR(36) NOT NULL,
  place_number INT NOT NULL,
  status ENUM('open', 'claimed', 'submitted', 'voided') NOT NULL DEFAULT 'open',
  eligible_group_type ENUM('all_reviewers', 'all_admins', 'named_users') NOT NULL,
  eligible_user_ids_json JSON NULL,
  priority ENUM('Low', 'Normal', 'High', 'Urgent') NOT NULL DEFAULT 'Normal',
  reviewer_id CHAR(36) NULL,
  claimed_at DATETIME(3) NULL,
  submitted_at DATETIME(3) NULL,
  impact_score TINYINT UNSIGNED NULL,
  feasibility_score TINYINT UNSIGNED NULL,
  vfm_score TINYINT UNSIGNED NULL,
  weighted_score_hundredths INT NULL,
  comments TEXT NULL,
  void_reason VARCHAR(255) NULL,
  voided_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_reviews_org_app_status (org_id, application_id, status),
  KEY idx_reviews_org_reviewer_status (org_id, reviewer_id, status),
  CONSTRAINT fk_reviews_org FOREIGN KEY (org_id) REFERENCES organisations(id) ON DELETE CASCADE,
  CONSTRAINT fk_reviews_app FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS conflicts_of_interest (
  id CHAR(36) NOT NULL PRIMARY KEY,
  org_id CHAR(36) NOT NULL,
  user_id CHAR(36) NOT NULL,
  applicant_id CHAR(36) NOT NULL,
  reason TEXT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_conflict_org_user_applicant (org_id, user_id, applicant_id),
  KEY idx_conflict_org_applicant (org_id, applicant_id),
  CONSTRAINT fk_conflicts_org FOREIGN KEY (org_id) REFERENCES organisations(id) ON DELETE CASCADE,
  CONSTRAINT fk_conflicts_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_conflicts_applicant FOREIGN KEY (applicant_id) REFERENCES applicants(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
