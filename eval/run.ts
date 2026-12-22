/**
 * Offline retrieval eval: ingests data/corpus with the production parsers, indexes it with BM25 at
 * several chunk sizes, with and without the lexical reranker, and writes recall@k and MRR to
 * eval/resultados.md. Needs no API key. The LLM part lives in eval/llm.ts.
 *
 * Usage:
 *   npm run eval             # rewrite eval/resultados.md
 *   npm run eval -- --check  # exit 1 if eval/resultados.md is out of date (used in CI)
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evaluateRetrieval, type RetrievalReport } from '../src/eval/retrieval.ts';
import { isGrounded, parseQuestions, type Question } from '../src/eval/questions.ts';
import { parseDocument } from '../src/ingest/parsers.ts';
import { LexicalReranker } from '../src/retrieval/rerank.ts';
import type { ParsedDocument } from '../src/ingest/types.ts';

const ROOT = join(import.meta.dirname, '..');
const CORPUS_DIR = join(ROOT, 'data', 'corpus');
const RESULTS_FILE = join(ROOT, 'eval', 'resultados.md');

const CHUNK_SIZES = [300, 600, 1000];
const OVERLAP_RATIO = 0.1;
const KS = [3, 5, 8];
const MRR_CUTOFF = 10;
const DEFAULT_CHUNK_SIZE = 600;
const RERANK_CANDIDATES = 20;

async function loadCorpus(): Promise<ParsedDocument[]> {
  const files = (await readdir(CORPUS_DIR)).filter((file) => /\.(pdf|docx|xlsx)$/.test(file)).sort();
  return Promise.all(files.map(async (file) => parseDocument(file, await readFile(join(CORPUS_DIR, file)))));
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

function render(
  documents: ParsedDocument[],
  questions: Question[],
  reports: Map<number, RetrievalReport>,
  reranked: Map<number, RetrievalReport>,
): string {
  const grounded = questions.filter(isGrounded);
  const counts = {
    answerable: questions.filter((q) => q.type === 'answerable').length,
    trap: questions.filter((q) => q.type === 'trap').length,
    unanswerable: questions.filter((q) => q.type === 'unanswerable').length,
  };
  const lines: string[] = [
    '# Resultados do eval',
    '',
    '> Arquivo gerado por `npm run eval`. Não edite à mão: o CI roda `npm run eval -- --check` e falha se',
    '> estes números não baterem com o código e o corpus do commit.',
    '',
    '## Recuperação (offline, BM25)',
    '',
    `Corpus: ${documents.length} documentos fictícios em \`data/corpus/\` ` +
      `(${(['pdf', 'docx', 'xlsx'] as const).map((f) => `${documents.filter((d) => d.format === f).length} ${f.toUpperCase()}`).join(', ')}). ` +
      `Perguntas: ${questions.length} em \`eval/perguntas.json\` ` +
      `(${counts.answerable} respondíveis, ${counts.trap} com armadilha, ${counts.unanswerable} não respondíveis).`,
    '',
    `A recuperação é medida nas ${grounded.length} perguntas que têm fonte (respondíveis e armadilhas). ` +
      'Um trecho conta como relevante quando é do documento esperado e contém o texto de evidência da pergunta.',
    `Sobreposição entre trechos: ${OVERLAP_RATIO * 100}% do tamanho. MRR considera os ${MRR_CUTOFF} primeiros resultados.`,
    '',
    `| Tamanho do trecho (tokens) | Trechos | ${KS.map((k) => `recall@${k}`).join(' | ')} | MRR@${MRR_CUTOFF} |`,
    `| --- | --- | ${KS.map(() => '---').join(' | ')} | --- |`,
  ];
  for (const [size, report] of reports) {
    lines.push(
      `| ${size} | ${report.chunkCount} | ${KS.map((k) => percent(report.recallAtK[k] ?? 0)).join(' | ')} | ${report.mrr.toFixed(3)} |`,
    );
  }

  lines.push(
    '',
    '### Com reranking lexical',
    '',
    `O BM25 devolve ${RERANK_CANDIDATES} candidatos e o \`LexicalReranker\` (\`src/retrieval/rerank.ts\`) os reordena ` +
      'antes do corte em k: metade da nota vem do BM25 e metade de quanto dos termos da pergunta (com um ' +
      'stemming simples por prefixo) aparece numa mesma frase e no trecho inteiro. Os pesos foram fixados antes ' +
      'de rodar o eval, não ajustados nele.',
    '',
    `| Tamanho do trecho (tokens) | ${KS.map((k) => `recall@${k} sem → com`).join(' | ')} | MRR@${MRR_CUTOFF} sem → com |`,
    `| --- | ${KS.map(() => '---').join(' | ')} | --- |`,
  );
  for (const [size, report] of reranked) {
    const base = reports.get(size)!;
    lines.push(
      `| ${size} | ${KS.map((k) => `${percent(base.recallAtK[k] ?? 0)} → ${percent(report.recallAtK[k] ?? 0)}`).join(' | ')} | ` +
        `${base.mrr.toFixed(3)} → ${report.mrr.toFixed(3)} |`,
    );
  }
  const changed = (reports.get(DEFAULT_CHUNK_SIZE)?.perQuestion ?? []).flatMap((before) => {
    const after = reranked.get(DEFAULT_CHUNK_SIZE)?.perQuestion.find((result) => result.id === before.id);
    return after === undefined || after.firstRelevantRank === before.firstRelevantRank ? [] : [{ before, after }];
  });
  lines.push('', `Perguntas cuja posição mudou com o reranking (trechos de ${DEFAULT_CHUNK_SIZE} tokens):`, '');
  if (changed.length === 0) {
    lines.push('Nenhuma.');
  } else {
    lines.push('| Pergunta | Sem reranking | Com reranking |', '| --- | --- | --- |');
    const show = (rank: number | null): string => (rank === null ? `fora do top ${MRR_CUTOFF}` : String(rank));
    for (const { before, after } of changed) {
      lines.push(`| ${before.id} | ${show(before.firstRelevantRank)} | ${show(after.firstRelevantRank)} |`);
    }
  }

  const defaultReport = reports.get(DEFAULT_CHUNK_SIZE);
  if (defaultReport !== undefined) {
    const misses = defaultReport.perQuestion.filter(({ firstRelevantRank: r }) => r === null || r > 3);
    lines.push('', `### Perguntas fora do top 3 com trechos de ${DEFAULT_CHUNK_SIZE} tokens`, '');
    if (misses.length === 0) {
      lines.push('Nenhuma.');
    } else {
      lines.push('| Pergunta | Posição do primeiro trecho relevante |', '| --- | --- |');
      for (const miss of misses) {
        const question = grounded.find((q) => q.id === miss.id);
        lines.push(`| ${miss.id}: ${question?.question ?? ''} | ${miss.firstRelevantRank ?? `fora do top ${MRR_CUTOFF}`} |`);
      }
    }
  }

  lines.push(
    '',
    '### Limites desta medição',
    '',
    '- O corpus é pequeno. Com trechos de 1000 tokens, um DOCX inteiro cabe em um trecho, o que facilita a',
    '  recuperação; os números servem para comparar configurações neste corpus, não para prever o',
    '  comportamento com milhares de documentos.',
    '- Trechos nunca atravessam páginas de PDF nem abas de XLSX, então o tamanho máximo só muda o resultado',
    '  onde uma página, aba ou documento DOCX passa do limite.',
    '- Sem stemming: "trocar" (na pergunta) e "troque" (no manual) são termos diferentes para o BM25.',
    '  O reranker usa um stemming por prefixo só na segunda etapa.',
    '- Com 32 perguntas, cada pergunta vale 3,1 pontos de recall; diferenças de uma pergunta não provam',
    '  que uma configuração é melhor em geral.',
    '',
    '## Respostas com LLM',
    '',
    'Pendente: ainda não há `GEMINI_API_KEY` configurada. `npm run eval:llm` mede acerto da resposta,',
    'recusa correta nas perguntas não respondíveis, recusa indevida e alucinação com o Gemini, com e sem',
    'reranking, e grava o resultado em `eval/resultados-llm.md`. Esse arquivo só existe depois de uma',
    'execução real com a chave; ele não é conferido pelo CI, porque depende de um modelo pago e não determinístico.',
    '',
  );
  return lines.join('\n');
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const documents = await loadCorpus();
  const questions = parseQuestions(JSON.parse(await readFile(join(ROOT, 'eval', 'perguntas.json'), 'utf8')));

  const reports = new Map<number, RetrievalReport>();
  for (const size of CHUNK_SIZES) {
    reports.set(
      size,
      evaluateRetrieval(documents, questions, {
        chunk: { maxTokens: size, overlapTokens: Math.round(size * OVERLAP_RATIO) },
        ks: KS,
        mrrCutoff: MRR_CUTOFF,
      }),
    );
  }
  const reranker = new LexicalReranker();
  const reranked = new Map<number, RetrievalReport>();
  for (const size of CHUNK_SIZES) {
    reranked.set(
      size,
      evaluateRetrieval(documents, questions, {
        chunk: { maxTokens: size, overlapTokens: Math.round(size * OVERLAP_RATIO) },
        ks: KS,
        mrrCutoff: MRR_CUTOFF,
        rerank: { candidates: RERANK_CANDIDATES, rank: (question, hits) => reranker.rank(question, hits) },
      }),
    );
  }
  const markdown = render(documents, questions, reports, reranked);

  if (check) {
    const current = await readFile(RESULTS_FILE, 'utf8').catch(() => '');
    if (current !== markdown) {
      console.error('eval/resultados.md is out of date. Run `npm run eval` and commit the result.');
      process.exit(1);
    }
    console.log('eval/resultados.md is up to date.');
    return;
  }
  await writeFile(RESULTS_FILE, markdown);
  console.log(markdown);
}

await main();
