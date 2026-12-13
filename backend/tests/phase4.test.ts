import { beforeEach, describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { createApp } from '../src/app.js';
import { resetConfigCache } from '../src/config.js';
import type { DbExecutor } from '../src/db.js';
import { hashPassword } from '../src/middleware/auth.js';
import { computeClosingMomentUtc, isApplicationLate } from '../src/services/closing.js';
import type { EmailJobPayload, JobEnqueuer } from '../src/services/notifications.js';
import { evaluateRulesEngine, type ReviewRuleRecord } from '../src/services/rulesEngine.js';
import {
  computeFinalScoreHundredths,
  computeReviewScoreHundredths,
  formatScoreHundredths,
} from '../src/services/scoring.js';
import { canTransitionState } from '../src/services/workflow.js';
import { invokeApp } from './helpers/httpInvoke.js';

function setTestEnv() {
  process.env.NODE_ENV = 'test';
  process.env.PORT = '3000';
  process.env.INSTANCE_ID = 'api-test';
  process.env.MYSQL_HOST = 'localhost';
  process.env.MYSQL_PORT = '3306';
  process.env.MYSQL_DATABASE = 'heron_grants';
  process.env.MYSQL_USER = 'heron';
  process.env.MYSQL_PASSWORD = 'heron_dev_password';
  process.env.REDIS_URL = 'redis://localhost:6379';
  process.env.S3_ENDPOINT = 'http://localhost:9000';
  process.env.S3_REGION = 'us-east-1';
  process.env.S3_BUCKET = 'heron-grants';
  process.env.S3_ACCESS_KEY = 'minioadmin';
  process.env.S3_SECRET_KEY = 'minioadmin';
  process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars-long';
  process.env.IBAN_ENCRYPTION_KEY =
    '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
  resetConfigCache();
}

class InMemoryPhase4Db implements DbExecutor {
  users = new Map<string, Record<string, unknown>>();
  orgSettings = new Map<string, Record<string, unknown>>();
  applicants = new Map<string, Record<string, unknown>>();
  rounds = new Map<string, Record<string, unknown>>();
  applications = new Map<string, Record<string, unknown>>();
  applicationValues: Array<Record<string, unknown>> = [];
  rules = new Map<string, Record<string, unknown>>();
  reviews = new Map<string, Record<string, unknown>>();
  conflicts = new Map<string, Record<string, unknown>>();
  auditLogs: Array<Record<string, unknown>> = [];

  private tableMap(table: string): Map<string, Record<string, unknown>> | null {
    switch (table) {
      case 'users':
        return this.users;
      case 'org_settings':
        return this.orgSettings;
      case 'applicants':
        return this.applicants;
      case 'funding_rounds':
        return this.rounds;
      case 'applications':
        return this.applications;
      case 'review_rules':
        return this.rules;
      case 'reviews':
        return this.reviews;
      case 'conflicts_of_interest':
        return this.conflicts;
      default:
        return null;
    }
  }

  async execute<T extends QueryResult = RowDataPacket[]>(
    sql: string,
    params: unknown[] = []
  ): Promise<[T, unknown]> {
    const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();

    if (norm.startsWith('SELECT id, org_id, email, password_hash, name, role, timezone, active FROM users WHERE email = ?')) {
      const email = String(params[0]);
      return [[...this.users.values()].filter((u) => u.email === email) as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT * FROM funding_rounds WHERE org_id = ? AND id = ? FOR UPDATE')) {
      const r = this.rounds.get(String(params[1]));
      return [(r && r.org_id === params[0] ? [r] : []) as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT COALESCE(SUM(awarded_amount_minor), 0) AS committed_minor FROM applications')) {
      const [orgId, roundId] = params.map(String);
      const committed = [...this.applications.values()]
        .filter(
          (a) =>
            a.org_id === orgId &&
            a.round_id === roundId &&
            (a.state === 'Awarded' || a.state === 'Disbursed')
        )
        .reduce((acc, a) => acc + Number(a.awarded_amount_minor ?? 0), 0);
      return [[{ committed_minor: committed }] as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT id FROM reviews WHERE org_id = ? AND application_id = ? AND reviewer_id = ? AND status IN')) {
      const [orgId, appId, revId] = params.map(String);
      const found = [...this.reviews.values()].filter(
        (r) =>
          r.org_id === orgId &&
          r.application_id === appId &&
          r.reviewer_id === revId &&
          (r.status === 'claimed' || r.status === 'submitted')
      );
      return [found as unknown as T, undefined];
    }

    if (norm.startsWith("SELECT * FROM reviews WHERE org_id = ? AND application_id = ? AND status = 'open'")) {
      const [orgId, appId] = params.map(String);
      const found = [...this.reviews.values()]
        .filter((r) => r.org_id === orgId && r.application_id === appId && r.status === 'open')
        .sort((a, b) => Number(a.place_number) - Number(b.place_number));
      return [found.slice(0, 1) as unknown as T, undefined];
    }

    if (norm.startsWith("SELECT * FROM reviews WHERE org_id = ? AND application_id = ? AND status IN ('open', 'claimed', 'submitted')")) {
      const [orgId, appId] = params.map(String);
      const found = [...this.reviews.values()].filter(
        (r) =>
          r.org_id === orgId &&
          r.application_id === appId &&
          (r.status === 'open' || r.status === 'claimed' || r.status === 'submitted')
      );
      return [found as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT id FROM reviews WHERE org_id = ? AND application_id = ? AND reviewer_id = ? AND id != ?')) {
      const [orgId, appId, revId, excludeId] = params.map(String);
      const found = [...this.reviews.values()].filter(
        (r) =>
          r.org_id === orgId &&
          r.application_id === appId &&
          r.reviewer_id === revId &&
          r.id !== excludeId &&
          (r.status === 'claimed' || r.status === 'submitted')
      );
      return [found as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT r.* FROM reviews r JOIN applications a')) {
      const [orgId, userId, applicantId] = params.map(String);
      const found = [...this.reviews.values()].filter((r) => {
        if (r.org_id !== orgId || r.reviewer_id !== userId) return false;
        if (r.status !== 'claimed' && r.status !== 'submitted') return false;
        const app = this.applications.get(String(r.application_id));
        return (
          app &&
          app.applicant_id === applicantId &&
          (app.state === 'In review' || app.state === 'Scored')
        );
      });
      return [found as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT al.*, u.name AS actor_name')) {
      const [orgId, entityId] = params.map(String);
      const found = this.auditLogs.filter(
        (l) => l.org_id === orgId && l.entity_type === 'application' && l.entity_id === entityId
      );
      return [found as unknown as T, undefined];
    }

    if (norm.startsWith('SELECT COALESCE(MAX(place_number), 0) AS max_place FROM reviews')) {
      const [orgId, appId] = params.map(String);
      const maxPlace = [...this.reviews.values()]
        .filter((r) => r.org_id === orgId && r.application_id === appId)
        .reduce((m, r) => Math.max(m, Number(r.place_number)), 0);
      return [[{ max_place: maxPlace }] as unknown as T, undefined];
    }

    const insertMatch = norm.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)$/);
    if (insertMatch) {
      const table = insertMatch[1]!;
      const cols = insertMatch[2]!.split(',').map((c) => c.trim());
      const row: Record<string, unknown> = { created_at: new Date(), updated_at: new Date() };
      cols.forEach((c, i) => {
        row[c] = params[i];
      });
      if (table === 'audit_logs') this.auditLogs.push(row);
      else if (table === 'application_values') this.applicationValues.push(row);
      else this.tableMap(table)?.set(String(row.id), row);
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const versionUpdateMatch = norm.match(/^UPDATE applications SET (.+) WHERE id = \? AND org_id = \? AND version = \?$/);
    if (versionUpdateMatch) {
      const id = String(params[params.length - 3]);
      const orgId = String(params[params.length - 2]);
      const expectedVersion = Number(params[params.length - 1]);
      const app = this.applications.get(id);
      if (!app || app.org_id !== orgId || Number(app.version) !== expectedVersion) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const sets = versionUpdateMatch[1]!.split(',').map((s) => s.trim());
      let pIdx = 0;
      for (const s of sets) {
        if (s === 'version = version + 1') {
          app.version = Number(app.version) + 1;
        } else {
          const col = s.split(' = ')[0]!.trim();
          app[col] = params[pIdx++];
        }
      }
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const updateByIdMatch = norm.match(/^UPDATE (\w+) SET (.+) WHERE id = \? AND org_id = \?$/);
    if (updateByIdMatch) {
      const table = updateByIdMatch[1]!;
      const map = this.tableMap(table);
      const id = String(params[params.length - 2]);
      const orgId = String(params[params.length - 1]);
      const existing = map?.get(id);
      if (!existing || existing.org_id !== orgId) {
        return [{ affectedRows: 0 } as ResultSetHeader as T, undefined];
      }
      const cols = updateByIdMatch[2]!.split(',').map((s) => s.trim().split(' = ')[0]!);
      cols.forEach((col, i) => {
        existing[col] = params[i];
      });
      return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
    }

    const selectMatch = norm.match(/^SELECT .+ FROM (\w+) WHERE (.+?)(?: ORDER BY (.+?))?(?: LIMIT (\d+))?$/);
    if (selectMatch) {
      const table = selectMatch[1]!;
      const wherePart = selectMatch[2]!;
      const orderPart = selectMatch[3];
      const limit = selectMatch[4] ? Number(selectMatch[4]) : undefined;
      const source =
        table === 'application_values'
          ? this.applicationValues
          : [...(this.tableMap(table)?.values() ?? [])];

      const conditions = wherePart.split(' AND ').map((c) => c.trim());
      const filtered = source.filter((row) => {
        let idx = 0;
        for (const cond of conditions) {
          if (cond.endsWith(' IS NULL')) {
            const col = cond.replace(' IS NULL', '').trim();
            if (row[col] !== null && row[col] !== undefined) return false;
          } else {
            const col = cond.split(' = ')[0]!.trim();
            if (row[col] !== params[idx++]) return false;
          }
        }
        return true;
      });
      if (orderPart?.includes('sort_order ASC')) {
        filtered.sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
      } else if (orderPart?.includes('place_number ASC')) {
        filtered.sort((a, b) => Number(a.place_number) - Number(b.place_number));
      }
      return [(typeof limit === 'number' ? filtered.slice(0, limit) : filtered) as unknown as T, undefined];
    }

    throw new Error(`Unhandled SQL in InMemoryPhase4Db: ${norm}`);
  }
}

describe('Phase 4: Workflow, Rules Engine, Scoring, Closing/DST, Budget, Conflicts', () => {
  beforeEach(() => {
    setTestEnv();
  });

  it('computes weighted review scores and rounds final average half-up to 2 decimals without float errors', () => {
    // 8*0.5 + 7*0.3 + 9*0.2 = 4.0 + 2.1 + 1.8 = 7.90 (790)
    const s1 = computeReviewScoreHundredths({ impact: 8, feasibility: 7, valueForMoney: 9 });
    expect(s1).toBe(790);

    // Average of [8.00, 8.00, 8.00, 8.10] = 32.10 / 4 = 8.025 -> HALF UP -> 8.03 (803)
    // (In JS IEEE754 float: 8.025 * 100 = 802.4999999999999 -> Math.round gives 802, wrong!)
    const finalHalfUp = computeFinalScoreHundredths([800, 800, 800, 810]);
    expect(finalHalfUp).toBe(803);
    expect(formatScoreHundredths(finalHalfUp)).toBe('8.03');

    // Average of [7.90, 8.20, 8.10] = 24.20 / 3 = 8.0666... -> 8.07
    expect(computeFinalScoreHundredths([790, 820, 810])).toBe(807);
  });

  it('evaluates rules engine in sort order with AND/OR, operators, disabled skipping, and default fallback', () => {
    const rules: ReviewRuleRecord[] = [
      {
        id: 'r-disabled',
        name: 'Disabled rule',
        sort_order: 1,
        enabled: false,
        combine_operator: 'AND',
        conditions: [{ field: 'amount', operator: 'greater_than', value: 0 }],
        outcome_type: 'decline',
        review_count: null,
        reviewer_group_type: null,
        named_user_ids: null,
        priority: null,
        decline_reason: 'Disabled',
      },
      {
        id: 'r-high-amount',
        name: 'High value > £50k',
        sort_order: 2,
        enabled: true,
        combine_operator: 'AND',
        conditions: [
          { field: 'amount', operator: 'greater_than', value: 5000000 },
          { field: 'applicant_type', operator: 'is_one_of', value: ['Charity', 'School'] },
        ],
        outcome_type: 'review',
        review_count: 3,
        reviewer_group_type: 'all_admins',
        named_user_ids: null,
        priority: 'Urgent',
        decline_reason: null,
      },
      {
        id: 'r-auto-decline',
        name: 'Tiny or excluded',
        sort_order: 3,
        enabled: true,
        combine_operator: 'OR',
        conditions: [
          { field: 'amount', operator: 'less_than', value: 100000 },
          { field: 'programme', operator: 'equals', value: 'Other' },
        ],
        outcome_type: 'decline',
        review_count: null,
        reviewer_group_type: null,
        named_user_ids: null,
        priority: null,
        decline_reason: 'Below minimum grant threshold or out of scope',
      },
      {
        id: 'r-env',
        name: 'Non-Env named',
        sort_order: 4,
        enabled: true,
        combine_operator: 'AND',
        conditions: [{ field: 'programme', operator: 'not_equals', value: 'Health' }],
        outcome_type: 'review',
        review_count: 1,
        reviewer_group_type: 'named_users',
        named_user_ids: ['u-1'],
        priority: 'High',
        decline_reason: null,
      },
    ];

    // Matches r-high-amount first (not r-env)
    const highRes = evaluateRulesEngine(rules, {
      amountMinor: 6000000,
      programme: 'Education',
      applicantType: 'Charity',
      applicantId: 'app-1',
    });
    expect(highRes).toEqual({
      outcome: 'review',
      decidingRuleId: 'r-high-amount',
      reviewCount: 3,
      reviewerGroupType: 'all_admins',
      namedUserIds: [],
      priority: 'Urgent',
    });

    // Matches r-auto-decline via OR
    const declineRes = evaluateRulesEngine(rules, {
      amountMinor: 250000,
      programme: 'Other',
      applicantType: 'School',
      applicantId: 'app-2',
    });
    expect(declineRes.outcome).toBe('decline');
    if (declineRes.outcome === 'decline') {
      expect(declineRes.decidingRuleId).toBe('r-auto-decline');
    }

    // No match -> default (2 reviews from all_reviewers at Normal)
    const defaultRes = evaluateRulesEngine(rules, {
      amountMinor: 500000,
      programme: 'Health',
      applicantType: 'Social enterprise',
      applicantId: 'app-3',
    });
    expect(defaultRes).toEqual({
      outcome: 'review',
      decidingRuleId: null,
      reviewCount: 2,
      reviewerGroupType: 'all_reviewers',
      namedUserIds: [],
      priority: 'Normal',
    });
  });

  it('computes closing moment across GMT/BST and US DST transitions and detects exact boundary lateness', () => {
    // Europe/London GMT (winter): 2027-01-15 17:00 = 17:00Z
    const winterLondon = computeClosingMomentUtc('2027-01-15', '17:00', 'Europe/London');
    expect(winterLondon.toISOString()).toBe('2027-01-15T17:00:00.000Z');

    // Europe/London BST (summer): 2027-07-15 17:00 = 16:00Z
    const summerLondon = computeClosingMomentUtc('2027-07-15', '17:00', 'Europe/London');
    expect(summerLondon.toISOString()).toBe('2027-07-15T16:00:00.000Z');

    // America/New_York DST transition day (spring forward 2027-03-14): 17:00 EDT = 21:00Z
    const nySpring = computeClosingMomentUtc('2027-03-14', '17:00', 'America/New_York');
    expect(nySpring.toISOString()).toBe('2027-03-14T21:00:00.000Z');

    // America/New_York fall back day (2027-11-07): 17:00 EST = 22:00Z
    const nyFall = computeClosingMomentUtc('2027-11-07', '17:00', 'America/New_York');
    expect(nyFall.toISOString()).toBe('2027-11-07T22:00:00.000Z');

    // received_at >= closing means late; 1ms before is on time
    expect(isApplicationLate(new Date(summerLondon.getTime() - 1), summerLondon)).toBe(false);
    expect(isApplicationLate(new Date(summerLondon.getTime()), summerLondon)).toBe(true);
  });

  it('validates allowed workflow transitions', () => {
    expect(canTransitionState('Submitted', 'Eligibility')).toBe(true);
    expect(canTransitionState('Submitted', 'Awarded')).toBe(false);
    expect(canTransitionState('Eligibility', 'In review')).toBe(true);
    expect(canTransitionState('In review', 'Scored')).toBe(true);
    expect(canTransitionState('Scored', 'Awarded')).toBe(true);
    expect(canTransitionState('Awarded', 'Disbursed')).toBe(true);
    expect(canTransitionState('Declined', 'Eligibility')).toBe(false);
    expect(canTransitionState('Disbursed', 'Declined')).toBe(false);
  });

  it('enforces full workflow, late acceptance, peer visibility, conflict voiding, and round budget limit', async () => {
    const db = new InMemoryPhase4Db();
    const pw = await hashPassword('Password123!');

    db.users.set('officer-1', {
      id: 'officer-1',
      org_id: 'org-1',
      email: 'officer@org1.test',
      password_hash: pw,
      name: 'Officer One',
      role: 'Officer',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('rev-1', {
      id: 'rev-1',
      org_id: 'org-1',
      email: 'rev1@org1.test',
      password_hash: pw,
      name: 'Reviewer One',
      role: 'Reviewer',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('rev-2', {
      id: 'rev-2',
      org_id: 'org-1',
      email: 'rev2@org1.test',
      password_hash: pw,
      name: 'Reviewer Two',
      role: 'Reviewer',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('rev-3', {
      id: 'rev-3',
      org_id: 'org-1',
      email: 'rev3@org1.test',
      password_hash: pw,
      name: 'Reviewer Three',
      role: 'Reviewer',
      timezone: 'Europe/London',
      active: 1,
    });
    db.users.set('admin-1', {
      id: 'admin-1',
      org_id: 'org-1',
      email: 'admin@org1.test',
      password_hash: pw,
      name: 'Admin One',
      role: 'Admin',
      timezone: 'Europe/London',
      active: 1,
    });

    db.applicants.set('appl-1', {
      id: 'appl-1',
      org_id: 'org-1',
      name: 'Green Oak Charity',
      type: 'Charity',
    });

    db.rounds.set('round-1', {
      id: 'round-1',
      org_id: 'org-1',
      name: 'Round 1',
      budget_minor: 100000, // £1,000.00
      currency: 'GBP',
      closing_date: '2026-01-01',
      closing_time: '17:00',
      closing_at_utc: new Date('2026-01-01T17:00:00Z'),
    });

    // Late application requesting £1,500.00 (exceeds round budget of £1,000.00 if awarded full)
    db.applications.set('app-1', {
      id: 'app-1',
      org_id: 'org-1',
      round_id: 'round-1',
      applicant_id: 'appl-1',
      state: 'Submitted',
      processing_status: 'done',
      received_at: new Date('2026-01-02T10:00:00Z'),
      is_late: 1,
      late_accepted_at: null,
      amount_requested_minor: 150000,
      amount_currency: 'GBP',
      programme: 'Environment',
      version: 1,
    });

    const emails: EmailJobPayload[] = [];
    const enqueuer: JobEnqueuer = {
      async enqueueExtractApplication() {},
      async enqueueEmail(p) {
        emails.push(p);
      },
      async enqueueWebhookDelivery() {},
      async enqueueCsvExport() {},
    };

    const app = createApp({
      db,
      enqueuer,
      storage: {
        async putObjectBuffer() {},
        async uploadObjectStream() {},
        async getObjectBuffer() {
          return Buffer.from('');
        },
        async getPresignedDownloadUrl(key) {
          return `http://localhost:9000/heron-grants/${key}`;
        },
      },
    });

    const login = async (email: string) => {
      const r = await invokeApp(app, {
        method: 'POST',
        url: '/api/auth/login',
        body: { email, password: 'Password123!' },
      });
      return r.body.token as string;
    };

    const officerTok = await login('officer@org1.test');
    const rev1Tok = await login('rev1@org1.test');
    const rev2Tok = await login('rev2@org1.test');
    const rev3Tok = await login('rev3@org1.test');
    const adminTok = await login('admin@org1.test');

    // 1. Officer picks up app-1 (Submitted -> Eligibility, version 1 -> 2)
    const pickup = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/pickup',
      headers: { Authorization: `Bearer ${officerTok}` },
      body: { version: 1 },
    });
    expect(pickup.status).toBe(200);
    expect(pickup.body.application.state).toBe('Eligibility');
    expect(pickup.body.application.version).toBe(2);

    // 2. Late application blocked from send-to-review until Admin accepts
    const blockedSend = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/send-to-review',
      headers: { Authorization: `Bearer ${officerTok}` },
      body: { version: 2 },
    });
    expect(blockedSend.status).toBe(400);

    // 3. Admin accepts late application with reason (version 2 -> 3)
    const acceptLate = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/accept-late',
      headers: { Authorization: `Bearer ${adminTok}` },
      body: { version: 2, reason: 'Portal outage reported before deadline' },
    });
    expect(acceptLate.status).toBe(200);
    expect(acceptLate.body.application.version).toBe(3);

    // 4. Officer sends to review -> creates 2 default places (version 3 -> 4)
    const sendRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/send-to-review',
      headers: { Authorization: `Bearer ${officerTok}` },
      body: { version: 3 },
    });
    expect(sendRes.status).toBe(200);
    expect(sendRes.body.application.state).toBe('In review');
    expect(sendRes.body.reviews).toHaveLength(2);

    // Officer cannot claim review for an application they sent to review
    const officerClaim = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/reviews/claim',
      headers: { Authorization: `Bearer ${officerTok}` },
    });
    expect(officerClaim.status).toBe(403);

    // 5. Reviewer 1 claims and submits score (8, 8, 8 -> 8.00)
    const claim1 = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/reviews/claim',
      headers: { Authorization: `Bearer ${rev1Tok}` },
    });
    expect(claim1.status).toBe(200);
    const rev1ReviewId = claim1.body.review.id as string;

    const sub1 = await invokeApp(app, {
      method: 'POST',
      url: `/api/reviews/${rev1ReviewId}/submit`,
      headers: { Authorization: `Bearer ${rev1Tok}` },
      body: { impact: 8, feasibility: 8, value_for_money: 8, comments: 'Strong proposal' },
    });
    expect(sub1.status).toBe(200);
    expect(sub1.body.scoredNow).toBe(false);

    // Reviewer 2 cannot see Reviewer 1's scores before submitting their own
    const detailBeforeRev2 = await invokeApp(app, {
      method: 'GET',
      url: '/api/applications/app-1',
      headers: { Authorization: `Bearer ${rev2Tok}` },
    });
    expect(detailBeforeRev2.status).toBe(200);
    const peerReviewBefore = detailBeforeRev2.body.reviews.find((r: any) => r.id === rev1ReviewId);
    expect(peerReviewBefore.impact_score).toBeNull();
    expect(peerReviewBefore.comments).toBeNull();
    expect(peerReviewBefore.hidden_until_submitted).toBe(true);

    // 6. Reviewer 2 claims & submits (6, 6, 6 -> 6.00) -> application becomes Scored (7.00)
    const claim2 = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/reviews/claim',
      headers: { Authorization: `Bearer ${rev2Tok}` },
    });
    const rev2ReviewId = claim2.body.review.id as string;

    const sub2 = await invokeApp(app, {
      method: 'POST',
      url: `/api/reviews/${rev2ReviewId}/submit`,
      headers: { Authorization: `Bearer ${rev2Tok}` },
      body: { impact: 6, feasibility: 6, value_for_money: 6, comments: 'Moderate impact' },
    });
    expect(sub2.status).toBe(200);
    expect(sub2.body.scoredNow).toBe(true);
    expect(sub2.body.application.state).toBe('Scored');
    expect(sub2.body.application.final_score_hundredths).toBe(700);
    // Sending officer emailed
    expect(emails.some((e) => e.to.includes('officer@org1.test') && e.subject.includes('scored'))).toBe(true);

    // 7. Reviewer 2 declares conflict AFTER scoring -> voids rev2's review, creates replacement place, returns app to In review!
    const conflictRes = await invokeApp(app, {
      method: 'POST',
      url: '/api/conflicts',
      headers: { Authorization: `Bearer ${rev2Tok}` },
      body: { applicant_id: 'appl-1', reason: 'Recently joined board' },
    });
    expect(conflictRes.status).toBe(201);
    expect(conflictRes.body.voidedReviewIds).toEqual([rev2ReviewId]);
    expect(db.applications.get('app-1')?.state).toBe('In review');
    expect(db.applications.get('app-1')?.final_score_hundredths).toBeNull();

    // Reviewer 2 is now blocked from viewing app-1
    const blockedGet = await invokeApp(app, {
      method: 'GET',
      url: '/api/applications/app-1',
      headers: { Authorization: `Bearer ${rev2Tok}` },
    });
    expect(blockedGet.status).toBe(403);

    // 8. Reviewer 3 claims the replacement place and submits (10, 10, 10 -> 10.00) -> Scored at 9.00!
    const claim3 = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/reviews/claim',
      headers: { Authorization: `Bearer ${rev3Tok}` },
    });
    expect(claim3.status).toBe(200);
    const sub3 = await invokeApp(app, {
      method: 'POST',
      url: `/api/reviews/${claim3.body.review.id}/submit`,
      headers: { Authorization: `Bearer ${rev3Tok}` },
      body: { impact: 10, feasibility: 10, value_for_money: 10 },
    });
    expect(sub3.status).toBe(200);
    expect(sub3.body.application.state).toBe('Scored');
    expect(sub3.body.application.final_score_hundredths).toBe(900);

    const currentVersion = Number(sub3.body.application.version);

    // 9. Budget check: award exceeding round budget (120000 > 100000) is refused
    const overBudget = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/award',
      headers: { Authorization: `Bearer ${adminTok}` },
      body: { amount_minor: 120000, version: currentVersion },
    });
    expect(overBudget.status).toBe(409);
    expect(overBudget.body.error.message).toMatch(/budget exceeded/i);

    // 10. Award within budget (90000 <= 100000 and <= 150000 requested) succeeds
    const okAward = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/award',
      headers: { Authorization: `Bearer ${adminTok}` },
      body: { amount_minor: 90000, version: currentVersion },
    });
    expect(okAward.status).toBe(200);
    expect(okAward.body.application.state).toBe('Awarded');

    // 11. Disburse succeeds and is final
    const disburse = await invokeApp(app, {
      method: 'POST',
      url: '/api/applications/app-1/disburse',
      headers: { Authorization: `Bearer ${adminTok}` },
      body: { payment_reference: 'BACS-2026-0001', version: okAward.body.application.version },
    });
    expect(disburse.status).toBe(200);
    expect(disburse.body.application.state).toBe('Disbursed');
  });
});
