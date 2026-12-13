import { Router } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { z } from 'zod';
import { type DbExecutor } from '../db.js';
import {
  createAuthMiddleware,
  hashPassword,
  isValidTimezone,
  requireRole,
} from '../middleware/auth.js';
import { asyncHandler, ConflictError, NotFoundError } from '../middleware/errors.js';
import { requireTenant } from '../middleware/tenant.js';
import { newId } from '../utils/id.js';

const createUserSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(255),
  role: z.enum(['Officer', 'Reviewer', 'Admin']),
  timezone: z.string().refine(isValidTimezone, 'Invalid IANA timezone').default('Europe/London'),
});

const updateUserSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  role: z.enum(['Officer', 'Reviewer', 'Admin']).optional(),
  timezone: z.string().refine(isValidTimezone, 'Invalid IANA timezone').optional(),
  active: z.boolean().optional(),
});

export function createUsersRouter(dbExecutor: DbExecutor): Router {
  const router = Router();
  const requireAuth = createAuthMiddleware(dbExecutor);

  router.use(requireAuth, requireTenant);

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;
      const where: Record<string, unknown> = {};
      if (roleFilter && ['Officer', 'Reviewer', 'Admin'].includes(roleFilter)) {
        where.role = roleFilter;
      }

      const users = await req.tenantDb!.findMany<RowDataPacket>('users', where, {
        columns: ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active', 'created_at'],
        orderBy: 'name ASC',
      });
      res.status(200).json({ users });
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const user = await req.tenantDb!.findOne<RowDataPacket>(
        'users',
        { id: req.params.id },
        ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active', 'created_at']
      );
      if (!user) {
        throw new NotFoundError('User not found');
      }
      res.status(200).json({ user });
    })
  );

  router.post(
    '/',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const parsed = createUserSchema.parse(req.body);
      const email = parsed.email.trim().toLowerCase();

      const [existing] = await dbExecutor.execute<RowDataPacket[]>(
        'SELECT id FROM users WHERE email = ? LIMIT 1',
        [email]
      );
      if (existing.length > 0) {
        throw new ConflictError('A user with this email already exists');
      }

      const id = newId();
      const passwordHash = await hashPassword(parsed.password);
      await req.tenantDb!.insert('users', {
        id,
        email,
        password_hash: passwordHash,
        name: parsed.name.trim(),
        role: parsed.role,
        timezone: parsed.timezone,
        active: 1,
      });

      const created = await req.tenantDb!.findOne<RowDataPacket>(
        'users',
        { id },
        ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active', 'created_at']
      );
      res.status(201).json({ user: created });
    })
  );

  router.patch(
    '/:id',
    requireRole('Admin'),
    asyncHandler(async (req, res) => {
      const userId = String(req.params.id);
      const parsed = updateUserSchema.parse(req.body);
      const updates: Record<string, unknown> = {};
      if (parsed.name !== undefined) updates.name = parsed.name.trim();
      if (parsed.role !== undefined) updates.role = parsed.role;
      if (parsed.timezone !== undefined) updates.timezone = parsed.timezone;
      if (parsed.active !== undefined) updates.active = parsed.active ? 1 : 0;

      const affected = await req.tenantDb!.updateById('users', userId, updates);
      if (affected === 0) {
        const exists = await req.tenantDb!.findOne<RowDataPacket>('users', { id: userId }, ['id']);
        if (!exists) throw new NotFoundError('User not found');
      }

      const updated = await req.tenantDb!.findOne<RowDataPacket>(
        'users',
        { id: userId },
        ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active', 'created_at']
      );
      res.status(200).json({ user: updated });
    })
  );

  return router;
}
