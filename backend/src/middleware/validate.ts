import type { NextFunction, Request, Response } from 'express';
import type { z, ZodTypeAny } from 'zod';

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

export function getValidatedBody<T>(req: Request): T {
  return (req.validatedBody ?? req.body) as T;
}

export function getValidatedQuery<T>(req: Request): T {
  return (req.validatedQuery ?? req.query) as T;
}
