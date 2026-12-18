import { extname } from 'node:path';
import mammoth from 'mammoth';
import readXlsxFile from 'read-excel-file/node';
import { extractText, getDocumentProxy } from 'unpdf';
import { CorruptDocumentError, EmptyDocumentError, UnsupportedFormatError } from './errors.ts';
import type { DocumentFormat, DocumentSegment, ParsedDocument } from './types.ts';

const PDF_MAGIC = Buffer.from('%PDF-');
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]); // DOCX and XLSX are ZIP containers

/**
 * Picks the format from the file extension and checks that the bytes agree, so a renamed
 * file fails with a clear message instead of a parser stack trace.
 */
export function detectFormat(filename: string, content: Buffer): DocumentFormat {
  const extension = extname(filename).toLowerCase();
  const format: DocumentFormat | undefined =
    extension === '.pdf' ? 'pdf' : extension === '.docx' ? 'docx' : extension === '.xlsx' ? 'xlsx' : undefined;
  if (format === undefined) throw new UnsupportedFormatError(filename);

  const expectedMagic = format === 'pdf' ? PDF_MAGIC : ZIP_MAGIC;
  if (!content.subarray(0, expectedMagic.length).equals(expectedMagic)) {
    throw new CorruptDocumentError(filename, `content is not a valid ${format.toUpperCase()} file`);
  }
  return format;
}

export async function parseDocument(filename: string, content: Buffer): Promise<ParsedDocument> {
  const format = detectFormat(filename, content);
  let segments: DocumentSegment[];
  try {
    segments =
      format === 'pdf' ? await parsePdf(content) : format === 'docx' ? await parseDocx(content) : await parseXlsx(content);
  } catch (error) {
    throw new CorruptDocumentError(filename, error instanceof Error ? error.message : String(error));
  }

  const nonEmpty = segments
    .map((segment) => ({ ...segment, text: normalizeWhitespace(segment.text) }))
    .filter((segment) => segment.text.length > 0);
  if (nonEmpty.length === 0) throw new EmptyDocumentError(filename);
  return { filename, format, segments: nonEmpty };
}

/** One segment per page, so every chunk can cite its page number. */
async function parsePdf(content: Buffer): Promise<DocumentSegment[]> {
  // pdf.js takes ownership of the array it receives, so pass a copy.
  const pdf = await getDocumentProxy(new Uint8Array(content));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    return text.map((pageText, i) => ({ location: { kind: 'page', page: i + 1 }, text: pageText }));
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** DOCX has no fixed pages (layout depends on the viewer), so the whole body is one segment. */
async function parseDocx(content: Buffer): Promise<DocumentSegment[]> {
  const { value } = await mammoth.extractRawText({ buffer: content });
  return [{ location: { kind: 'body' }, text: value }];
}

/**
 * One segment per sheet. The first non-empty row is treated as the header and every data row is
 * rendered as "Header: value; Header: value", so a row is self-describing when retrieved alone.
 */
async function parseXlsx(content: Buffer): Promise<DocumentSegment[]> {
  const sheets = await readXlsxFile(content);
  return sheets.map(({ sheet, data }) => ({
    location: { kind: 'sheet', sheet },
    text: renderSheet(data.map((row) => row.map(formatCell))),
  }));
}

export function renderSheet(rows: string[][]): string {
  const nonEmptyRows = rows.filter((row) => row.some((cell) => cell !== ''));
  const [header, ...dataRows] = nonEmptyRows;
  if (header === undefined) return '';
  if (dataRows.length === 0) return header.filter((cell) => cell !== '').join('; ');

  // Paragraph breaks between rows let the chunker keep rows whole.
  return dataRows
    .map((row) =>
      row
        .map((cell, column) => {
          if (cell === '') return undefined;
          const title = header[column] ?? '';
          return title === '' ? cell : `${title}: ${cell}`;
        })
        .filter((part): part is string => part !== undefined)
        .join('; '),
    )
    .filter((line) => line !== '')
    .join('\n\n');
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).trim();
}

/** Collapses runs of spaces and of blank lines, keeping paragraph breaks (two newlines). */
function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
