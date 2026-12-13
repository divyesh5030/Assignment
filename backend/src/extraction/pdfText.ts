import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';

export class NoTextFoundError extends Error {
  constructor() {
    super('no text found');
    this.name = 'NoTextFoundError';
  }
}

export interface PdfTextPage {
  pageNumber: number;
  lines: string[];
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
}

function normalizeHeaderFooterLine(line: string): string {
  return line
    .trim()
    .toLowerCase()
    .replace(/\bpage\s+\d+(?:\s+of\s+\d+)?\b/g, 'page #')
    .replace(/\b\d+\s*\/\s*\d+\b/g, '#/#')
    .replace(/\s+/g, ' ');
}

function groupPageItemsIntoLines(items: PositionedItem[]): string[] {
  const nonEmpty = items.filter((it) => it.str.trim().length > 0);
  if (nonEmpty.length === 0) return [];

  // Sort top-to-bottom (higher y is higher on PDF page), then left-to-right
  nonEmpty.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: PositionedItem[][] = [];
  for (const item of nonEmpty) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0]!.y - item.y) <= 3.5) {
      lastRow.push(item);
    } else {
      rows.push([item]);
    }
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let line = '';
    let prevEnd = 0;

    for (let i = 0; i < row.length; i++) {
      const curr = row[i]!;
      const text = curr.str.trim();
      if (!text) continue;

      if (i > 0) {
        const gap = curr.x - prevEnd;
        // Large horizontal gap suggests separate column / second field on same line
        if (gap >= 18) {
          line += '\t';
        } else if (gap >= 1.5 && !line.endsWith(' ') && !text.startsWith(':')) {
          line += ' ';
        }
      }
      line += text;
      prevEnd = curr.x + Math.max(curr.width, text.length * 4);
    }

    const cleaned = line.replace(/[ ]{2,}/g, ' ').trim();
    if (cleaned.length > 0) {
      lines.push(cleaned);
    }
  }

  return lines;
}

export function stripRepeatedHeadersAndFooters(pages: PdfTextPage[]): PdfTextPage[] {
  if (pages.length < 2) return pages;

  const topCounts = new Map<string, number>();
  const bottomCounts = new Map<string, number>();

  for (const page of pages) {
    const topSeen = new Set<string>();
    const bottomSeen = new Set<string>();

    for (const line of page.lines.slice(0, 2)) {
      const norm = normalizeHeaderFooterLine(line);
      if (norm) topSeen.add(norm);
    }
    for (const line of page.lines.slice(-2)) {
      const norm = normalizeHeaderFooterLine(line);
      if (norm) bottomSeen.add(norm);
    }

    for (const norm of topSeen) topCounts.set(norm, (topCounts.get(norm) ?? 0) + 1);
    for (const norm of bottomSeen) bottomCounts.set(norm, (bottomCounts.get(norm) ?? 0) + 1);
  }

  const threshold = Math.max(2, Math.ceil(pages.length * 0.6));
  const repeatedHeaders = new Set(
    [...topCounts.entries()].filter(([, c]) => c >= threshold).map(([k]) => k)
  );
  const repeatedFooters = new Set(
    [...bottomCounts.entries()].filter(([, c]) => c >= threshold).map(([k]) => k)
  );

  return pages.map((page) => {
    const filtered = page.lines.filter((line, idx) => {
      const norm = normalizeHeaderFooterLine(line);
      if (idx < 2 && repeatedHeaders.has(norm)) return false;
      if (idx >= page.lines.length - 2 && repeatedFooters.has(norm)) return false;
      return true;
    });
    return { pageNumber: page.pageNumber, lines: filtered };
  });
}

export async function extractPdfPages(buffer: Buffer): Promise<{
  pages: PdfTextPage[];
  lines: string[];
  rawText: string;
}> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    useWorkerFetch: false,
    isEvalSupported: false,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const rawPages: PdfTextPage[] = [];

    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const textContent = await page.getTextContent();
      const positioned: PositionedItem[] = [];

      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          const transform = item.transform as number[];
          positioned.push({
            str: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
            width: typeof item.width === 'number' ? item.width : 0,
          });
        }
      }

      rawPages.push({
        pageNumber: p,
        lines: groupPageItemsIntoLines(positioned),
      });
    }

    const totalText = rawPages
      .flatMap((p) => p.lines)
      .join('')
      .trim();
    if (!totalText) {
      throw new NoTextFoundError();
    }

    const pages = stripRepeatedHeadersAndFooters(rawPages);
    const lines = pages.flatMap((p) => p.lines);
    const rawText = lines.join('\n').trim();
    if (!rawText) {
      throw new NoTextFoundError();
    }

    return { pages, lines, rawText };
  } finally {
    await pdfDoc.destroy();
  }
}
