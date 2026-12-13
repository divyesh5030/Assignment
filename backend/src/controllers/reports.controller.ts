import type { Request, Response } from 'express';
import { getValidatedQuery } from '../middleware/validate.js';
import {
  queryBudgetUse,
  queryDecisionTimes,
  queryPendingReviews,
  queryRoundRanking,
} from '../services/reporting.js';
import type { ReportFilterQuery } from '../validators/reports.validator.js';

/**
 * Controller for Admin analytics and operational reports.
 */
export function createReportsController() {
  return {
    roundRanking: async (req: Request, res: Response): Promise<void> => {
      const query = getValidatedQuery<ReportFilterQuery>(req);
      const ranking = await queryRoundRanking(req.tenantDb!, query);
      res.status(200).json({ ranking });
    },

    budgetUse: async (req: Request, res: Response): Promise<void> => {
      const query = getValidatedQuery<ReportFilterQuery>(req);
      const rounds = await queryBudgetUse(req.tenantDb!, query);
      res.status(200).json({ rounds });
    },

    decisionTimes: async (req: Request, res: Response): Promise<void> => {
      const query = getValidatedQuery<ReportFilterQuery>(req);
      const stats = await queryDecisionTimes(req.tenantDb!, query);
      res.status(200).json(stats);
    },

    pendingReviews: async (req: Request, res: Response): Promise<void> => {
      const query = getValidatedQuery<ReportFilterQuery>(req);
      const summary = await queryPendingReviews(req.tenantDb!, query);
      res.status(200).json(summary);
    },
  };
}
