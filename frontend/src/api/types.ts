export type UserRole = 'Officer' | 'Reviewer' | 'Admin';

export type ApplicationState =
  | 'Submitted'
  | 'Eligibility'
  | 'In review'
  | 'Scored'
  | 'Awarded'
  | 'Declined'
  | 'Disbursed';

export type ProgrammeCategory =
  | 'Education'
  | 'Health'
  | 'Environment'
  | 'Arts and culture'
  | 'Community'
  | 'Other';

export interface AuthUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: UserRole;
  timezone: string;
}

export interface OrgSettings {
  org_id: string;
  timezone: string;
  currency: string;
  default_closing_time: string;
}

export interface OrgUserRow {
  id: string;
  org_id: string;
  email: string;
  name: string;
  role: UserRole;
  timezone: string;
  active: number;
  created_at: string;
}

export interface Applicant {
  id: string;
  org_id: string;
  name: string;
  type: 'Charity' | 'Social enterprise' | 'Community group' | 'School';
  charity_number: string | null;
  has_iban: boolean;
  created_at: string;
}

export interface FundingRound {
  id: string;
  org_id: string;
  name: string;
  budget_minor: number;
  currency: string;
  closing_date: string;
  closing_time: string;
  closing_at_utc: string;
  is_closed: boolean;
}

export interface ApplicationSummary {
  id: string;
  org_id: string;
  round_id: string;
  round_name?: string;
  applicant_id: string | null;
  applicant_name?: string | null;
  applicant_type?: string | null;
  assigned_officer_id: string | null;
  sent_to_review_by?: string | null;
  state: ApplicationState;
  processing_status: 'queued' | 'processing' | 'done' | 'failed';
  processing_error?: string | null;
  pdf_filename: string;
  external_reference: string | null;
  received_at: string;
  is_late: number | boolean;
  late_accepted_at: string | null;
  late_accepted_reason?: string | null;
  decline_reason?: string | null;
  required_reviews: number | null;
  review_priority: 'Low' | 'Normal' | 'High' | 'Urgent' | null;
  final_score_hundredths: number | null;
  awarded_amount_minor: number | null;
  awarded_currency: string | null;
  payment_reference: string | null;
  programme: ProgrammeCategory | null;
  amount_requested_minor: number | null;
  amount_currency: string | null;
  version: number;
  updated_at: string;
}

export interface ApplicationValue {
  id: string;
  field_name: string;
  extracted_value: string | null;
  extracted_currency: string | null;
  confidence: number;
  corrected_value: string | null;
  corrected_currency: string | null;
  corrected_by: string | null;
  corrected_at: string | null;
}

export interface ReviewPlace {
  id: string;
  application_id: string;
  place_number: number;
  status: 'open' | 'claimed' | 'submitted' | 'voided';
  eligible_group_type: 'all_reviewers' | 'all_admins' | 'named_users';
  priority: 'Low' | 'Normal' | 'High' | 'Urgent';
  reviewer_id: string | null;
  claimed_at: string | null;
  submitted_at: string | null;
  impact_score: number | null;
  feasibility_score: number | null;
  vfm_score: number | null;
  weighted_score_hundredths: number | null;
  comments: string | null;
  hidden_until_submitted?: boolean;
  application_state?: ApplicationState;
  round_id?: string;
  programme?: string;
  amount_requested_minor?: number | null;
  amount_currency?: string | null;
  received_at?: string;
  is_late?: number | boolean;
}

export interface RuleCondition {
  field: 'amount' | 'programme' | 'applicant_type' | 'applicant';
  operator: 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'is_one_of';
  value: string | number | Array<string | number>;
}

export interface ReviewRule {
  id: string;
  name: string;
  sort_order: number;
  enabled: boolean;
  combine_operator: 'AND' | 'OR';
  conditions: RuleCondition[];
  outcome_type: 'review' | 'decline';
  review_count: number | null;
  reviewer_group_type: 'all_reviewers' | 'all_admins' | 'named_users' | null;
  named_user_ids: string[] | null;
  priority: 'Low' | 'Normal' | 'High' | 'Urgent' | null;
  decline_reason: string | null;
}

export interface PresenceViewer {
  userId: string;
  name: string;
  role: string;
  lastSeenAt: string;
}

export interface ConflictItem {
  id: string;
  user_id: string;
  applicant_id: string;
  applicant_name: string;
  applicant_type: string;
  reason: string | null;
  created_at: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  scope: 'read' | 'write';
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

export interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  enabled: boolean;
  secret_preview: string;
  created_at: string;
}

export interface WebhookDeliveryRow {
  id: string;
  webhook_id: string;
  event: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  response_status: number | null;
  error_message: string | null;
  last_attempt_at: string | null;
  created_at: string;
}

export interface AuditLogRow {
  id: string;
  actor_user_id: string | null;
  actor_name?: string | null;
  actor_email?: string | null;
  api_key_id: string | null;
  api_key_name?: string | null;
  api_key_prefix?: string | null;
  entity_type: string;
  entity_id: string;
  action: string;
  before_json: unknown;
  after_json: unknown;
  created_at: string;
}

export interface CsvExportRow {
  id: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  row_count: number;
  error_message: string | null;
  created_at: string;
  completed_at: string | null;
}
