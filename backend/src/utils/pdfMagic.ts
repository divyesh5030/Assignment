/**
 * Verifies PDF magic bytes (%PDF-) at the start of the uploaded file buffer.
 */
export function hasPdfMagicBytes(buffer: Buffer): boolean {
  if (buffer.length < 5) return false;
  return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
}

export function sanitizePdfFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? 'application.pdf';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}
