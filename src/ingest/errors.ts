/** Base class for problems with a document the caller sent; the API maps these to HTTP 4xx. */
export type IngestionErrorCode = 'unsupported_format' | 'corrupt_document' | 'empty_document';

export class IngestionError extends Error {
  readonly code: IngestionErrorCode;

  constructor(message: string, code: IngestionErrorCode) {
    super(message);
    this.name = 'IngestionError';
    this.code = code;
  }
}

export class UnsupportedFormatError extends IngestionError {
  constructor(filename: string) {
    super(`Unsupported file "${filename}". Accepted formats: .pdf, .docx, .xlsx`, 'unsupported_format');
    this.name = 'UnsupportedFormatError';
  }
}

export class CorruptDocumentError extends IngestionError {
  constructor(filename: string, reason: string) {
    super(`Could not read "${filename}": ${reason}`, 'corrupt_document');
    this.name = 'CorruptDocumentError';
  }
}

export class EmptyDocumentError extends IngestionError {
  constructor(filename: string) {
    super(
      `"${filename}" has no extractable text (a scanned PDF without OCR, or an empty file)`,
      'empty_document',
    );
    this.name = 'EmptyDocumentError';
  }
}
