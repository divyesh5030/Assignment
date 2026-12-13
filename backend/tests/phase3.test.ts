import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { describe, expect, it } from 'vitest';
import type { QueryResult, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { extractFromPdfBuffer } from '../src/extraction/extract.js';
import { NoTextFoundError } from '../src/extraction/pdfText.js';
import { parseAmount, parseDate, parseDurationMonths } from '../src/extraction/parsers.js';
import { processExtractApplicationJob } from '../src/jobs/extractApplication.js';
import type { DbExecutor } from '../src/db.js';
import type { RealtimeEvent, RealtimePublisher } from '../src/services/realtime.js';
import type { StorageService } from '../src/storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const samplesDir = process.env.SAMPLES_DIR || path.resolve(__dirname, '../../samples');

function makePdf(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

describe('Phase 3: PDF Extraction Pipeline', () => {
  it('parses amounts, dates, and durations accurately without floats', () => {
    expect(parseAmount('£ 12 500.50')).toMatchObject({ amountMinor: 1250050, currency: 'GBP' });
    expect(parseAmount('€1,250')).toMatchObject({ amountMinor: 125000, currency: 'EUR' });
    expect(parseAmount('$99.95')).toMatchObject({ amountMinor: 9995, currency: 'USD' });
    expect(parseAmount('GBP 45,000')).toMatchObject({ amountMinor: 4500000, currency: 'GBP' });

    expect(parseDate('2027-01-11')).toMatchObject({ isoDate: '2027-01-11' });
    expect(parseDate('11 January 2027')).toMatchObject({ isoDate: '2027-01-11' });
    expect(parseDate('January 11, 2027')).toMatchObject({ isoDate: '2027-01-11' });
    expect(parseDate('1st October 2027')).toMatchObject({ isoDate: '2027-10-01' });

    const ambig = parseDate('04/07/2027');
    const unambig = parseDate('25/03/2027');
    expect(ambig?.isoDate).toBe('2027-07-04');
    expect(unambig?.isoDate).toBe('2027-03-25');
    expect(ambig!.confidence).toBeLessThan(unambig!.confidence);

    expect(parseDurationMonths('18 mths')?.months).toBe(18);
    expect(parseDurationMonths('1.5 years')?.months).toBe(18);
    expect(parseDurationMonths('2 years')?.months).toBe(24);
  });

  it('extracts sample-01-standard-education.pdf cleanly', async () => {
    const buf = await fs.readFile(path.join(samplesDir, 'sample-01-standard-education.pdf'));
    const out = await extractFromPdfBuffer(buf);

    expect(out.applicant_name.value).toBe('Bright Futures Learning Trust');
    expect(out.charity_number.value).toBe('1148921');
    expect(out.project_title.value).toContain('Community Numeracy');
    expect(out.amount_requested.amountMinor).toBe(4500000);
    expect(out.amount_requested.currency).toBe('GBP');
    expect(out.project_start_date.value).toBe('2027-01-11');
    expect(out.duration_months.value).toBe('18');
    expect(out.contact_email.value).toBe('grants@brightfutures.org.uk');
    expect(out.suggested_programme.value).toBe('Education');
  });

  it('extracts sample-02-complex-layout.pdf with headers/footers, wrapped title, next-line value, 2-col line, and multi-emails', async () => {
    const buf = await fs.readFile(path.join(samplesDir, 'sample-02-complex-layout.pdf'));
    const out = await extractFromPdfBuffer(buf);

    expect(out.applicant_name.value).toBe('Meadowside Wetland Conservation');
    expect(out.charity_number.value).toBe('SC048112');
    expect(out.project_title.value).toBe(
      'Restoring Urban River Wetlands and Volunteer Biodiversity Corridors'
    );
    expect(out.amount_requested.amountMinor).toBe(1250000);
    expect(out.amount_requested.currency).toBe('GBP');
    expect(out.project_start_date.value).toBe('2027-10-01');
    expect(out.duration_months.value).toBe('18');
    expect(out.contact_email.value).toBe('sarah.jones@meadowside-wetlands.org');
    expect(out.suggested_programme.value).toBe('Environment');
  });

  it('extracts sample-03-odd-dates-usd.pdf computing duration from start and end dates', async () => {
    const buf = await fs.readFile(path.join(samplesDir, 'sample-03-odd-dates-usd.pdf'));
    const out = await extractFromPdfBuffer(buf);

    expect(out.applicant_name.value).toBe('Harbour Youth Theatre Collective');
    expect(out.amount_requested.amountMinor).toBe(2550050);
    expect(out.amount_requested.currency).toBe('USD');
    expect(out.project_start_date.value).toBe('2027-01-11');
    expect(out.duration_months.value).toBe('18');
    expect(out.suggested_programme.value).toBe('Arts and culture');
  });

  it('returns null with confidence 0 for missing fields in sample-04-missing-fields.pdf', async () => {
    const buf = await fs.readFile(path.join(samplesDir, 'sample-04-missing-fields.pdf'));
    const out = await extractFromPdfBuffer(buf);

    expect(out.applicant_name.value).toBe('Oakwood Wellbeing Hub');
    expect(out.charity_number).toEqual({ value: null, confidence: 0 });
    expect(out.amount_requested.value).toBeNull();
    expect(out.amount_requested.confidence).toBe(0);
    expect(out.contact_email).toEqual({ value: null, confidence: 0 });
    expect(out.project_start_date.value).toBe('2027-07-04');
    expect(out.project_start_date.confidence).toBeLessThan(0.75);
    expect(out.duration_months.value).toBe('24');
    expect(out.suggested_programme.value).toBe('Health');
  });

  it('fails with "no text found" on sample-05-blank.pdf', async () => {
    const buf = await fs.readFile(path.join(samplesDir, 'sample-05-blank.pdf'));
    await expect(extractFromPdfBuffer(buf)).rejects.toThrow(NoTextFoundError);
    await expect(extractFromPdfBuffer(buf)).rejects.toThrow('no text found');
  });

  it('handles generated odd-format PDFs (EUR, mths, total cost distraction) and preserves user corrections in worker job', async () => {
    const customPdf = await makePdf((doc) => {
      doc.fontSize(11);
      doc.text('Applicant organisation: Civic Food Share');
      doc.text('Total cost: €80,000');
      doc.text('Requested amount: € 15,750.25');
      doc.text('Start date: 2027-05-01   Length: 18 mths');
      doc.text('Contact: team@civicfood.org');
      doc.text('Community food bank and local volunteers hub.');
    });

    const apps = new Map<string, Record<string, unknown>>([
      [
        'app-1',
        {
          id: 'app-1',
          org_id: 'org-1',
          pdf_s3_key: 'orgs/org-1/applications/app-1/app.pdf',
          processing_status: 'queued',
          processing_error: null,
          programme: 'Other',
          amount_requested_minor: null,
          amount_currency: null,
        },
      ],
      [
        'app-blank',
        {
          id: 'app-blank',
          org_id: 'org-1',
          pdf_s3_key: 'orgs/org-1/applications/app-blank/blank.pdf',
          processing_status: 'queued',
          processing_error: null,
        },
      ],
    ]);

    const values = new Map<string, Record<string, unknown>>([
      [
        'val-corrected',
        {
          id: 'val-corrected',
          org_id: 'org-1',
          application_id: 'app-1',
          field_name: 'project_title',
          extracted_value: 'Old Extracted Title',
          extracted_currency: null,
          confidence: 0.5,
          corrected_value: 'User Corrected Title',
          corrected_currency: null,
          corrected_by: 'officer-1',
          corrected_at: new Date(),
        },
      ],
    ]);

    const fakeDb: DbExecutor = {
      async execute<T extends QueryResult = RowDataPacket[]>(
        sql: string,
        params: unknown[] = []
      ): Promise<[T, unknown]> {
        const norm = sql.replace(/`/g, '').replace(/\s+/g, ' ').trim();
        if (norm.startsWith('SELECT * FROM applications WHERE org_id = ? AND id = ?')) {
          const row = apps.get(String(params[1]));
          return [(row && row.org_id === params[0] ? [row] : []) as unknown as T, undefined];
        }
        if (norm.startsWith('SELECT * FROM application_values WHERE org_id = ? AND application_id = ?')) {
          const rows = [...values.values()].filter(
            (v) => v.org_id === params[0] && v.application_id === params[1]
          );
          return [rows as unknown as T, undefined];
        }
        if (norm.startsWith('SELECT * FROM org_settings WHERE org_id = ?')) {
          return [[{ org_id: 'org-1', currency: 'GBP', timezone: 'Europe/London' }] as unknown as T, undefined];
        }
        if (norm.startsWith('UPDATE applications SET')) {
          const id = String(params[params.length - 2]);
          const app = apps.get(id)!;
          const cols = norm
            .match(/^UPDATE applications SET (.+) WHERE/)![1]!
            .split(',')
            .map((s) => s.trim().split(' = ')[0]!);
          cols.forEach((c, i) => {
            app[c] = params[i];
          });
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        if (norm.startsWith('UPDATE application_values SET extracted_value = ?, extracted_currency = ?, confidence = ?')) {
          const row = values.get(String(params[3]))!;
          row.extracted_value = params[0];
          row.extracted_currency = params[1];
          row.confidence = params[2];
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        if (norm.startsWith('INSERT INTO application_values')) {
          const cols = norm.match(/\(([^)]+)\) VALUES/)![1]!.split(',').map((c) => c.trim());
          const row: Record<string, unknown> = {};
          cols.forEach((c, i) => (row[c] = params[i]));
          values.set(String(row.id), row);
          return [{ affectedRows: 1 } as ResultSetHeader as T, undefined];
        }
        throw new Error(`Unhandled SQL in phase3 test: ${norm}`);
      },
    };

    const blankBuf = await fs.readFile(path.join(samplesDir, 'sample-05-blank.pdf'));
    const storage: StorageService = {
      async putObjectBuffer() {},
      async uploadObjectStream() {},
      async getObjectBuffer(key) {
        return key.includes('blank') ? blankBuf : customPdf;
      },
      async getPresignedDownloadUrl() {
        return '';
      },
    };

    const events: Array<Omit<RealtimeEvent, 'timestamp'>> = [];
    const realtime: RealtimePublisher = {
      async publish(e) {
        events.push(e);
      },
    };

    await processExtractApplicationJob({
      db: fakeDb,
      storage,
      realtime,
      orgId: 'org-1',
      applicationId: 'app-1',
    });

    const app1 = apps.get('app-1')!;
    expect(app1.processing_status).toBe('done');
    expect(app1.amount_requested_minor).toBe(1575025);
    expect(app1.amount_currency).toBe('EUR');
    expect(app1.programme).toBe('Community');
    expect(values.get('val-corrected')?.corrected_value).toBe('User Corrected Title');

    await processExtractApplicationJob({
      db: fakeDb,
      storage,
      realtime,
      orgId: 'org-1',
      applicationId: 'app-blank',
    });

    const appBlank = apps.get('app-blank')!;
    expect(appBlank.processing_status).toBe('failed');
    expect(appBlank.processing_error).toBe('no text found');
    expect(events.map((e) => e.type)).toEqual([
      'application.extracted',
      'application.extraction_failed',
    ]);
  });

  it('extracts all three brief reference sample PDF layouts accurately', async () => {
    const sample1Pdf = await makePdf((doc) => {
      doc.fontSize(11);
      doc.text('GRANT APPLICATION');
      doc.text('Applicant: Lantern Reading Project');
      doc.text('Charity number: 1158803');
      doc.text('Project title: Reading buddies for primary schools');
      doc.text('Amount requested: £24,000.00');
      doc.text('Project start: 2027-01-20');
      doc.text('Duration: 12 months');
      doc.text('Contact: info@lanternreading.org.uk');
      doc.moveDown();
      doc.text('Summary');
      doc.text('Volunteers read weekly with 200 pupils who are behind in reading.');
    });

    const out1 = await extractFromPdfBuffer(sample1Pdf);
    expect(out1.applicant_name.value).toBe('Lantern Reading Project');
    expect(out1.charity_number.value).toBe('1158803');
    expect(out1.project_title.value).toBe('Reading buddies for primary schools');
    expect(out1.amount_requested.amountMinor).toBe(2400000);
    expect(out1.amount_requested.currency).toBe('GBP');
    expect(out1.project_start_date.value).toBe('2027-01-20');
    expect(out1.duration_months.value).toBe('12');
    expect(out1.contact_email.value).toBe('info@lanternreading.org.uk');
    expect(out1.suggested_programme.value).toBe('Education');

    const sample2Pdf = await makePdf((doc) => {
      doc.fontSize(11);
      doc.text('Application for funding');
      doc.text('Organisation name: Meadowbank Bee Keepers');
      doc.text('Registered charity no. 1172290');
      doc.text('Project: Pollinator corridors in town parks');
      doc.text('Funding sought: €18,500');
      doc.text('Start date: 9 February 2027');
      doc.text('Project length: 18 months');
      doc.text('Email: hive@meadowbankbees.org');
      doc.moveDown();
      doc.text('Planting wildflower strips and installing hives across six parks.');
    });

    const out2 = await extractFromPdfBuffer(sample2Pdf);
    expect(out2.applicant_name.value).toBe('Meadowbank Bee Keepers');
    expect(out2.charity_number.value).toBe('1172290');
    expect(out2.project_title.value).toBe('Pollinator corridors in town parks');
    expect(out2.amount_requested.amountMinor).toBe(1850000);
    expect(out2.amount_requested.currency).toBe('EUR');
    expect(out2.project_start_date.value).toBe('2027-02-09');
    expect(out2.duration_months.value).toBe('18');
    expect(out2.contact_email.value).toBe('hive@meadowbankbees.org');
    expect(out2.suggested_programme.value).toBe('Environment');

    const sample3Pdf = await makePdf((doc) => {
      doc.fontSize(11);
      doc.text('GRANT APPLICATION');
      doc.text('Applicant: Quayside Recovery Café');
      doc.text('Charity number: 1188410');
      doc.text('Project title: Peer support café for people in recovery');
      doc.text('Amount requested: $35,000.00');
      doc.text('Project start: 2027-03-11');
      doc.text('Duration: 24 months');
      doc.text('Contact: team@quaysidecafe.org');
      doc.moveDown();
      doc.text('Summary');
      doc.text('A daily café run by and for people recovering from addiction, with peer mentors.');
    });

    const out3 = await extractFromPdfBuffer(sample3Pdf);
    expect(out3.applicant_name.value).toBe('Quayside Recovery Café');
    expect(out3.charity_number.value).toBe('1188410');
    expect(out3.project_title.value).toBe('Peer support café for people in recovery');
    expect(out3.amount_requested.amountMinor).toBe(3500000);
    expect(out3.amount_requested.currency).toBe('USD');
    expect(out3.project_start_date.value).toBe('2027-03-11');
    expect(out3.duration_months.value).toBe('24');
    expect(out3.contact_email.value).toBe('team@quaysidecafe.org');
    expect(out3.suggested_programme.value).toBe('Health');
  });
});
