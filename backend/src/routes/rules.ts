import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, NotFoundError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { recordAudit } from '../services/audit.js';
import type { ReviewRuleRecord, RuleCondition } from '../services/rulesEngine.js';
import { newId } from '../utils/id.js';

const conditionSchema = z.object({
  field: z.enum(['amount', 'programme', 'applicant_type', 'applicant']),
  operator: z.enum(['equals', 'not_equals', 'greater_than', 'less_than', 'is_one_of']),
  value: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]),
});

const ruleSchema = z
  .object({
    name: z.string().min(1).max(255),
    enabled: z.boolean().default(true),
    combine_operator: z.enum(['AND', 'OR']).default('AND'),
    conditions: z.array(conditionSchema),
    outcome_type: z.enum(['review', 'decline']),
    review_count: z.number().int().min(1).max(4).nullable().optional(),
    reviewer_group_type: z
      .enum(['all_reviewers', 'all_admins', 'named_users'])
      .nullable()
      .optional(),
    named_user_ids: z.array(z.string().min(1)).nullable().optional(),
    priority: z.enum(['Low', 'Normal', 'High', 'Urgent']).nullable().optional(),
    decline_reason: z.string().min(1).max(1000).nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.outcome_type === 'review') {
      if (!val.review_count) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'review_count (1-4) is required when outcome_type is review',
        });
      }
      if (!val.reviewer_group_type) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'reviewer_group_type is required when outcome_type is review',
        });
      }
      if (
        val.reviewer_group_type === 'named_users' &&
        (!val.named_user_ids || val.named_user_ids.length === 0)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'named_user_ids must be non-empty when reviewer_group_type is named_users',
        });
      }
    } else if (!val.decline_reason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'decline_reason is required when outcome_type is decline',
      });
    }
  });

const updateRuleSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  enabled: z.boolean().optional(),
  combine_operator: z.enum(['AND', 'OR']).optional(),
  conditions: z.array(conditionSchema).optional(),
  outcome_type: z.enum(['review', 'decline']).optional(),
  review_count: z.number().int().min(1).max(4).nullable().optional(),
  reviewer_group_type: z
    .enum(['all_reviewers', 'all_admins', 'named_users'])
    .nullable()
    .optional(),
  named_user_ids: z.array(z.string().min(1)).nullable().optional(),
  priority: z.enum(['Low', 'Normal', 'High', 'Urgent']).nullable().optional(),
  decline_reason: z.string().max(1000).nullable().optional(),
});

const reorderSchema = z.object({
  rule_ids: z.array(z.string().min(1)).min(1),
});

function parseJsonField<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

export function rowToRuleRecord(row: RowDataPacket): ReviewRuleRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    sort_order: Number(row.sort_order),
    enabled: Boolean(row.enabled),
    combine_operator: row.combine_operator as 'AND' | 'OR',
    conditions: parseJsonField<RuleCondition[]>(row.conditions_json, []),
    outcome_type: row.outcome_type as 'review' | 'decline',
    review_count: row.review_count !== null && row.review_count !== undefined ? Number(row.review_count) : null,
    reviewer_group_type: (row.reviewer_group_type ?? null) as ReviewRuleRecord['reviewer_group_type'],
    named_user_ids: parseJsonField<string[] | null>(row.named_user_ids_json, null),
    priority: (row.priority ?? null) as ReviewRuleRecord['priority'],
    decline_reason: row.decline_reason ? String(row.decline_reason) : null,
  };
}

export function createRulesRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('review_rules', {}, {
        orderBy: 'sort_order ASC',
      });
      res.status(200).json({ rules: rows.map(rowToRuleRecord) });
    })
  );

  router.post(
    '/',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const parsed = ruleSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      const id = newId();
      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findMany<RowDataPacket>('review_rules', {}, {
          orderBy: 'sort_order ASC',
        });
        const maxOrder = existing.reduce((max, r) => Math.max(max, Number(r.sort_order)), 0);

        await tx.insert('review_rules', {
          id,
          name: parsed.name.trim(),
          sort_order: maxOrder + 1,
          enabled: parsed.enabled ? 1 : 0,
          combine_operator: parsed.combine_operator,
          conditions_json: JSON.stringify(parsed.conditions),
          outcome_type: parsed.outcome_type,
          review_count: parsed.outcome_type === 'review' ? (parsed.review_count ?? 2) : null,
          reviewer_group_type:
            parsed.outcome_type === 'review' ? (parsed.reviewer_group_type ?? 'all_reviewers') : null,
          named_user_ids_json:
            parsed.outcome_type === 'review' && parsed.reviewer_group_type === 'named_users'
              ? JSON.stringify(parsed.named_user_ids ?? [])
              : null,
          priority: parsed.outcome_type === 'review' ? (parsed.priority ?? 'Normal') : null,
          decline_reason: parsed.outcome_type === 'decline' ? (parsed.decline_reason ?? null) : null,
        });

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'review_rule',
          entityId: id,
          action: 'rule.created',
          before: null,
          after: parsed as unknown as Record<string, unknown>,
        });
      });

      const created = await tenantDb.findOne<RowDataPacket>('review_rules', { id });
      res.status(201).json({ rule: created ? rowToRuleRecord(created) : null });
    })
  );

  router.post(
    '/reorder',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const parsed = reorderSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findMany<RowDataPacket>('review_rules', {}, {
          orderBy: 'sort_order ASC',
        });
        const existingIds = new Set(existing.map((r) => String(r.id)));
        for (const id of parsed.rule_ids) {
          if (!existingIds.has(id)) {
            throw new ValidationError(`Unknown rule id in reorder list: ${id}`);
          }
        }
        if (parsed.rule_ids.length !== existing.length) {
          throw new ValidationError('rule_ids must contain all rules in the organisation');
        }

        for (let i = 0; i < parsed.rule_ids.length; i++) {
          await tx.updateById('review_rules', parsed.rule_ids[i]!, {
            sort_order: i + 1,
          });
        }

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'review_rule',
          entityId: tx.orgId,
          action: 'rule.reordered',
          before: { order: existing.map((r) => String(r.id)) },
          after: { order: parsed.rule_ids },
        });
      });

      const updated = await tenantDb.findMany<RowDataPacket>('review_rules', {}, {
        orderBy: 'sort_order ASC',
      });
      res.status(200).json({ rules: updated.map(rowToRuleRecord) });
    })
  );

  router.patch(
    '/:id',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const parsed = updateRuleSchema.parse(req.body);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findOne<RowDataPacket>('review_rules', { id });
        if (!existing) {
          throw new NotFoundError('Rule not found');
        }

        const updates: Record<string, unknown> = {};
        if (parsed.name !== undefined) updates.name = parsed.name.trim();
        if (parsed.enabled !== undefined) updates.enabled = parsed.enabled ? 1 : 0;
        if (parsed.combine_operator !== undefined) updates.combine_operator = parsed.combine_operator;
        if (parsed.conditions !== undefined) updates.conditions_json = JSON.stringify(parsed.conditions);
        if (parsed.outcome_type !== undefined) updates.outcome_type = parsed.outcome_type;
        if (parsed.review_count !== undefined) updates.review_count = parsed.review_count;
        if (parsed.reviewer_group_type !== undefined) {
          updates.reviewer_group_type = parsed.reviewer_group_type;
        }
        if (parsed.named_user_ids !== undefined) {
          updates.named_user_ids_json = parsed.named_user_ids
            ? JSON.stringify(parsed.named_user_ids)
            : null;
        }
        if (parsed.priority !== undefined) updates.priority = parsed.priority;
        if (parsed.decline_reason !== undefined) updates.decline_reason = parsed.decline_reason;

        await tx.updateById('review_rules', id, updates);

        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'review_rule',
          entityId: id,
          action: 'rule.updated',
          before: rowToRuleRecord(existing) as unknown as Record<string, unknown>,
          after: updates,
        });
      });

      const updated = await tenantDb.findOne<RowDataPacket>('review_rules', { id });
      res.status(200).json({ rule: updated ? rowToRuleRecord(updated) : null });
    })
  );

  router.delete(
    '/:id',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await tx.findOne<RowDataPacket>('review_rules', { id });
        if (!existing) {
          throw new NotFoundError('Rule not found');
        }
        await tx.deleteById('review_rules', id);
        await recordAudit(tx, {
          actorUserId: req.authUser!.id,
          entityType: 'review_rule',
          entityId: id,
          action: 'rule.deleted',
          before: rowToRuleRecord(existing) as unknown as Record<string, unknown>,
          after: null,
        });
      });

      res.status(200).json({ ok: true });
    })
  );

  return router;
}
