/**
 * LLM eval: answers the 40 questions in eval/perguntas.json with Gemini over the fictitious corpus,
 * with and without the lexical reranker, grades them with a Gemini judge and writes
 * eval/resultados-llm.md. Needs GEMINI_API_KEY; without it, it exits without touching any file.
 *
 * Usage:
 *   GEMINI_API_KEY=... npm run eval:llm
 *
 * Optional: GEMINI_GENERATION_MODEL, GEMINI_EMBEDDING_MODEL, GEMINI_JUDGE_MODEL (defaults to the
 * generation model), AI_TIMEOUT_MS.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GeminiAiProvider } from '../src/ai/gemini.ts';
import { createRerankingRetriever, createVectorRetriever, type Retriever } from '../src/answer/retrievers.ts';
import { answerWithEvidence, evaluateAnswers, type AnswerReport } from '../src/eval/answers.ts';
import { GeminiAnswerJudge } from '../src/eval/gemini-judge.ts';
import { parseQuestions, type Question } from '../src/eval/questions.ts';
import { chunkCorpus } from '../src/eval/retrieval.ts';
import { parseDocument } from '../src/ingest/parsers.ts';
import { LexicalReranker } from '../src/retrieval/rerank.ts';

const ROOT = join(import.meta.dirname, '..');
const CORPUS_DIR = join(ROOT, 'data', 'corpus');
const RESULTS_FILE = join(ROOT, 'eval', 'resultados-llm.md');

const CHUNK_SIZE = 600;
const OVERLAP = 60;
const TOP_K = 5;
const RERANK_CANDIDATES = 20;

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

function render(
  questions: Question[],
  models: { generation: string; embedding: string; judge: string },
  runs: { label: string; report: AnswerReport }[],
): string {
  const lines = [
    '# Resultados do eval com LLM',
    '',
    `> Gerado por \`npm run eval:llm\` em ${new Date().toISOString().slice(0, 10)}. Números de uma execução real;`,
    '> modelos de LLM não são determinísticos, então outra execução pode variar um pouco.',
    '',
    `Geração: \`${models.generation}\`. Embeddings: \`${models.embedding}\`. Juiz: \`${models.judge}\`.`,
    `Trechos de ${CHUNK_SIZE} tokens, k = ${TOP_K}; com reranking, a busca densa devolve ${RERANK_CANDIDATES} candidatos.`,
    `Perguntas: ${questions.length} (${questions.filter((q) => q.type === 'answerable').length} respondíveis, ` +
      `${questions.filter((q) => q.type === 'trap').length} com armadilha, ${questions.filter((q) => q.type === 'unanswerable').length} não respondíveis).`,
    '',
    '| Configuração | Acerto (respondíveis) | Acerto (armadilhas) | Recusa correta | Recusa indevida | Alucinação |',
    '| --- | --- | --- | --- | --- | --- |',
    ...runs.map(
      ({ label, report }) =>
        `| ${label} | ${percent(report.answerableAccuracy)} | ${percent(report.trapAccuracy)} | ` +
        `${percent(report.correctRefusalRate)} | ${percent(report.falseRefusalRate)} | ${percent(report.hallucinationRate)} |`,
    ),
    '',
    '- Acerto: a resposta bate com a resposta de referência e o juiz considera todas as afirmações sustentadas',
    '  pelos trechos citados; numa armadilha, também precisa corrigir a premissa falsa.',
    '- Recusa correta: perguntas não respondíveis recusadas. Recusa indevida: perguntas com fonte recusadas.',
    '- Alucinação: respostas com alguma afirmação que os trechos citados não sustentam, mais respostas dadas',
    '  a perguntas não respondíveis, dividido pelo total de respostas dadas.',
    '',
    '## Limites',
    '',
    '- O juiz também é um LLM. Ele erra, e quando é o mesmo modelo da geração tende a ser condescendente com',
    '  ele; os números servem para comparar configurações, não como verdade absoluta.',
    '- 40 perguntas sobre 6 documentos fictícios: cada pergunta respondível vale vários pontos percentuais.',
  ];
  for (const { label, report } of runs) {
    const misses = report.records.filter((record) => record.outcome !== 'correct' && record.outcome !== 'correct_refusal');
    lines.push('', `## Erros: ${label}`, '');
    if (misses.length === 0) {
      lines.push('Nenhum.');
      continue;
    }
    lines.push('| Pergunta | Resultado | Explicação |', '| --- | --- | --- |');
    for (const miss of misses) lines.push(`| ${miss.id} | ${miss.outcome} | ${miss.explanation.replace(/\|/g, '\\|')} |`);
  }
  lines.push('');
  return lines.join('\n');
}

async function main(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey === undefined || apiKey === '') {
    console.log('GEMINI_API_KEY is not set: LLM eval skipped, eval/resultados-llm.md left unchanged.');
    return;
  }
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS ?? 30_000);
  const generation = process.env.GEMINI_GENERATION_MODEL ?? 'gemini-2.5-flash';
  const embedding = process.env.GEMINI_EMBEDDING_MODEL ?? 'gemini-embedding-001';
  const judgeModel = process.env.GEMINI_JUDGE_MODEL ?? generation;

  const provider = new GeminiAiProvider({ apiKey, generationModel: generation, embeddingModel: embedding, timeoutMs });
  const judge = new GeminiAnswerJudge(
    new GeminiAiProvider({ apiKey, generationModel: judgeModel, embeddingModel: embedding, timeoutMs }),
    judgeModel,
  );

  const files = (await readdir(CORPUS_DIR)).filter((file) => /\.(pdf|docx|xlsx)$/.test(file)).sort();
  const documents = await Promise.all(files.map(async (file) => parseDocument(file, await readFile(join(CORPUS_DIR, file)))));
  const chunks = chunkCorpus(documents, { maxTokens: CHUNK_SIZE, overlapTokens: OVERLAP });
  const questions = parseQuestions(JSON.parse(await readFile(join(ROOT, 'eval', 'perguntas.json'), 'utf8')));

  const dense = await createVectorRetriever(chunks, provider);
  const configurations: { label: string; retriever: Retriever }[] = [
    { label: 'Busca densa', retriever: dense },
    { label: 'Busca densa + reranking lexical', retriever: createRerankingRetriever(dense, new LexicalReranker(), RERANK_CANDIDATES) },
  ];

  const runs: { label: string; report: AnswerReport }[] = [];
  for (const { label, retriever } of configurations) {
    console.log(`\n${label}`);
    const report = await evaluateAnswers(questions, {
      ask: (question) => answerWithEvidence(question, { retriever, provider, k: TOP_K }),
      judge,
      onRecord: (record) => console.log(`  ${record.id} ${record.outcome}${record.hallucinated ? ' (hallucinated)' : ''}`),
    });
    runs.push({ label, report });
  }

  const markdown = render(questions, { generation, embedding, judge: judgeModel }, runs);
  await writeFile(RESULTS_FILE, markdown);
  console.log(`\n${markdown}`);
}

await main();
