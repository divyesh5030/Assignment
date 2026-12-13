import type { RowDataPacket } from 'mysql2/promise';
import type { TenantDb } from '../db.js';
import type { AuthUser } from '../middleware/auth.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../middleware/errors.js';
import { newId } from '../utils/id.js';
import { recordAudit } from './audit.js';
import { buildReviewPlaceRow } from './budget.js';
import type { JobEnqueuer } from './notifications.js';
import type { RealtimePublisher } from './realtime.js';
import type { ReviewPriority, ReviewerGroupType } from './rulesEngine.js';
import {
  computeFinalScoreHundredths,
  computeReviewScoreHundredths,
} from './scoring.js';
import { transitionApplicationState } from './workflow.js';

function parseUserIdList(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function isUserInEligibleGroup(
  user: { id: string; role: string },
  groupType: ReviewerGroupType,
  eligibleUserIds: string[]
): boolean {
  if (groupType === 'all_reviewers') return user.role === 'Reviewer';
  if (groupType === 'all_admins') return user.role === 'Admin';
  if (groupType === 'named_users') return eligibleUserIds.includes(user.id);
  return false;
}

export async function hasApplicantConflict(
  tx: TenantDb,
  userId: string,
  applicantId: string | null | undefined
): Promise<boolean> {
  if (!applicantId) return false;
  const conflict = await tx.findOne<RowDataPacket>('conflicts_of_interest', {
    user_id: userId,
    applicant_id: applicantId,
  });
  return Boolean(conflict);
}

export async function notifyReviewGroup(
  tx: TenantDb,
  enqueuer: JobEnqueuer,
  params: {
    applicationId: string;
    applicantId: string | null;
    sentByUserId: string;
    groupType: ReviewerGroupType;
    namedUserIds: string[];
    priority: ReviewPriority;
    reviewCount: number;
  }
): Promise<void> {
  const allUsers = await tx.findMany<RowDataPacket>('users', { active: 1 }, {
    columns: ['id', 'email', 'name', 'role'],
  });

  const conflictedRows = params.applicantId
    ? await tx.findMany<RowDataPacket>('conflicts_of_interest', {
        applicant_id: params.applicantId,
      })
    : [];
  const conflictedUserIds = new Set(conflictedRows.map((c) => String(c.user_id)));

  const recipients = allUsers
    .filter((u) => {
      const uid = String(u.id);
      if (uid === params.sentByUserId) return false;
      if (conflictedUserIds.has(uid)) return false;
      return isUserInEligibleGroup(
        { id: uid, role: String(u.role) },
        params.groupType,
        params.namedUserIds
      );
    })
    .map((u) => String(u.email));

  if (recipients.length === 0) return;

  await enqueuer.enqueueEmail({
    to: recipients,
    subject: `[Heron Grants] Review needed (${params.priority} priority)`,
    text: `An application (${params.applicationId}) requires ${params.reviewCount} review(s) at ${params.priority} priority.\n\nLog in to claim an open review place.`,
  });
}

export async function claimReviewPlace(params: {
  tx: TenantDb;
  realtime: RealtimePublisher;
  applicationId: string;
  user: AuthUser;
}): Promise<RowDataPacket> {
  const { tx, applicationId, user } = params;

  const appRow = await tx.findOne<RowDataPacket>('applications', { id: applicationId });
  if (!appRow) {
    throw new NotFoundError('Application not found');
  }
  if (appRow.state !== 'In review') {
    throw new ValidationError(`Application is in state "${appRow.state}", not "In review"`);
  }

  if (appRow.sent_to_review_by === user.id) {
    throw new ForbiddenError('Nobody can review an application they sent to review');
  }

  if (await hasApplicantConflict(tx, user.id, appRow.applicant_id as string | null)) {
    throw new ForbiddenError('Cannot review application due to declared conflict of interest');
  }

  const existingNonVoided = await tx.query<RowDataPacket[]>(
    `SELECT id FROM reviews
     WHERE org_id = ? AND application_id = ? AND reviewer_id = ? AND status IN ('claimed', 'submitted')
     LIMIT 1`,
    [tx.orgId, applicationId, user.id]
  );
  if (existingNonVoided.length > 0) {
    throw new ConflictError('You already hold or submitted a review place for this application');
  }

  const openRows = await tx.query<RowDataPacket[]>(
    `SELECT * FROM reviews
     WHERE org_id = ? AND application_id = ? AND status = 'open'
     ORDER BY place_number ASC
     LIMIT 1
     FOR UPDATE`,
    [tx.orgId, applicationId]
  );
  const place = openRows[0];
  if (!place) {
    throw new ConflictError('No open review places remain for this application');
  }

  const groupType = place.eligible_group_type as ReviewerGroupType;
  const eligibleIds = parseUserIdList(place.eligible_user_ids_json);
  if (!isUserInEligibleGroup(user, groupType, eligibleIds)) {
    throw new ForbiddenError('You are not in the eligible reviewer group for this application');
  }

  const now = new Date();
  await tx.updateById('reviews', String(place.id), {
    status: 'claimed',
    reviewer_id: user.id,
    claimed_at: now,
  });

  await recordAudit(tx, {
    actorUserId: user.id,
    entityType: 'review',
    entityId: String(place.id),
    action: 'review.claimed',
    before: { status: 'open', reviewer_id: null },
    after: { status: 'claimed', reviewer_id: user.id, application_id: applicationId },
  });

  await params.realtime.publish({
    type: 'review.claimed',
    orgId: tx.orgId,
    applicationId,
    payload: { reviewId: String(place.id), reviewerId: user.id },
  });

  return (await tx.findOne<RowDataPacket>('reviews', { id: String(place.id) }))!;
}

export async function submitReview(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  reviewId: string;
  user: AuthUser;
  impact: number;
  feasibility: number;
  valueForMoney: number;
  comments?: string | null;
}): Promise<{ review: RowDataPacket; application: RowDataPacket; scoredNow: boolean }> {
  const { tx, reviewId, user } = params;

  const review = await tx.findOne<RowDataPacket>('reviews', { id: reviewId });
  if (!review) {
    throw new NotFoundError('Review place not found');
  }
  if (review.status !== 'claimed') {
    throw new ValidationError(`Review place is "${review.status}" and cannot be submitted`);
  }
  if (review.reviewer_id !== user.id) {
    throw new ForbiddenError('You can only submit your own claimed review');
  }

  const appRow = await tx.findOne<RowDataPacket>('applications', {
    id: String(review.application_id),
  });
  if (!appRow) {
    throw new NotFoundError('Application not found');
  }
  if (appRow.state !== 'In review') {
    throw new ValidationError(`Application is in state "${appRow.state}", not "In review"`);
  }
  if (appRow.sent_to_review_by === user.id) {
    throw new ForbiddenError('Nobody can review an application they sent to review');
  }
  if (await hasApplicantConflict(tx, user.id, appRow.applicant_id as string | null)) {
    throw new ForbiddenError('Cannot submit review due to declared conflict of interest');
  }

  const weightedHundredths = computeReviewScoreHundredths({
    impact: params.impact,
    feasibility: params.feasibility,
    valueForMoney: params.valueForMoney,
  });

  const now = new Date();
  await tx.updateById('reviews', reviewId, {
    status: 'submitted',
    submitted_at: now,
    impact_score: params.impact,
    feasibility_score: params.feasibility,
    vfm_score: params.valueForMoney,
    weighted_score_hundredths: weightedHundredths,
    comments: params.comments?.trim() || null,
  });

  await recordAudit(tx, {
    actorUserId: user.id,
    entityType: 'review',
    entityId: reviewId,
    action: 'review.submitted',
    before: { status: 'claimed' },
    after: {
      status: 'submitted',
      application_id: String(appRow.id),
      impact_score: params.impact,
      feasibility_score: params.feasibility,
      vfm_score: params.valueForMoney,
      weighted_score_hundredths: weightedHundredths,
    },
  });

  const activeReviews = await tx.query<RowDataPacket[]>(
    `SELECT * FROM reviews
     WHERE org_id = ? AND application_id = ? AND status IN ('open', 'claimed', 'submitted')`,
    [tx.orgId, String(appRow.id)]
  );

  const requiredCount = Number(appRow.required_reviews ?? activeReviews.length);
  const allSubmitted =
    activeReviews.length >= requiredCount &&
    activeReviews.every((r) => r.status === 'submitted');

  let updatedApp = appRow;
  let scoredNow = false;

  if (allSubmitted) {
    const scores = activeReviews.map((r) => Number(r.weighted_score_hundredths));
    const finalScoreHundredths = computeFinalScoreHundredths(scores);

    updatedApp = await transitionApplicationState({
      tx,
      enqueuer: params.enqueuer,
      realtime: params.realtime,
      applicationId: String(appRow.id),
      toState: 'Scored',
      actorUserId: user.id,
      extraUpdates: {
        final_score_hundredths: finalScoreHundredths,
      },
      auditDetails: {
        final_score_hundredths: finalScoreHundredths,
      },
    });
    scoredNow = true;

    if (appRow.sent_to_review_by) {
      const officer = await tx.findOne<RowDataPacket>('users', {
        id: String(appRow.sent_to_review_by),
      });
      if (officer?.email) {
        await params.enqueuer.enqueueEmail({
          to: [String(officer.email)],
          subject: `[Heron Grants] Application scored (${(finalScoreHundredths / 100).toFixed(2)})`,
          text: `All required reviews have been submitted for application ${appRow.id}.\n\nFinal score: ${(finalScoreHundredths / 100).toFixed(2)} / 10.00\n\nIt is now ready for Admin decision.`,
        });
      }
    }
  } else {
    await params.realtime.publish({
      type: 'review.submitted',
      orgId: tx.orgId,
      applicationId: String(appRow.id),
      payload: { reviewId },
    });
  }

  const updatedReview = (await tx.findOne<RowDataPacket>('reviews', { id: reviewId }))!;
  return { review: updatedReview, application: updatedApp, scoredNow };
}

export async function reassignPendingReview(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  reviewId: string;
  targetUserId: string;
  actorUserId: string;
}): Promise<RowDataPacket> {
  const { tx, reviewId, targetUserId, actorUserId } = params;

  const review = await tx.findOne<RowDataPacket>('reviews', { id: reviewId });
  if (!review) {
    throw new NotFoundError('Review place not found');
  }
  if (review.status !== 'open' && review.status !== 'claimed') {
    throw new ValidationError(`Cannot reassign review in status "${review.status}"`);
  }

  const appRow = await tx.findOne<RowDataPacket>('applications', {
    id: String(review.application_id),
  });
  if (!appRow) {
    throw new NotFoundError('Application not found');
  }
  if (appRow.state !== 'In review') {
    throw new ValidationError(`Application is in state "${appRow.state}", not "In review"`);
  }

  const targetUser = await tx.findOne<RowDataPacket>('users', { id: targetUserId });
  if (!targetUser || !targetUser.active) {
    throw new NotFoundError('Target reviewer not found or inactive');
  }
  if (appRow.sent_to_review_by === targetUserId) {
    throw new ValidationError('Target user sent this application to review and cannot review it');
  }
  if (await hasApplicantConflict(tx, targetUserId, appRow.applicant_id as string | null)) {
    throw new ValidationError('Target user has a declared conflict of interest with this applicant');
  }

  const duplicate = await tx.query<RowDataPacket[]>(
    `SELECT id FROM reviews
     WHERE org_id = ? AND application_id = ? AND reviewer_id = ? AND id != ? AND status IN ('claimed', 'submitted')
     LIMIT 1`,
    [tx.orgId, String(appRow.id), targetUserId, reviewId]
  );
  if (duplicate.length > 0) {
    throw new ConflictError('Target user already holds or submitted another review for this application');
  }

  const prevReviewer = review.reviewer_id ?? null;
  await tx.updateById('reviews', reviewId, {
    status: 'claimed',
    reviewer_id: targetUserId,
    claimed_at: new Date(),
  });

  await recordAudit(tx, {
    actorUserId,
    entityType: 'review',
    entityId: reviewId,
    action: 'review.reassigned',
    before: { status: review.status, reviewer_id: prevReviewer },
    after: { status: 'claimed', reviewer_id: targetUserId, application_id: String(appRow.id) },
  });

  await params.enqueuer.enqueueEmail({
    to: [String(targetUser.email)],
    subject: `[Heron Grants] Review assigned to you`,
    text: `An Admin has assigned you to review application ${appRow.id} (priority: ${review.priority}).`,
  });

  await params.realtime.publish({
    type: 'review.reassigned',
    orgId: tx.orgId,
    applicationId: String(appRow.id),
    payload: { reviewId, reviewerId: targetUserId },
  });

  return (await tx.findOne<RowDataPacket>('reviews', { id: reviewId }))!;
}

export async function declareConflictAndVoidReviews(params: {
  tx: TenantDb;
  enqueuer: JobEnqueuer;
  realtime: RealtimePublisher;
  userId: string;
  applicantId: string;
  reason?: string | null;
  actorUserId: string;
}): Promise<{ conflict: RowDataPacket; voidedReviewIds: string[] }> {
  const { tx, userId, applicantId, actorUserId } = params;

  const applicant = await tx.findOne<RowDataPacket>('applicants', { id: applicantId });
  if (!applicant) {
    throw new NotFoundError('Applicant not found');
  }

  let conflict = await tx.findOne<RowDataPacket>('conflicts_of_interest', {
    user_id: userId,
    applicant_id: applicantId,
  });

  if (!conflict) {
    const conflictId = newId();
    await tx.insert('conflicts_of_interest', {
      id: conflictId,
      user_id: userId,
      applicant_id: applicantId,
      reason: params.reason?.trim() || null,
    });
    conflict = (await tx.findOne<RowDataPacket>('conflicts_of_interest', { id: conflictId }))!;

    await recordAudit(tx, {
      actorUserId,
      entityType: 'conflict_of_interest',
      entityId: conflictId,
      action: 'conflict.declared',
      before: null,
      after: { user_id: userId, applicant_id: applicantId, reason: params.reason?.trim() || null },
    });
  }

  // Void any claimed or submitted reviews by this user for applications of this applicant
  // that are still before Awarded / Declined / Disbursed
  const affectedRows = await tx.query<RowDataPacket[]>(
    `SELECT r.*
     FROM reviews r
     JOIN applications a ON a.id = r.application_id AND a.org_id = r.org_id
     WHERE r.org_id = ?
       AND r.reviewer_id = ?
       AND a.applicant_id = ?
       AND a.state IN ('In review', 'Scored')
       AND r.status IN ('claimed', 'submitted')`,
    [tx.orgId, userId, applicantId]
  );

  const voidedReviewIds: string[] = [];
  const now = new Date();

  for (const rev of affectedRows) {
    const revId = String(rev.id);
    const appId = String(rev.application_id);
    voidedReviewIds.push(revId);

    await tx.updateById('reviews', revId, {
      status: 'voided',
      void_reason: 'conflict_of_interest',
      voided_at: now,
    });

    await recordAudit(tx, {
      actorUserId,
      entityType: 'review',
      entityId: revId,
      action: 'review.voided',
      before: { status: rev.status, reviewer_id: rev.reviewer_id },
      after: { status: 'voided', void_reason: 'conflict_of_interest', application_id: appId },
    });

    const maxPlaceRows = await tx.query<RowDataPacket[]>(
      'SELECT COALESCE(MAX(place_number), 0) AS max_place FROM reviews WHERE org_id = ? AND application_id = ?',
      [tx.orgId, appId]
    );
    const nextPlace = Number(maxPlaceRows[0]?.max_place ?? 0) + 1;
    const eligibleUserIds = parseUserIdList(rev.eligible_user_ids_json);

    await tx.insert(
      'reviews',
      buildReviewPlaceRow({
        applicationId: appId,
        placeNumber: nextPlace,
        eligibleGroupType: rev.eligible_group_type as ReviewerGroupType,
        eligibleUserIds,
        priority: rev.priority as ReviewPriority,
      })
    );

    const appRow = await tx.findOne<RowDataPacket>('applications', { id: appId });
    if (appRow && appRow.state === 'Scored') {
      await transitionApplicationState({
        tx,
        enqueuer: params.enqueuer,
        realtime: params.realtime,
        applicationId: appId,
        toState: 'In review',
        actorUserId,
        extraUpdates: {
          final_score_hundredths: null,
        },
        auditDetails: {
          reason: 'Review voided due to conflict of interest; replacement place created',
        },
      });
    } else if (appRow) {
      await params.realtime.publish({
        type: 'review.voided',
        orgId: tx.orgId,
        applicationId: appId,
        payload: { voidedReviewId: revId },
      });
    }

    if (appRow) {
      await notifyReviewGroup(tx, params.enqueuer, {
        applicationId: appId,
        applicantId,
        sentByUserId: String(appRow.sent_to_review_by ?? ''),
        groupType: rev.eligible_group_type as ReviewerGroupType,
        namedUserIds: eligibleUserIds,
        priority: rev.priority as ReviewPriority,
        reviewCount: 1,
      });
    }
  }

  return { conflict, voidedReviewIds };
}

export function filterReviewsForViewer(
  reviews: RowDataPacket[],
  viewer: AuthUser
): Array<Record<string, unknown>> {
  if (viewer.role === 'Admin' || viewer.role === 'Officer') {
    return reviews;
  }

  const viewerSubmitted = reviews.some(
    (r) => r.reviewer_id === viewer.id && r.status === 'submitted'
  );
  if (viewerSubmitted) {
    return reviews;
  }

  // Reviewer hasn't submitted yet: hide peer scores, comments, and peer identities
  return reviews.map((r) => {
    const isOwn = r.reviewer_id === viewer.id;
    return {
      id: r.id,
      org_id: r.org_id,
      application_id: r.application_id,
      place_number: r.place_number,
      status: r.status,
      eligible_group_type: r.eligible_group_type,
      priority: r.priority,
      reviewer_id: isOwn ? r.reviewer_id : null,
      claimed_at: isOwn ? r.claimed_at : null,
      submitted_at: isOwn ? r.submitted_at : null,
      impact_score: null,
      feasibility_score: null,
      vfm_score: null,
      weighted_score_hundredths: null,
      comments: null,
      hidden_until_submitted: r.status === 'submitted' && !isOwn,
    };
  });
}
