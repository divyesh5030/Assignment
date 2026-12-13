import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import type { DbExecutor } from '../db.js';
import { hashPassword } from '../middleware/auth.js';
import { ConflictError, NotFoundError } from '../middleware/errors.js';
import { getValidatedBody } from '../middleware/validate.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { newId } from '../utils/id.js';
import { USER_ROLES } from '../validators/common.js';
import type { CreateUserInput, UpdateUserInput } from '../validators/users.validator.js';

const PUBLIC_USER_COLUMNS = ['id', 'org_id', 'email', 'name', 'role', 'timezone', 'active', 'created_at'];

/**
 * Controller for tenant user directory and Admin user management endpoints.
 */
export function createUsersController(dbExecutor: DbExecutor) {
  return {
    list: async (req: Request, res: Response): Promise<void> => {
      const roleFilter = typeof req.query.role === 'string' ? req.query.role : undefined;
      const where: Record<string, unknown> = {};
      if (roleFilter && (USER_ROLES as readonly string[]).includes(roleFilter)) {
        where.role = roleFilter;
      }

      const users = await req.tenantDb!.findMany<RowDataPacket>('users', where, {
        columns: PUBLIC_USER_COLUMNS,
        orderBy: 'name ASC',
      });
      res.status(200).json({ users });
    },

    getById: async (req: Request, res: Response): Promise<void> => {
      const user = await findTenantRowOrThrow(
        req.tenantDb!,
        'users',
        { id: String(req.params.id) },
        'User',
        PUBLIC_USER_COLUMNS
      );
      res.status(200).json({ user });
    },

    create: async (req: Request, res: Response): Promise<void> => {
      const parsed = getValidatedBody<CreateUserInput>(req);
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
        PUBLIC_USER_COLUMNS
      );
      res.status(201).json({ user: created });
    },

    update: async (req: Request, res: Response): Promise<void> => {
      const userId = String(req.params.id);
      const parsed = getValidatedBody<UpdateUserInput>(req);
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
        PUBLIC_USER_COLUMNS
      );
      res.status(200).json({ user: updated });
    },
  };
}
