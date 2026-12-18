/** Source definitions for the fictitious corpus; scripts/build-corpus.ts renders them to files. */
export interface PdfManual {
  format: 'pdf';
  filename: string;
  title: string;
  /** Each page is a list of blocks; a block starting with "# " is rendered as a heading. */
  pages: string[][];
}

export interface DocxManual {
  format: 'docx';
  filename: string;
  title: string;
  sections: { heading: string; paragraphs: string[] }[];
}

export interface XlsxManual {
  format: 'xlsx';
  filename: string;
  sheets: { name: string; rows: (string | number)[][] }[];
}

export type CorpusDocument = PdfManual | DocxManual | XlsxManual;

export const FICTITIOUS_NOTICE =
  'DOCUMENTO FICTÍCIO: fabricante, modelos, códigos e valores foram inventados para testar o rag-document-assistant. Não use em equipamentos reais.';
