export const APPLICATION_STATES = [
  'Submitted',
  'Eligibility',
  'In review',
  'Scored',
  'Awarded',
  'Declined',
  'Disbursed',
] as const;

export const PROGRAMME_CATEGORIES = [
  'Education',
  'Health',
  'Environment',
  'Arts and culture',
  'Community',
  'Other',
] as const;

export const APPLICANT_TYPES = [
  'Charity',
  'Social enterprise',
  'Community group',
  'School',
] as const;

export const REVIEW_PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const;

export const WEBHOOK_EVENTS = [
  'application.status_changed',
  'application.awarded',
  'application.disbursed',
] as const;

export const ORDERED_APPLICATION_FIELDS = [
  'applicant_name',
  'charity_number',
  'project_title',
  'amount_requested',
  'project_start_date',
  'duration_months',
  'contact_email',
  'suggested_programme',
] as const;

export const APPLICATION_FIELD_LABELS: Record<string, string> = {
  applicant_name: 'Applicant name',
  charity_number: 'Charity number',
  project_title: 'Project title',
  amount_requested: 'Amount requested',
  project_start_date: 'Project start date',
  duration_months: 'Duration (months)',
  contact_email: 'Contact email',
  suggested_programme: 'Suggested programme',
};
