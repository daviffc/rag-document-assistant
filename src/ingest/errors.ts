/** Base class for problems with a document the caller sent; the API maps these to HTTP 4xx. */
export class IngestionError extends Error {
  constructor(
    message: string,
    public readonly code: 'unsupported_format' | 'corrupt_document' | 'empty_document',
  ) {
    super(message);
    this.name = 'IngestionError';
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
