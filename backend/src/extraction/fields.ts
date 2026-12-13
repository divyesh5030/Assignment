import { extractEmails } from './parsers.js';

export type ExtractedFieldKey =
  | 'applicant_name'
  | 'charity_number'
  | 'project_title'
  | 'amount_requested'
  | 'project_start_date'
  | 'project_end_date'
  | 'duration_months'
  | 'contact_email';

export interface FieldCandidate {
  value: string;
  confidence: number;
}

interface LabelRule {
  field: ExtractedFieldKey;
  patterns: string[];
  priority: number;
  allowMultiline?: boolean;
  maxLines?: number;
}

const LABEL_RULES: LabelRule[] = [
  {
    field: 'applicant_name',
    patterns: [
      'name of organisation applying',
      'name of organization applying',
      'applicant organisation',
      'applicant organization',
      'organisation name',
      'organization name',
      'lead organisation',
      'lead organization',
      'applicant',
      'organisation',
      'organization',
    ],
    priority: 10,
    allowMultiline: true,
    maxLines: 2,
  },
  {
    field: 'charity_number',
    patterns: [
      'registered charity number',
      'registered charity no',
      'charity registration number',
      'charity reg no',
      'charity number',
      'charity no',
    ],
    priority: 10,
  },
  {
    field: 'project_title',
    patterns: [
      'title of your project',
      'title of project',
      'project title',
      'proposal title',
      'grant title',
      'project name',
      'project',
    ],
    priority: 10,
    allowMultiline: true,
    maxLines: 3,
  },
  {
    field: 'amount_requested',
    patterns: [
      'amount requested',
      'requested amount',
      'funding sought',
      'amount sought',
      'grant requested',
      'funding requested',
      'amount applied for',
    ],
    priority: 10,
  },
  {
    field: 'project_start_date',
    patterns: [
      'project start date',
      'expected start date',
      'proposed start date',
      'project start',
      'commencement date',
      'start date',
    ],
    priority: 10,
  },
  {
    field: 'project_end_date',
    patterns: [
      'project end date',
      'expected end date',
      'completion date',
      'finish date',
      'project end',
      'end date',
    ],
    priority: 10,
  },
  {
    field: 'duration_months',
    patterns: [
      'project duration',
      'project length',
      'duration',
      'length of project',
      'length',
      'timeframe',
    ],
    priority: 10,
  },
  {
    field: 'contact_email',
    patterns: [
      'contact email address',
      'contact email',
      'email address',
      'primary contact email',
      'primary contact',
      'contact',
      'email',
    ],
    priority: 10,
  },
];

// Explicit non-target labels that should still stop multi-line continuation
const STOP_LABELS = [
  'total cost',
  'total project cost',
  'overall budget',
  'total budget',
  'project summary',
  'summary',
  'description',
  'objectives',
  'background',
  'declaration',
  'signature',
  'telephone',
  'phone',
  'address',
  'postcode',
  'website',
  'bank details',
];

function normalizeLabelText(input: string): string {
  return input
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[:\-–—.,*#]/g, ' ')
    .replace(/\b(please|enter|provide|state|your|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchLabelPrefix(segment: string): {
  rule: LabelRule;
  valuePart: string;
} | null {
  // Split at explicit separator ':' or ' - ' or tab if present
  const sepMatch = segment.match(/^([^:\t\-–—]{2,70}?)\s*(?:[:\-–—]+|\t)\s*(.*)$/);
  if (sepMatch) {
    const rawLabel = sepMatch[1]!;
    const rawVal = sepMatch[2]!.trim();
    const normLabel = normalizeLabelText(rawLabel);

    for (const rule of LABEL_RULES) {
      for (const pattern of rule.patterns) {
        if (normLabel === pattern) {
          return { rule, valuePart: rawVal };
        }
      }
    }
  }

  // Fallback: label alone on a line without punctuation (e.g. "Funding sought")
  const normWhole = normalizeLabelText(segment);
  for (const rule of LABEL_RULES) {
    for (const pattern of rule.patterns) {
      if (normWhole === pattern) {
        return { rule, valuePart: '' };
      }
    }
  }

  return null;
}

function isAnyLabelLine(line: string): boolean {
  if (matchLabelPrefix(line)) return true;
  const sepMatch = line.match(/^([^:\t\-–—]{2,70}?)\s*(?:[:\-–—]+|\t)/);
  const candidate = normalizeLabelText(sepMatch ? sepMatch[1]! : line);
  return STOP_LABELS.some((s) => candidate === s || candidate.startsWith(`${s} `));
}

function splitMultiFieldLine(line: string): string[] {
  // Primary split: tab emitted by pdfText when horizontal gap >= 18pt
  if (line.includes('\t')) {
    return line
      .split('\t')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  // Secondary split: if a second labelled field appears mid-line after spaces
  const allPatterns = LABEL_RULES.flatMap((r) => r.patterns).sort((a, b) => b.length - a.length);
  for (const pat of allPatterns) {
    const re = new RegExp(`\\s{2,}(${pat.replace(/\s+/g, '\\s+')}\\s*(?:[:\\-–—]))`, 'i');
    const m = line.match(re);
    if (m && m.index !== undefined && m.index > 3) {
      return [line.slice(0, m.index).trim(), line.slice(m.index).trim()].filter(Boolean);
    }
  }
  return [line.trim()];
}

export function extractFieldCandidates(lines: string[], fullText: string): Partial<Record<ExtractedFieldKey, FieldCandidate>> {
  const result: Partial<Record<ExtractedFieldKey, FieldCandidate>> = {};
  const labelEmails: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const segments = splitMultiFieldLine(rawLine);

    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const seg = segments[sIdx]!;
      const matched = matchLabelPrefix(seg);
      if (!matched) continue;

      let value = matched.valuePart.trim();
      let confidence = 0.95;

      // Value on the line immediately after the label (when single-segment label line)
      if (!value && segments.length === 1 && i + 1 < lines.length) {
        const nextSegs = splitMultiFieldLine(lines[i + 1]!);
        const nextLine = nextSegs[0] ?? '';
        if (nextLine && !isAnyLabelLine(nextLine)) {
          value = nextLine.trim();
          confidence = 0.9;
          i++;
        }
      }

      // Wrapped title / wrapped applicant name
      if (value && matched.rule.allowMultiline && segments.length === 1) {
        const maxExtra = (matched.rule.maxLines ?? 2) - 1;
        let consumed = 0;
        while (consumed < maxExtra && i + 1 < lines.length) {
          const nextRaw = lines[i + 1]!.trim();
          if (!nextRaw || isAnyLabelLine(nextRaw)) break;
          // Stop if next line looks like a bullet or long paragraph (> 100 chars already accumulated)
          if (value.length > 140) break;
          value = `${value} ${nextRaw}`.replace(/\s+/g, ' ').trim();
          i++;
          consumed++;
        }
      }

      if (!value) continue;

      if (matched.rule.field === 'contact_email') {
        const emailsOnField = extractEmails(value);
        if (emailsOnField.length > 0) {
          labelEmails.push(...emailsOnField);
          const existing = result.contact_email;
          if (!existing || confidence > existing.confidence) {
            result.contact_email = { value: emailsOnField[0]!, confidence: 0.96 };
          }
        }
        continue;
      }

      // Keep highest-confidence or first explicit match
      const prev = result[matched.rule.field];
      if (!prev || confidence > prev.confidence) {
        result[matched.rule.field] = { value, confidence };
      }
    }
  }

  // Fallback for contact email if no email appeared on a Contact/Email label
  if (!result.contact_email && labelEmails.length === 0) {
    const allEmails = extractEmails(fullText);
    if (allEmails.length === 1) {
      result.contact_email = { value: allEmails[0]!, confidence: 0.65 };
    } else if (allEmails.length > 1) {
      const preferred =
        allEmails.find((e) => !/^(noreply|no-reply|info|admin|support)@/.test(e)) ??
        allEmails[0]!;
      result.contact_email = { value: preferred, confidence: 0.5 };
    }
  }

  return result;
}
