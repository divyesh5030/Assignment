import { Decimal } from 'decimal.js';
import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import type { DbExecutor } from '../db.js';
import { createAuthMiddleware, requireRole } from '../middleware/auth.js';
import { asyncHandler, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { formatScoreHundredths } from '../services/scoring.js';

const reportFilterSchema = z.object({
  round_id: z.string().min(1).optional(),
  date_from: z.string().optional(),
  date_to: z.string().optional(),
});

function parseDateBoundary(raw: string | undefined, endOfDay: boolean): Date | undefined {
  if (!raw) return undefined;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? `${raw}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`
    : raw;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError(`Invalid date parameter: ${raw}`);
  }
  return d;
}

export interface RankableApplication {
  id: string;
  final_score_hundredths: number;
  [key: string]: unknown;
}

/**
 * Assigns standard competition ranks (1, 2, 2, 4) so equal scores share a rank.
 */
export function assignSharedRanks<T extends RankableApplication>(
  rows: T[]
): Array<T & { rank: number; final_score: string | null }> {
  const sorted = [...rows].sort(
    (a, b) => Number(b.final_score_hundredths) - Number(a.final_score_hundredths)
  );
  let prevScore: number | null = null;
  let currentRank = 0;

  return sorted.map((row, idx) => {
    const score = Number(row.final_score_hundredths);
    if (prevScore === null || score !== prevScore) {
      currentRank = idx + 1;
      prevScore = score;
    }
    return {
      ...row,
      rank: currentRank,
      final_score: formatScoreHundredths(score),
    };
  });
}

export function createReportsRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant, requireRole('Admin'));

  router.get(
    '/round-ranking',
    asyncHandler(async (req, res) => {
      const parsed = reportFilterSchema.parse(req.query);
      const dateFrom = parseDateBoundary(parsed.date_from, false);
      const dateTo = parseDateBoundary(parsed.date_to, true);
      const tenantDb = req.tenantDb!;

      const clauses: string[] = [
        'a.org_id = ?',
        'a.final_score_hundredths IS NOT NULL',
        "a.state IN ('Scored', 'Awarded', 'Disbursed')",
      ];
      const params: unknown[] = [tenantDb.orgId];

      if (parsed.round_id) {
        clauses.push('a.round_id = ?');
        params.push(parsed.round_id);
      }
      if (dateFrom) {
        clauses.push('a.received_at >= ?');
        params.push(dateFrom);
      }
      if (dateTo) {
        clauses.push('a.received_at <= ?');
        params.push(dateTo);
      }

      const rows = await tenantDb.query<RowDataPacket[]>(
        `SELECT
           a.id,
           a.round_id,
           fr.name AS round_name,
           a.applicant_id,
           ap.name AS applicant_name,
           a.state,
           a.programme,
           a.amount_requested_minor,
           a.amount_currency,
           a.final_score_hundredths,
           a.received_at,
           (SELECT COUNT(*) FROM reviews r
            WHERE r.org_id = a.org_id AND r.application_id = a.id AND r.status = 'submitted') AS review_count
         FROM applications a
         LEFT JOIN funding_rounds fr ON fr.id = a.round_id AND fr.org_id = a.org_id
         LEFT JOIN applicants ap ON ap.id = a.applicant_id AND ap.org_id = a.org_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY a.final_score_hundredths DESC, a.id ASC
         LIMIT 1000`,
        params
      );

      const ranked = assignSharedRanks(
        rows.map((r) => ({
          ...r,
          id: String(r.id),
          final_score_hundredths: Number(r.final_score_hundredths),
          review_count: Number(r.review_count ?? 0),
        }))
      );

      res.status(200).json({ ranking: ranked });
    })
  );

  router.get(
    '/budget-use',
    asyncHandler(async (req, res) => {
      const parsed = reportFilterSchema.parse(req.query);
      const dateFrom = parseDateBoundary(parsed.date_from, false);
      const dateTo = parseDateBoundary(parsed.date_to, true);
      const tenantDb = req.tenantDb!;

      const roundRows = await tenantDb.findMany<RowDataPacket>(
        'funding_rounds',
        parsed.round_id ? { id: parsed.round_id } : {},
        { orderBy: 'closing_at_utc DESC' }
      );

      const appClauses: string[] = [
        'org_id = ?',
        "state IN ('Awarded', 'Disbursed')",
      ];
      const appParams: unknown[] = [tenantDb.orgId];

      if (parsed.round_id) {
        appClauses.push('round_id = ?');
        appParams.push(parsed.round_id);
      }
      if (dateFrom) {
        appClauses.push('received_at >= ?');
        appParams.push(dateFrom);
      }
      if (dateTo) {
        appClauses.push('received_at <= ?');
        appParams.push(dateTo);
      }

      const aggRows = await tenantDb.query<RowDataPacket[]>(
        `SELECT
           round_id,
           COALESCE(programme, 'Other') AS programme,
           state,
           COALESCE(SUM(awarded_amount_minor), 0) AS total_minor,
           COUNT(*) AS app_count
         FROM applications
         WHERE ${appClauses.join(' AND ')}
         GROUP BY round_id, COALESCE(programme, 'Other'), state`,
        appParams
      );

      const rounds = roundRows.map((round) => {
        const rid = String(round.id);
        const byProgrammeMap = new Map<
          string,
          { programme: string; awarded_minor: number; disbursed_minor: number; total_committed_minor: number }
        >();
        let awardedOnlyTotal = 0;
        let disbursedTotal = 0;

        for (const row of aggRows) {
          if (String(row.round_id) !== rid) continue;
          const prog = String(row.programme);
          const amt = Number(row.total_minor ?? 0);
          const entry = byProgrammeMap.get(prog) ?? {
            programme: prog,
            awarded_minor: 0,
            disbursed_minor: 0,
            total_committed_minor: 0,
          };
          if (row.state === 'Awarded') {
            entry.awarded_minor += amt;
            awardedOnlyTotal += amt;
          } else if (row.state === 'Disbursed') {
            entry.disbursed_minor += amt;
            disbursedTotal += amt;
          }
          entry.total_committed_minor = entry.awarded_minor + entry.disbursed_minor;
          byProgrammeMap.set(prog, entry);
        }

        const budgetMinor = Number(round.budget_minor);
        const committedMinor = awardedOnlyTotal + disbursedTotal;

        return {
          round_id: rid,
          round_name: round.name,
          currency: round.currency,
          budget_minor: budgetMinor,
          awarded_minor: awardedOnlyTotal,
          disbursed_minor: disbursedTotal,
          committed_minor: committedMinor,
          remaining_minor: Math.max(0, budgetMinor - committedMinor),
          by_programme: [...byProgrammeMap.values()],
        };
      });

      res.status(200).json({ rounds });
    })
  );

  router.get(
    '/decision-times',
    asyncHandler(async (req, res) => {
      const parsed = reportFilterSchema.parse(req.query);
      const dateFrom = parseDateBoundary(parsed.date_from, false);
      const dateTo = parseDateBoundary(parsed.date_to, true);
      const tenantDb = req.tenantDb!;

      const clauses: string[] = ['org_id = ?', 'decided_at IS NOT NULL'];
      const params: unknown[] = [tenantDb.orgId];

      if (parsed.round_id) {
        clauses.push('round_id = ?');
        params.push(parsed.round_id);
      }
      if (dateFrom) {
        clauses.push('received_at >= ?');
        params.push(dateFrom);
      }
      if (dateTo) {
        clauses.push('received_at <= ?');
        params.push(dateTo);
      }

      const rows = await tenantDb.query<RowDataPacket[]>(
        `SELECT
           COUNT(*) AS decided_count,
           AVG(TIMESTAMPDIFF(SECOND, received_at, decided_at)) AS avg_seconds,
           MIN(TIMESTAMPDIFF(SECOND, received_at, decided_at)) AS min_seconds,
           MAX(TIMESTAMPDIFF(SECOND, received_at, decided_at)) AS max_seconds
         FROM applications
         WHERE ${clauses.join(' AND ')}`,
        params
      );

      const stats = rows[0] ?? {};
      const avgDays =
        stats.avg_seconds !== null && stats.avg_seconds !== undefined
          ? new Decimal(String(stats.avg_seconds))
              .div(86400)
              .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
              .toNumber()
          : null;

      res.status(200).json({
        decided_count: Number(stats.decided_count ?? 0),
        average_days_to_decision: avgDays,
      });
    })
  );

  router.get(
    '/pending-reviews',
    asyncHandler(async (req, res) => {
      const parsed = reportFilterSchema.parse(req.query);
      const dateFrom = parseDateBoundary(parsed.date_from, false);
      const dateTo = parseDateBoundary(parsed.date_to, true);
      const tenantDb = req.tenantDb!;

      const subClauses: string[] = ["r.org_id = ?", "r.status = 'claimed'"];
      const subParams: unknown[] = [tenantDb.orgId];

      if (parsed.round_id) {
        subClauses.push('a.round_id = ?');
        subParams.push(parsed.round_id);
      }
      if (dateFrom) {
        subClauses.push('a.received_at >= ?');
        subParams.push(dateFrom);
      }
      if (dateTo) {
        subClauses.push('a.received_at <= ?');
        subParams.push(dateTo);
      }

      const byReviewer = await tenantDb.query<RowDataPacket[]>(
        `SELECT
           u.id AS reviewer_id,
           u.name AS reviewer_name,
           u.email AS reviewer_email,
           u.role AS reviewer_role,
           COUNT(pr.review_id) AS pending_count
         FROM users u
         LEFT JOIN (
           SELECT r.id AS review_id, r.reviewer_id
           FROM reviews r
           JOIN applications a ON a.id = r.application_id AND a.org_id = r.org_id
           WHERE ${subClauses.join(' AND ')}
         ) pr ON pr.reviewer_id = u.id
         WHERE u.org_id = ? AND u.active = 1
         GROUP BY u.id, u.name, u.email, u.role
         HAVING pending_count > 0 OR u.role = 'Reviewer'
         ORDER BY pending_count DESC, u.name ASC`,
        [...subParams, tenantDb.orgId]
      );

      const openWhere = subClauses.map((c) => c.replace("r.status = 'claimed'", "r.status = 'open'"));
      const openRows = await tenantDb.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS open_unclaimed
         FROM reviews r
         JOIN applications a ON a.id = r.application_id AND a.org_id = r.org_id
         WHERE ${openWhere.join(' AND ')} AND a.state = 'In review'`,
        subParams
      );

      res.status(200).json({
        by_reviewer: byReviewer.map((r) => ({
          ...r,
          pending_count: Number(r.pending_count ?? 0),
        })),
        open_unclaimed_places: Number(openRows[0]?.open_unclaimed ?? 0),
      });
    })
  );

  return router;
}
