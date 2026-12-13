import type { NextFunction, Request, Response } from 'express';
import type { z, ZodTypeAny } from 'zod';

/**
 * Validates and normalizes request JSON body against a Zod schema before executing route controllers.
 */
export function validateBody<S extends ZodTypeAny>(schema: S) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const parsed = schema.parse(req.body ?? {}) as z.infer<S>;
      req.body = parsed;
      req.validatedBody = parsed;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Validates and coerces request query parameters against a Zod schema.
 */
export function validateQuery<S extends ZodTypeAny>(schema: S) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      const parsed = schema.parse(req.query ?? {}) as z.infer<S>;
      req.validatedQuery = parsed;
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Reads the Zod-validated body produced by validateBody middleware.
 */
export function getValidatedBody<T>(req: Request): T {
  return (req.validatedBody ?? req.body) as T;
}

/**
 * Reads the Zod-validated query object produced by validateQuery middleware.
 */
export function getValidatedQuery<T>(req: Request): T {
  return (req.validatedQuery ?? req.query) as T;
}
