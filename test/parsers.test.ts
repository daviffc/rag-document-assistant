import { describe, expect, it } from 'vitest';
import {
  CorruptDocumentError,
  EmptyDocumentError,
  ingestDocument,
  parseDocument,
  renderSheet,
  UnsupportedFormatError,
} from '../src/ingest/index.ts';
import { buildDocx, buildPdf, buildXlsx } from './helpers/documents.ts';

describe('parseDocument', () => {
  it('extracts PDF text page by page', async () => {
    const pdf = await buildPdf([
      ['Oil change: every 2000 operating hours.', 'Use ISO VG 46 oil.'],
      ['Fault E01 means the motor is overheating.'],
    ]);
    const parsed = await parseDocument('manual.pdf', pdf);
    expect(parsed.format).toBe('pdf');
    expect(parsed.segments).toEqual([
      { location: { kind: 'page', page: 1 }, text: 'Oil change: every 2000 operating hours.\nUse ISO VG 46 oil.' },
      { location: { kind: 'page', page: 2 }, text: 'Fault E01 means the motor is overheating.' },
    ]);
  });

  it('skips blank PDF pages but keeps the real page numbers', async () => {
    const pdf = await buildPdf([['Cover'], [], ['Warranty: 24 months.']]);
    const parsed = await parseDocument('manual.pdf', pdf);
    expect(parsed.segments.map((segment) => segment.location)).toEqual([
      { kind: 'page', page: 1 },
      { kind: 'page', page: 3 },
    ]);
  });

  it('extracts DOCX paragraphs as one body segment', async () => {
    const docx = await buildDocx('Safety', ['Wear insulated gloves.', 'Disconnect power before opening the panel.']);
    const parsed = await parseDocument('safety.docx', docx);
    expect(parsed.format).toBe('docx');
    expect(parsed.segments).toEqual([
      {
        location: { kind: 'body' },
        text: 'Safety\n\nWear insulated gloves.\n\nDisconnect power before opening the panel.',
      },
    ]);
  });

  it('renders each XLSX sheet as self-describing rows', async () => {
    const xlsx = await buildXlsx([
      { name: 'Specs', rows: [['Model', 'Max pressure (bar)'], ['AX-100', 8], ['AX-200', 10]] },
      { name: 'Faults', rows: [['Code', 'Meaning'], ['E01', 'Overheating']] },
    ]);
    const parsed = await parseDocument('specs.xlsx', xlsx);
    expect(parsed.format).toBe('xlsx');
    expect(parsed.segments).toEqual([
      {
        location: { kind: 'sheet', sheet: 'Specs' },
        text: 'Model: AX-100; Max pressure (bar): 8\n\nModel: AX-200; Max pressure (bar): 10',
      },
      { location: { kind: 'sheet', sheet: 'Faults' }, text: 'Code: E01; Meaning: Overheating' },
    ]);
  });

  it('rejects unsupported extensions', async () => {
    await expect(parseDocument('notes.txt', Buffer.from('hello'))).rejects.toBeInstanceOf(UnsupportedFormatError);
  });

  it('rejects a file whose bytes do not match its extension', async () => {
    const docx = await buildDocx('Title', ['Body']);
    await expect(parseDocument('renamed.pdf', docx)).rejects.toBeInstanceOf(CorruptDocumentError);
  });

  it('reports a truncated file as corrupt instead of crashing', async () => {
    const docx = await buildDocx('Title', ['Body']);
    await expect(parseDocument('broken.docx', docx.subarray(0, 64))).rejects.toBeInstanceOf(CorruptDocumentError);
  });

  it('rejects a document without text', async () => {
    const pdf = await buildPdf([[], []]);
    await expect(parseDocument('scanned.pdf', pdf)).rejects.toBeInstanceOf(EmptyDocumentError);
  });
});

describe('renderSheet', () => {
  it('skips empty rows and cells and handles a header-only sheet', () => {
    expect(renderSheet([['A', 'B'], ['', ''], ['1', '']])).toBe('A: 1');
    expect(renderSheet([['Only', 'headers']])).toBe('Only; headers');
    expect(renderSheet([])).toBe('');
  });
});

describe('ingestDocument', () => {
  it('returns chunks that cite their page', async () => {
    const pdf = await buildPdf([['Page one text.'], ['Page two text.']]);
    const { chunks } = await ingestDocument('manual.pdf', pdf, { maxTokens: 100, overlapTokens: 10 });
    expect(chunks).toEqual([
      { index: 0, text: 'Page one text.', tokenCount: 4, location: { kind: 'page', page: 1 } },
      { index: 1, text: 'Page two text.', tokenCount: 4, location: { kind: 'page', page: 2 } },
    ]);
  });
});
