import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { ValidationError } from './errors.js';
import { hasPdfMagicBytes } from '../utils/pdfMagic.js';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;

const pdfMulter = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES },
});

/**
 * Ensures a multipart PDF file was uploaded and passes the %PDF- magic-byte signature check.
 */
export function requireValidPdfFile(req: Request, _res: Response, next: NextFunction): void {
  if (!req.file) {
    next(new ValidationError('PDF file is required in "file" multipart field'));
    return;
  }
  if (!hasPdfMagicBytes(req.file.buffer)) {
    next(new ValidationError('Invalid file: only PDF files starting with %PDF- are accepted'));
    return;
  }
  next();
}

/**
 * Reusable Express middleware stack for single-PDF uploads (10 MB limit + %PDF- magic-byte check).
 */
export const uploadSinglePdf = [pdfMulter.single('file'), requireValidPdfFile];
