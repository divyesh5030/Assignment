import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { getConfig } from '../config.js';
import { type DbExecutor, TenantDb } from '../db.js';
import {
  AUTH_COOKIE_NAME,
  createAuthMiddleware,
  isValidTimezone,
  signUserToken,
  verifyPassword,
  type UserRole,
} from '../middleware/auth.js';
import { asyncHandler, UnauthorizedError, ValidationError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const updateMeSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  timezone: z
    .string()
    .refine(isValidTimezone, 'Invalid IANA timezone')
    .optional(),
});

interface UserRow extends RowDataPacket {
  id: string;
  org_id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  timezone: string;
  active: number;
}

export function createAuthRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const parsed = loginSchema.parse(req.body);
      const email = parsed.email.trim().toLowerCase();

      // Lookup by unique email (first-hop auth resolves the caller's org_id)
      const [rows] = await dbExecutor.execute<UserRow[]>(
        'SELECT id, org_id, email, password_hash, name, role, timezone, active FROM users WHERE email = ? LIMIT 1',
        [email]
      );
      const user = rows[0];
      if (!user || !user.active) {
        throw new UnauthorizedError('Invalid email or password');
      }

      const valid = await verifyPassword(parsed.password, user.password_hash);
      if (!valid) {
        throw new UnauthorizedError('Invalid email or password');
      }

      const authUser = {
        id: user.id,
        orgId: user.org_id,
        email: user.email,
        name: user.name,
        role: user.role,
        timezone: user.timezone,
      };
      const token = signUserToken(authUser);
      const cfg = getConfig();

      res.cookie(AUTH_COOKIE_NAME, token, {
        httpOnly: true,
        sameSite: 'lax',
        secure: cfg.NODE_ENV === 'production' && req.protocol === 'https',
        maxAge: 24 * 60 * 60 * 1000,
        path: '/',
      });

      res.status(200).json({ token, user: authUser });
    })
  );

  router.post('/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.status(200).json({ ok: true });
  });

  router.get(
    '/me',
    requireAuth,
    requireTenant,
    asyncHandler(async (req, res) => {
      const tenantDb = req.tenantDb as TenantDb;
      const user = req.authUser!;

      const [orgRows] = await dbExecutor.execute<RowDataPacket[]>(
        'SELECT id, name FROM organisations WHERE id = ? LIMIT 1',
        [user.orgId]
      );
      const settings = await tenantDb.findOne<RowDataPacket>('org_settings', {});

      res.status(200).json({
        user,
        organisation: orgRows[0] ?? { id: user.orgId, name: 'Unknown' },
        orgSettings: settings ?? null,
      });
    })
  );

  router.patch(
    '/me',
    requireAuth,
    requireTenant,
    asyncHandler(async (req, res) => {
      const parsed = updateMeSchema.parse(req.body);
      if (!parsed.name && !parsed.timezone) {
        throw new ValidationError('Provide at least one field to update');
      }

      const tenantDb = req.tenantDb!;
      const updates: Record<string, unknown> = {};
      if (parsed.name !== undefined) updates.name = parsed.name.trim();
      if (parsed.timezone !== undefined) updates.timezone = parsed.timezone;

      await tenantDb.updateById('users', req.authUser!.id, updates);

      const updated = await tenantDb.findOne<RowDataPacket>(
        'users',
        { id: req.authUser!.id },
        ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active']
      );

      res.status(200).json({
        user: updated
          ? {
              id: updated.id,
              orgId: updated.org_id,
              email: updated.email,
              name: updated.name,
              role: updated.role,
              timezone: updated.timezone,
            }
          : req.authUser,
      });
    })
  );

  return router;
}
