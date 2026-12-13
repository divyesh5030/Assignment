CREATE INDEX idx_apps_org_late_received_id
  ON applications (org_id, is_late, received_at, id);

CREATE INDEX idx_apps_org_amount_id
  ON applications (org_id, amount_requested_minor, id);

CREATE INDEX idx_apps_org_round_score_id
  ON applications (org_id, round_id, final_score_hundredths, id);

CREATE INDEX idx_apps_org_state_score_id
  ON applications (org_id, state, final_score_hundredths, id);

CREATE INDEX idx_reviews_org_rev_app
  ON reviews (org_id, reviewer_id, status, application_id);
