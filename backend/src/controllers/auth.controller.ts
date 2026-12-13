import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { getConfig } from '../config.js';
import type { DbExecutor } from '../db.js';
import {
  AUTH_COOKIE_NAME,
  signUserToken,
  verifyPassword,
  type UserRole,
} from '../middleware/auth.js';
import { UnauthorizedError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import type { LoginInput, UpdateMeInput } from '../validators/auth.validator.js';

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

/**
 * Controller for authentication sessions and current-user profile endpoints.
 */
export function createAuthController(dbExecutor: DbExecutor) {
  return {
    login: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<LoginInput>(req);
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
    },

    logout: (_req: Request, res: Response): void => {
      res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
      res.status(200).json({ ok: true });
    },

    me: async (req: Request, res: Response): Promise<void> => {
      const tenantDb = req.tenantDb!;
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
    },

    updateMe: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<UpdateMeInput>(req);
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
    },
  };
}
