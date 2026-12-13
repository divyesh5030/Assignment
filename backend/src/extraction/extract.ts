import { extractFieldCandidates } from './fields.js';
import {
  computeDurationFromDates,
  parseAmount,
  parseDate,
  parseDurationMonths,
} from './parsers.js';
import { extractPdfPages } from './pdfText.js';
import { classifyProgramme, type ProgrammeCategory } from './programme.js';

export interface ExtractedFieldValue<T = string> {
  value: T | null;
  confidence: number;
}

export interface ExtractedAmountField {
  value: string | null; // decimal string e.g. "45000.00"
  amountMinor: number | null;
  currency: 'GBP' | 'USD' | 'EUR' | null;
  confidence: number;
}

export interface ExtractionOutput {
  applicant_name: ExtractedFieldValue<string>;
  charity_number: ExtractedFieldValue<string>;
  project_title: ExtractedFieldValue<string>;
  amount_requested: ExtractedAmountField;
  project_start_date: ExtractedFieldValue<string>;
  duration_months: ExtractedFieldValue<string>;
  contact_email: ExtractedFieldValue<string>;
  suggested_programme: ExtractedFieldValue<ProgrammeCategory>;
}

function normaliseLine(line: string): string {
  return line
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .trim();
}

export function extractFromLines(lines: string[]): ExtractionOutput {
  const normLines = lines.map(normaliseLine).filter(Boolean);
  const fullText = normLines.join('\n');
  const candidates = extractFieldCandidates(normLines, fullText);

  // Applicant name
  const applicantName: ExtractedFieldValue<string> = candidates.applicant_name?.value
    ? {
        value: candidates.applicant_name.value.trim(),
        confidence: candidates.applicant_name.confidence,
      }
    : { value: null, confidence: 0 };

  // Charity number
  let charityNumber: ExtractedFieldValue<string> = { value: null, confidence: 0 };
  if (candidates.charity_number?.value) {
    const cleaned = candidates.charity_number.value
      .replace(/[^a-zA-Z0-9\-\/]/g, '')
      .trim();
    if (/^[a-zA-Z0-9\-\/]{4,20}$/.test(cleaned) && /\d{4,}/.test(cleaned)) {
      charityNumber = {
        value: cleaned.toUpperCase(),
        confidence: candidates.charity_number.confidence,
      };
    }
  }

  // Project title
  const projectTitle: ExtractedFieldValue<string> = candidates.project_title?.value
    ? {
        value: candidates.project_title.value.trim(),
        confidence: candidates.project_title.confidence,
      }
    : { value: null, confidence: 0 };

  // Amount requested
  let amountRequested: ExtractedAmountField = {
    value: null,
    amountMinor: null,
    currency: null,
    confidence: 0,
  };
  if (candidates.amount_requested?.value) {
    const parsedAmt = parseAmount(candidates.amount_requested.value);
    if (parsedAmt) {
      amountRequested = {
        value: parsedAmt.display,
        amountMinor: parsedAmt.amountMinor,
        currency: parsedAmt.currency,
        confidence: Number(
          Math.min(candidates.amount_requested.confidence, parsedAmt.confidence).toFixed(2)
        ),
      };
    }
  }

  // Project start date
  let startDate: ExtractedFieldValue<string> = { value: null, confidence: 0 };
  if (candidates.project_start_date?.value) {
    const parsedStart = parseDate(candidates.project_start_date.value);
    if (parsedStart) {
      startDate = {
        value: parsedStart.isoDate,
        confidence: Number(
          Math.min(candidates.project_start_date.confidence, parsedStart.confidence).toFixed(2)
        ),
      };
    }
  }

  // Duration in months (explicit or computed from start + end dates)
  let durationMonths: ExtractedFieldValue<string> = { value: null, confidence: 0 };
  if (candidates.duration_months?.value) {
    const parsedDur = parseDurationMonths(candidates.duration_months.value);
    if (parsedDur) {
      durationMonths = {
        value: String(parsedDur.months),
        confidence: Number(
          Math.min(candidates.duration_months.confidence, parsedDur.confidence).toFixed(2)
        ),
      };
    }
  } else if (startDate.value && candidates.project_end_date?.value) {
    const parsedEnd = parseDate(candidates.project_end_date.value);
    if (parsedEnd) {
      const computed = computeDurationFromDates(startDate.value, parsedEnd.isoDate);
      if (computed) {
        durationMonths = {
          value: String(computed.months),
          confidence: Number(
            Math.min(startDate.confidence, parsedEnd.confidence, computed.confidence).toFixed(2)
          ),
        };
      }
    }
  }

  // Contact email
  const contactEmail: ExtractedFieldValue<string> = candidates.contact_email?.value
    ? {
        value: candidates.contact_email.value,
        confidence: candidates.contact_email.confidence,
      }
    : { value: null, confidence: 0 };

  // Programme classification (prefer title + body text)
  const classificationText = [projectTitle.value ?? '', fullText].join('\n');
  const prog = classifyProgramme(classificationText);

  return {
    applicant_name: applicantName,
    charity_number: charityNumber,
    project_title: projectTitle,
    amount_requested: amountRequested,
    project_start_date: startDate,
    duration_months: durationMonths,
    contact_email: contactEmail,
    suggested_programme: {
      value: prog.programme,
      confidence: prog.confidence,
    },
  };
}

export async function extractFromPdfBuffer(buffer: Buffer): Promise<ExtractionOutput> {
  const { lines } = await extractPdfPages(buffer);
  return extractFromLines(lines);
}
