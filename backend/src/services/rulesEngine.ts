import type { RowDataPacket } from 'mysql2/promise';
import { parseJsonColumn } from '../utils/dbHelpers.js';

export type ConditionField = 'amount' | 'programme' | 'applicant_type' | 'applicant';
export type ConditionOperator = 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'is_one_of';
export type CombineOperator = 'AND' | 'OR';
export type ReviewerGroupType = 'all_reviewers' | 'all_admins' | 'named_users';
export type ReviewPriority = 'Low' | 'Normal' | 'High' | 'Urgent';

export interface RuleCondition {
  field: ConditionField;
  operator: ConditionOperator;
  value: string | number | Array<string | number>;
}

export interface ReviewRuleRecord {
  id: string;
  name: string;
  sort_order: number;
  enabled: boolean;
  combine_operator: CombineOperator;
  conditions: RuleCondition[];
  outcome_type: 'review' | 'decline';
  review_count: number | null;
  reviewer_group_type: ReviewerGroupType | null;
  named_user_ids: string[] | null;
  priority: ReviewPriority | null;
  decline_reason: string | null;
}

export interface RuleApplicationContext {
  amountMinor: number | null;
  programme: string | null;
  applicantType: string | null;
  applicantId: string | null;
}

export type RuleEvaluationResult =
  | {
      outcome: 'review';
      decidingRuleId: string | null;
      reviewCount: number;
      reviewerGroupType: ReviewerGroupType;
      namedUserIds: string[];
      priority: ReviewPriority;
    }
  | {
      outcome: 'decline';
      decidingRuleId: string;
      declineReason: string;
    };

function getFieldValue(ctx: RuleApplicationContext, field: ConditionField): string | number | null {
  switch (field) {
    case 'amount':
      return ctx.amountMinor;
    case 'programme':
      return ctx.programme;
    case 'applicant_type':
      return ctx.applicantType;
    case 'applicant':
      return ctx.applicantId;
  }
}

export function evaluateCondition(
  condition: RuleCondition,
  ctx: RuleApplicationContext
): boolean {
  const actual = getFieldValue(ctx, condition.field);
  if (actual === null || actual === undefined) {
    return false;
  }

  switch (condition.operator) {
    case 'equals':
      return typeof actual === 'number'
        ? actual === Number(condition.value)
        : String(actual).toLowerCase() === String(condition.value).toLowerCase();

    case 'not_equals':
      return typeof actual === 'number'
        ? actual !== Number(condition.value)
        : String(actual).toLowerCase() !== String(condition.value).toLowerCase();

    case 'greater_than':
      return typeof actual === 'number' && actual > Number(condition.value);

    case 'less_than':
      return typeof actual === 'number' && actual < Number(condition.value);

    case 'is_one_of': {
      const list = Array.isArray(condition.value) ? condition.value : [condition.value];
      if (typeof actual === 'number') {
        return list.map(Number).includes(actual);
      }
      const lower = String(actual).toLowerCase();
      return list.map((v) => String(v).toLowerCase()).includes(lower);
    }
  }
}

export function evaluateRule(rule: ReviewRuleRecord, ctx: RuleApplicationContext): boolean {
  if (!rule.enabled) return false;
  if (rule.conditions.length === 0) return true;

  if (rule.combine_operator === 'AND') {
    return rule.conditions.every((c) => evaluateCondition(c, ctx));
  }
  return rule.conditions.some((c) => evaluateCondition(c, ctx));
}

/**
 * Evaluates ordered rules (ascending sort_order). First match wins.
 * Default when no rule matches: 2 reviews from any Reviewers at Normal priority.
 */
export function evaluateRulesEngine(
  rules: ReviewRuleRecord[],
  ctx: RuleApplicationContext
): RuleEvaluationResult {
  const ordered = [...rules].sort((a, b) => a.sort_order - b.sort_order);

  for (const rule of ordered) {
    if (!evaluateRule(rule, ctx)) continue;

    if (rule.outcome_type === 'decline') {
      return {
        outcome: 'decline',
        decidingRuleId: rule.id,
        declineReason: rule.decline_reason || `Declined automatically by rule "${rule.name}"`,
      };
    }

    return {
      outcome: 'review',
      decidingRuleId: rule.id,
      reviewCount: rule.review_count ?? 2,
      reviewerGroupType: rule.reviewer_group_type ?? 'all_reviewers',
      namedUserIds: rule.named_user_ids ?? [],
      priority: rule.priority ?? 'Normal',
    };
  }

  return {
    outcome: 'review',
    decidingRuleId: null,
    reviewCount: 2,
    reviewerGroupType: 'all_reviewers',
    namedUserIds: [],
    priority: 'Normal',
  };
}

/**
 * Maps a raw database review_rules row into a typed ReviewRuleRecord.
 */
export function rowToRuleRecord(row: RowDataPacket): ReviewRuleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    sort_order: Number(row.sort_order),
    enabled: Boolean(row.enabled),
    combine_operator: row.combine_operator as CombineOperator,
    conditions: parseJsonColumn<RuleCondition[]>(row.conditions_json, []),
    outcome_type: row.outcome_type as 'review' | 'decline',
    review_count:
      row.review_count !== null && row.review_count !== undefined ? Number(row.review_count) : null,
    reviewer_group_type: (row.reviewer_group_type ?? null) as ReviewerGroupType | null,
    named_user_ids: parseJsonColumn<string[] | null>(row.named_user_ids_json, null),
    priority: (row.priority ?? null) as ReviewPriority | null,
    decline_reason: row.decline_reason ? String(row.decline_reason) : null,
  };
}
