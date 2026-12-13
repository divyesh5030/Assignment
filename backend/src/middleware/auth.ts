import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { getConfig } from '../config.js';
import type { DbExecutor } from '../db.js';
import { TenantDb } from '../db.js';
import { ForbiddenError, UnauthorizedError } from './errors.js';

export type UserRole = 'Officer' | 'Reviewer' | 'Admin';

export interface AuthUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: UserRole;
  timezone: string;
}

export interface JwtPayload {
  sub: string;
  orgId: string;
  role: UserRole;
  email: string;
}

export const AUTH_COOKIE_NAME = 'heron_token';

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function signUserToken(user: AuthUser): string {
  const cfg = getConfig();
  const payload: JwtPayload = {
    sub: user.id,
    orgId: user.orgId,
    role: user.role,
    email: user.email,
  };
  return jwt.sign(payload, cfg.JWT_SECRET, { expiresIn: '24h' });
}

export function verifyUserToken(token: string): JwtPayload {
  const cfg = getConfig();
  const decoded = jwt.verify(token, cfg.JWT_SECRET);
  if (typeof decoded !== 'object' || decoded === null || !decoded.sub || !decoded.orgId) {
    throw new UnauthorizedError('Invalid token payload');
  }
  return decoded as JwtPayload;
}

export function extractBearerOrCookieToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

export function createAuthMiddleware(dbExecutor: DbExecutor) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerOrCookieToken(req);
      if (!token) {
        throw new UnauthorizedError('Authentication required');
      }
      let payload: JwtPayload;
      try {
        payload = verifyUserToken(token);
      } catch {
        throw new UnauthorizedError('Invalid or expired authentication token');
      }

      const tenantDb = new TenantDb(dbExecutor, payload.orgId);
      const userRow = await tenantDb.findOne<{
        id: string;
        org_id: string;
        email: string;
        name: string;
        role: UserRole;
        timezone: string;
        active: number;
      }>('users', { id: payload.sub }, ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active']);

      if (!userRow || !userRow.active) {
        throw new UnauthorizedError('User account not found or inactive');
      }

      req.authUser = {
        id: userRow.id,
        orgId: userRow.org_id,
        email: userRow.email,
        name: userRow.name,
        role: userRow.role,
        timezone: userRow.timezone,
      };
      req.tenantDb = tenantDb;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      next(new UnauthorizedError());
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      next(new ForbiddenError(`Requires one of roles: ${roles.join(', ')}`));
      return;
    }
    next();
  };
}
