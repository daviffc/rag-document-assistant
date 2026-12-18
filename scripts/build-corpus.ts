/**
 * Renders the fictitious manuals in scripts/corpus/content.ts to real PDF, DOCX and XLSX files in
 * data/corpus/. The generated files are committed so the eval and the demo always ingest the same
 * bytes through the same parsers that handle user uploads.
 *
 * Usage: npm run corpus
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import { PDFDocument, StandardFonts, type PDFFont } from 'pdf-lib';
import writeXlsxFile from 'write-excel-file/node';
import { CORPUS } from './corpus/content.ts';
import type { DocxManual, PdfManual, XlsxManual } from './corpus/types.ts';

const OUTPUT_DIR = join(import.meta.dirname, '..', 'data', 'corpus');
// Fixed metadata dates keep the generated PDFs stable between runs.
const FIXED_DATE = new Date('2026-01-01T00:00:00Z');

const PAGE = { width: 595, height: 842, margin: 56 }; // A4 in points
const BODY = { size: 11, leading: 15 };
const HEADING = { size: 14, leading: 22 };

async function renderPdf(manual: PdfManual): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(manual.title);
  pdf.setAuthor('rag-document-assistant (fictitious corpus)');
  pdf.setCreationDate(FIXED_DATE);
  pdf.setModificationDate(FIXED_DATE);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const maxWidth = PAGE.width - 2 * PAGE.margin;

  for (const blocks of manual.pages) {
    const page = pdf.addPage([PAGE.width, PAGE.height]);
    let y = PAGE.height - PAGE.margin;
    for (const block of blocks) {
      const isHeading = block.startsWith('# ');
      const style = isHeading ? HEADING : BODY;
      const font = isHeading ? bold : regular;
      const text = isHeading ? block.slice(2) : block;
      for (const line of wrap(text, font, style.size, maxWidth)) {
        if (y < PAGE.margin) {
          throw new Error(`${manual.filename}: page content overflows; move text to another page`);
        }
        page.drawText(line, { x: PAGE.margin, y, size: style.size, font });
        y -= style.leading;
      }
      y -= BODY.leading / 2; // paragraph spacing
    }
  }
  return Buffer.from(await pdf.save());
}

function wrap(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line === '' ? word : `${line} ${word}`;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || line === '') {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

async function renderDocx(manual: DocxManual): Promise<Buffer> {
  const doc = new Document({
    title: manual.title,
    creator: 'rag-document-assistant (fictitious corpus)',
    sections: [
      {
        children: manual.sections.flatMap(({ heading, paragraphs }) => [
          new Paragraph({ text: heading, heading: HeadingLevel.HEADING_1 }),
          ...paragraphs.map((text) => new Paragraph(text)),
        ]),
      },
    ],
  });
  return Packer.toBuffer(doc);
}

async function renderXlsx(manual: XlsxManual): Promise<Buffer> {
  return writeXlsxFile(
    manual.sheets.map(({ name, rows }) => ({
      sheet: name,
      data: rows.map((row, rowIndex) =>
        row.map((value) =>
          typeof value === 'number'
            ? { value }
            : rowIndex === 0
              ? { value, fontWeight: 'bold' as const }
              : { value },
        ),
      ),
    })),
  ).toBuffer();
}

async function main(): Promise<void> {
  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const manual of CORPUS) {
    const content =
      manual.format === 'pdf'
        ? await renderPdf(manual)
        : manual.format === 'docx'
          ? await renderDocx(manual)
          : await renderXlsx(manual);
    await writeFile(join(OUTPUT_DIR, manual.filename), content);
    console.log(`wrote data/corpus/${manual.filename} (${content.length} bytes)`);
  }
}

await main();
