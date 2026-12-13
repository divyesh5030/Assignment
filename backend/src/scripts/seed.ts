import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import { getConfig } from '../config.js';
import { closePool, getPool } from '../db.js';
import { hashPassword } from '../middleware/auth.js';
import { computeClosingMomentUtc } from '../services/closing.js';
import { encryptIban, hashApiKey } from '../services/crypto.js';
import { putObjectBuffer } from '../storage.js';
import { runMigrations } from './migrate.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SEED_IDS = {
  org1: '10000000-0000-4000-8000-000000000001',
  org2: '20000000-0000-4000-8000-000000000002',

  org1Admin: '10000000-0000-4000-8000-000000000101',
  org1Officer: '10000000-0000-4000-8000-000000000102',
  org1Reviewer1: '10000000-0000-4000-8000-000000000103',
  org1Reviewer2: '10000000-0000-4000-8000-000000000104',

  org2Admin: '20000000-0000-4000-8000-000000000201',
  org2Officer: '20000000-0000-4000-8000-000000000202',
  org2Reviewer: '20000000-0000-4000-8000-000000000203',

  org1App1: '10000000-0000-4000-8000-000000001001',
  org1App2: '10000000-0000-4000-8000-000000001002',
  org1App3: '10000000-0000-4000-8000-000000001003',
  org2App1: '20000000-0000-4000-8000-000000002001',

  org1RoundClosed: '10000000-0000-4000-8000-000000003001',
  org1RoundOpen: '10000000-0000-4000-8000-000000003002',
  org2RoundOpen: '20000000-0000-4000-8000-000000003003',
};

async function loadSamplePdfBuffer(): Promise<Buffer> {
  const cfg = getConfig();
  const candidates = [
    cfg.SAMPLES_DIR ? path.join(cfg.SAMPLES_DIR, 'sample-01-standard-education.pdf') : '',
    '/samples/sample-01-standard-education.pdf',
    path.resolve(__dirname, '../../../samples/sample-01-standard-education.pdf'),
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      return await fs.readFile(p);
    } catch {
      // try next path
    }
  }

  return Buffer.from(
    '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
    'utf8'
  );
}

async function seed(): Promise<void> {
  await runMigrations();
  const pool = getPool();
  const pwHash = await hashPassword('Password123!');
  const samplePdf = await loadSamplePdfBuffer();

  const sharedPdfOrg1 = `orgs/${SEED_IDS.org1}/seed/sample-01-standard-education.pdf`;
  const sharedPdfOrg2 = `orgs/${SEED_IDS.org2}/seed/sample-01-standard-education.pdf`;
  await putObjectBuffer(sharedPdfOrg1, samplePdf, 'application/pdf');
  await putObjectBuffer(sharedPdfOrg2, samplePdf, 'application/pdf');

  // Organisations & settings
  await pool.execute(
    `INSERT INTO organisations (id, name) VALUES (?, ?), (?, ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name)`,
    [SEED_IDS.org1, 'Heron Foundation', SEED_IDS.org2, 'Atlantic Civic Trust']
  );

  await pool.execute(
    `INSERT INTO org_settings (org_id, timezone, currency, default_closing_time)
     VALUES (?, 'Europe/London', 'GBP', '17:00'),
            (?, 'America/New_York', 'USD', '17:00')
     ON DUPLICATE KEY UPDATE timezone = VALUES(timezone), currency = VALUES(currency)`,
    [SEED_IDS.org1, SEED_IDS.org2]
  );

  // Users
  const users: Array<[string, string, string, string, 'Officer' | 'Reviewer' | 'Admin', string]> = [
    [SEED_IDS.org1Admin, SEED_IDS.org1, 'admin@heron.org', 'Hannah Admin', 'Admin', 'Europe/London'],
    [SEED_IDS.org1Officer, SEED_IDS.org1, 'officer@heron.org', 'Oliver Officer', 'Officer', 'Europe/London'],
    [SEED_IDS.org1Reviewer1, SEED_IDS.org1, 'reviewer1@heron.org', 'Rachel Reviewer', 'Reviewer', 'Europe/London'],
    [SEED_IDS.org1Reviewer2, SEED_IDS.org1, 'reviewer2@heron.org', 'Ravi Reviewer', 'Reviewer', 'Europe/London'],
    [SEED_IDS.org2Admin, SEED_IDS.org2, 'admin@atlantic.org', 'Alice Admin', 'Admin', 'America/New_York'],
    [SEED_IDS.org2Officer, SEED_IDS.org2, 'officer@atlantic.org', 'Owen Officer', 'Officer', 'America/New_York'],
    [SEED_IDS.org2Reviewer, SEED_IDS.org2, 'reviewer@atlantic.org', 'Ryan Reviewer', 'Reviewer', 'America/New_York'],
  ];

  for (const [id, orgId, email, name, role, tz] of users) {
    await pool.execute(
      `INSERT INTO users (id, org_id, email, password_hash, name, role, timezone, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE name = VALUES(name), role = VALUES(role), timezone = VALUES(timezone)`,
      [id, orgId, email, pwHash, name, role, tz]
    );
  }

  // Applicants (encrypted IBANs)
  const iban1 = encryptIban('GB82WEST12345698765432');
  const iban2 = encryptIban('GB29NWBK60161331926819');
  const iban3 = encryptIban('DE89370400440532013000');

  await pool.execute(
    `INSERT INTO applicants (id, org_id, name, type, charity_number, iban_encrypted)
     VALUES (?, ?, 'Bright Futures Learning Trust', 'Charity', '1148921', ?),
            (?, ?, 'Meadowside Wetland Conservation', 'Social enterprise', 'SC048112', ?),
            (?, ?, 'Oakwood Community School', 'School', NULL, NULL),
            (?, ?, 'Harbour Civic Arts Group', 'Community group', 'US-99210', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), type = VALUES(type)`,
    [
      SEED_IDS.org1App1,
      SEED_IDS.org1,
      iban1,
      SEED_IDS.org1App2,
      SEED_IDS.org1,
      iban2,
      SEED_IDS.org1App3,
      SEED_IDS.org1,
      SEED_IDS.org2App1,
      SEED_IDS.org2,
      iban3,
    ]
  );

  // Funding rounds (including one already closed in Org 1)
  const closedAt = computeClosingMomentUtc('2025-03-01', '17:00', 'Europe/London');
  const open1At = computeClosingMomentUtc('2028-11-30', '17:00', 'Europe/London');
  const open2At = computeClosingMomentUtc('2028-10-15', '17:00', 'America/New_York');

  await pool.execute(
    `INSERT INTO funding_rounds (id, org_id, name, budget_minor, currency, closing_date, closing_time, closing_at_utc)
     VALUES (?, ?, 'Spring 2025 Closed Round', 20000000, 'GBP', '2025-03-01', '17:00', ?),
            (?, ?, 'Autumn 2028 Open Round', 50000000, 'GBP', '2028-11-30', '17:00', ?),
            (?, ?, 'Atlantic Civic Fund 2028', 30000000, 'USD', '2028-10-15', '17:00', ?)
     ON DUPLICATE KEY UPDATE name = VALUES(name), budget_minor = VALUES(budget_minor)`,
    [
      SEED_IDS.org1RoundClosed,
      SEED_IDS.org1,
      closedAt,
      SEED_IDS.org1RoundOpen,
      SEED_IDS.org1,
      open1At,
      SEED_IDS.org2RoundOpen,
      SEED_IDS.org2,
      open2At,
    ]
  );

  // Review rules for Org 1
  const rules = [
    {
      id: '10000000-0000-4000-8000-000000004001',
      name: 'Large grants >= £50,000 require 3 Admin reviews (Urgent)',
      sortOrder: 1,
      combine: 'AND',
      conditions: [{ field: 'amount', operator: 'greater_than', value: 4999999 }],
      outcome: 'review',
      count: 3,
      group: 'all_admins',
      priority: 'Urgent',
      reason: null,
    },
    {
      id: '10000000-0000-4000-8000-000000004002',
      name: 'Tiny grants under £500 auto-declined',
      sortOrder: 2,
      combine: 'AND',
      conditions: [{ field: 'amount', operator: 'less_than', value: 50000 }],
      outcome: 'decline',
      count: null,
      group: null,
      priority: null,
      reason: 'Requested amount is below minimum £500 threshold',
    },
    {
      id: '10000000-0000-4000-8000-000000004003',
      name: 'Environment & Education high priority',
      sortOrder: 3,
      combine: 'OR',
      conditions: [
        { field: 'programme', operator: 'is_one_of', value: ['Environment', 'Education'] },
      ],
      outcome: 'review',
      count: 2,
      group: 'all_reviewers',
      priority: 'High',
      reason: null,
    },
  ];

  for (const r of rules) {
    await pool.execute(
      `INSERT INTO review_rules (
         id, org_id, name, sort_order, enabled, combine_operator, conditions_json,
         outcome_type, review_count, reviewer_group_type, named_user_ids_json, priority, decline_reason
       ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      [
        r.id,
        SEED_IDS.org1,
        r.name,
        r.sortOrder,
        r.combine,
        JSON.stringify(r.conditions),
        r.outcome,
        r.count,
        r.group,
        r.priority,
        r.reason,
      ]
    );
  }

  // Conflict of interest: reviewer1@heron.org has a conflict with Meadowside Wetland Conservation
  await pool.execute(
    `INSERT IGNORE INTO conflicts_of_interest (id, org_id, user_id, applicant_id, reason)
     VALUES ('10000000-0000-4000-8000-000000005001', ?, ?, ?, 'Former trustee')`,
    [SEED_IDS.org1, SEED_IDS.org1Reviewer1, SEED_IDS.org1App2]
  );

  // Applications in every state in Org 1 + one in Org 2
  const seededApps = [
    {
      id: '10000000-0000-4000-8000-000000010001',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App1,
      state: 'Submitted',
      isLate: 0,
      receivedAt: new Date('2026-06-01T10:00:00Z'),
      programme: 'Education',
      amountMinor: 1800000,
      currency: 'GBP',
      score: null,
      awardedMinor: null,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: null,
      sentBy: null,
      requiredReviews: null,
    },
    {
      id: '10000000-0000-4000-8000-000000010002',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundClosed,
      applicantId: SEED_IDS.org1App3,
      state: 'Eligibility',
      isLate: 1, // Late submission on closed round!
      receivedAt: new Date('2025-03-02T12:00:00Z'),
      programme: 'Education',
      amountMinor: 2200000,
      currency: 'GBP',
      score: null,
      awardedMinor: null,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: null,
      requiredReviews: null,
    },
    {
      id: '10000000-0000-4000-8000-000000010003',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App2, // Conflicted for Reviewer 1!
      state: 'In review',
      isLate: 0,
      receivedAt: new Date('2026-06-05T14:00:00Z'),
      programme: 'Environment',
      amountMinor: 1250000,
      currency: 'GBP',
      score: null,
      awardedMinor: null,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: SEED_IDS.org1Officer,
      requiredReviews: 2,
    },
    {
      id: '10000000-0000-4000-8000-000000010004',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App1,
      state: 'Scored',
      isLate: 0,
      receivedAt: new Date('2026-06-06T09:30:00Z'),
      programme: 'Education',
      amountMinor: 4500000,
      currency: 'GBP',
      score: 845,
      awardedMinor: null,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: SEED_IDS.org1Officer,
      requiredReviews: 2,
    },
    {
      id: '10000000-0000-4000-8000-000000010005',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App3,
      state: 'Awarded',
      isLate: 0,
      receivedAt: new Date('2026-06-07T11:15:00Z'),
      programme: 'Community',
      amountMinor: 3000000,
      currency: 'GBP',
      score: 890,
      awardedMinor: 2500000,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: SEED_IDS.org1Officer,
      requiredReviews: 2,
    },
    {
      id: '10000000-0000-4000-8000-000000010006',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App1,
      state: 'Declined',
      isLate: 0,
      receivedAt: new Date('2026-06-08T16:00:00Z'),
      programme: 'Health',
      amountMinor: 40000,
      currency: 'GBP',
      score: null,
      awardedMinor: null,
      paymentRef: null,
      declineReason: 'Requested amount below minimum threshold',
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: null,
      requiredReviews: null,
    },
    {
      id: '10000000-0000-4000-8000-000000010007',
      orgId: SEED_IDS.org1,
      roundId: SEED_IDS.org1RoundOpen,
      applicantId: SEED_IDS.org1App1,
      state: 'Disbursed',
      isLate: 0,
      receivedAt: new Date('2026-06-09T13:00:00Z'),
      programme: 'Education',
      amountMinor: 1500000,
      currency: 'GBP',
      score: 910,
      awardedMinor: 1500000,
      paymentRef: 'BACS-SEED-001',
      declineReason: null,
      assignedOfficer: SEED_IDS.org1Officer,
      sentBy: SEED_IDS.org1Officer,
      requiredReviews: 2,
    },
    {
      id: '20000000-0000-4000-8000-000000020001',
      orgId: SEED_IDS.org2,
      roundId: SEED_IDS.org2RoundOpen,
      applicantId: SEED_IDS.org2App1,
      state: 'Submitted',
      isLate: 0,
      receivedAt: new Date('2026-06-10T15:00:00Z'),
      programme: 'Arts and culture',
      amountMinor: 2500000,
      currency: 'USD',
      score: null,
      awardedMinor: null,
      paymentRef: null,
      declineReason: null,
      assignedOfficer: null,
      sentBy: null,
      requiredReviews: null,
    },
  ];

  for (const a of seededApps) {
    const s3Key = a.orgId === SEED_IDS.org1 ? sharedPdfOrg1 : sharedPdfOrg2;
    const decidedAt =
      a.state === 'Awarded' || a.state === 'Declined' || a.state === 'Disbursed'
        ? new Date(a.receivedAt.getTime() + 5 * 86400_000)
        : null;
    await pool.execute(
      `INSERT IGNORE INTO applications (
         id, org_id, round_id, applicant_id, assigned_officer_id, sent_to_review_by,
         state, processing_status, pdf_s3_key, pdf_filename, pdf_size_bytes,
         received_at, is_late, decline_reason, required_reviews, review_priority,
         final_score_hundredths, awarded_amount_minor, awarded_currency, awarded_at,
         payment_reference, disbursed_at, decided_at, programme, amount_requested_minor, amount_currency, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?, 'sample-01-standard-education.pdf', ?, ?, ?, ?, ?, 'Normal', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        a.id,
        a.orgId,
        a.roundId,
        a.applicantId,
        a.assignedOfficer,
        a.sentBy,
        a.state,
        s3Key,
        samplePdf.length,
        a.receivedAt,
        a.isLate,
        a.declineReason,
        a.requiredReviews,
        a.score,
        a.awardedMinor,
        a.awardedMinor ? a.currency : null,
        a.awardedMinor ? decidedAt : null,
        a.paymentRef,
        a.paymentRef ? decidedAt : null,
        decidedAt,
        a.programme,
        a.amountMinor,
        a.currency,
      ]
    );
  }

  // Review places for the In review and Scored applications
  await pool.execute(
    `INSERT IGNORE INTO reviews (
       id, org_id, application_id, place_number, status, eligible_group_type, priority, reviewer_id
     ) VALUES
       ('10000000-0000-4000-8000-000000020001', ?, '10000000-0000-4000-8000-000000010003', 1, 'open', 'all_reviewers', 'High', NULL),
       ('10000000-0000-4000-8000-000000020002', ?, '10000000-0000-4000-8000-000000010003', 2, 'open', 'all_reviewers', 'High', NULL)`,
    [SEED_IDS.org1, SEED_IDS.org1]
  );

  await pool.execute(
    `INSERT IGNORE INTO reviews (
       id, org_id, application_id, place_number, status, eligible_group_type, priority, reviewer_id,
       claimed_at, submitted_at, impact_score, feasibility_score, vfm_score, weighted_score_hundredths, comments
     ) VALUES
       ('10000000-0000-4000-8000-000000020003', ?, '10000000-0000-4000-8000-000000010004', 1, 'submitted', 'all_reviewers', 'High', ?, NOW(), NOW(), 9, 8, 8, 850, 'Clear educational outcomes'),
       ('10000000-0000-4000-8000-000000020004', ?, '10000000-0000-4000-8000-000000010004', 2, 'submitted', 'all_reviewers', 'High', ?, NOW(), NOW(), 8, 9, 8, 840, 'Strong budget value')`,
    [SEED_IDS.org1, SEED_IDS.org1Reviewer1, SEED_IDS.org1, SEED_IDS.org1Reviewer2]
  );

  // Idempotently ensure seeded API keys exist (generate fresh secrets if absent and print them)
  const keySpecs: Array<{ id: string; orgId: string; orgName: string; name: string; scope: 'read' | 'write'; createdBy: string }> = [
    {
      id: '10000000-0000-4000-8000-000000030001',
      orgId: SEED_IDS.org1,
      orgName: 'Heron Foundation',
      name: 'Seed Org 1 Write Key',
      scope: 'write',
      createdBy: SEED_IDS.org1Admin,
    },
    {
      id: '10000000-0000-4000-8000-000000030002',
      orgId: SEED_IDS.org1,
      orgName: 'Heron Foundation',
      name: 'Seed Org 1 Read Key',
      scope: 'read',
      createdBy: SEED_IDS.org1Admin,
    },
    {
      id: '20000000-0000-4000-8000-000000030003',
      orgId: SEED_IDS.org2,
      orgName: 'Atlantic Civic Trust',
      name: 'Seed Org 2 Write Key',
      scope: 'write',
      createdBy: SEED_IDS.org2Admin,
    },
  ];

  console.log('\n=== Heron Grants Seed Complete ===');
  console.log('Seeded Users (password for all: Password123!):');
  console.log('  Org 1 (Heron Foundation):');
  console.log('    Admin:      admin@heron.org');
  console.log('    Officer:    officer@heron.org');
  console.log('    Reviewer 1: reviewer1@heron.org (conflict on Meadowside Wetland Conservation)');
  console.log('    Reviewer 2: reviewer2@heron.org');
  console.log('  Org 2 (Atlantic Civic Trust):');
  console.log('    Admin:      admin@atlantic.org');
  console.log('    Officer:    officer@atlantic.org');
  console.log('    Reviewer:   reviewer@atlantic.org\n');

  console.log('API Keys (regenerated on seed run):');
  for (const ks of keySpecs) {
    const rawKey = `hg_${crypto.randomBytes(24).toString('hex')}`;
    const prefix = rawKey.slice(0, 12);
    const hash = hashApiKey(rawKey);

    const [existing] = await pool.execute<RowDataPacket[]>(
      'SELECT id FROM api_keys WHERE id = ? LIMIT 1',
      [ks.id]
    );
    if (existing.length > 0) {
      await pool.execute(
        'UPDATE api_keys SET key_prefix = ?, key_hash = ?, revoked_at = NULL WHERE id = ?',
        [prefix, hash, ks.id]
      );
    } else {
      await pool.execute(
        `INSERT INTO api_keys (id, org_id, name, key_prefix, key_hash, scope, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ks.id, ks.orgId, ks.name, prefix, hash, ks.scope, ks.createdBy]
      );
    }
    console.log(`  [${ks.orgName}] ${ks.name} (${ks.scope}): ${rawKey}`);
  }
  console.log('');
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint) {
  seed()
    .then(async () => {
      await closePool();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await closePool();
      process.exit(1);
    });
}
