import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { ValidationError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import { recordAudit } from '../services/audit.js';
import { rowToRuleRecord } from '../services/rulesEngine.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import type {
  CreateRuleInput,
  ReorderRulesInput,
  UpdateRuleInput,
} from '../validators/rules.validator.js';

/**
 * Controller for CRUD and ordering of automated review routing rules.
 */
export function createRulesController() {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const rows = await req.tenantDb!.findMany<RowDataPacket>('review_rules', {}, {
        orderBy: 'sort_order ASC',
      });
      res.status(200).json({ rules: rows.map(rowToRuleRecord) });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateRuleInput>(req);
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
    },

    reorder: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<ReorderRulesInput>(req);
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
          await tx.updateById('review_rules', parsed.rule_ids[i]!, { sort_order: i + 1 });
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
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const parsed = getValidatedBody<UpdateRuleInput>(req);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await findTenantRowOrThrow(tx, 'review_rules', { id }, 'Rule');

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
    },

    remove: async (req: Request, res: Response): Promise<void> => {
      const id = String(req.params.id);
      const tenantDb = req.tenantDb!;

      await tenantDb.transaction(async (tx) => {
        const existing = await findTenantRowOrThrow(tx, 'review_rules', { id }, 'Rule');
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
    },
  };
}
