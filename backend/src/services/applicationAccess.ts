import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';
import { ForbiddenError } from '../middleware/errors.js';
import { findTenantRowOrThrow } from '../utils/dbHelpers.js';
import { hasApplicantConflict } from './reviewAssign.js';

/**
 * Fetches an application in the caller's tenant and blocks Reviewers who have a declared conflict of interest.
 */
export async function getAccessibleApplicationOrThrow(
  tenantDb: TenantDb,
  applicationId: string,
  authUser: AuthUser,
  columns?: string[]
): Promise<RowDataPacket> {
  const appRow = await findTenantRowOrThrow(
    tenantDb,
    'applications',
    { id: applicationId },
    'Application',
    columns
  );

  if (
    authUser.role === 'Reviewer' &&
    (await hasApplicantConflict(tenantDb, authUser.id, (appRow.applicant_id as string | null) ?? null))
  ) {
    throw new ForbiddenError('Access denied due to declared conflict of interest');
  }

  return appRow;
}

/**
 * Verifies an Officer is allowed to act on an application (Admins bypass assignment ownership).
 */
export function assertOfficerCanProcessApplication(
  appRow: RowDataPacket,
  authUser: AuthUser,
  actionDescription: string
): void {
  if (
    authUser.role === 'Officer' &&
    appRow.assigned_officer_id &&
    appRow.assigned_officer_id !== authUser.id
  ) {
    throw new ForbiddenError(`Only the assigned Officer or an Admin can ${actionDescription}`);
  }
}
