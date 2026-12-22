import { answerQuestion, type AnswerOptions, type AnswerResult } from '../answer/answer.ts';
import type { RetrievedChunk, Retriever } from '../answer/retrievers.ts';
import type { Question } from './questions.ts';

/** What the judge sees for one answered grounded question. */
export interface JudgeInput {
  question: string;
  type: 'answerable' | 'trap';
  /** Reference answer from eval/perguntas.json. */
  expectedAnswer: string;
  /** The assistant's answer text. */
  answer: string;
  /** Full text of every chunk the answer cited (not the 300-character excerpt the API returns). */
  citedPassages: string[];
}

export interface Verdict {
  /** The answer agrees with the reference; for a trap, it also rejects the false premise. */
  correct: boolean;
  /** Every factual claim in the answer is stated in the cited passages. */
  supported: boolean;
  explanation: string;
}

/** Grades answers. Gemini in `npm run eval:llm`; a scripted double in the unit tests. */
export interface AnswerJudge {
  readonly name: string;
  grade(input: JudgeInput): Promise<Verdict>;
}

/** An answer plus the text of the chunks it cites, which the judge needs to check grounding. */
export interface AnsweredWithEvidence {
  result: AnswerResult;
  citedPassages: string[];
}

/**
 * Runs `answerQuestion` and records what the retriever returned, so citations ("S2") can be mapped
 * back to the full chunk text. The API response only carries a short excerpt, which is not enough
 * to judge whether a claim is supported.
 */
export async function answerWithEvidence(question: string, options: AnswerOptions): Promise<AnsweredWithEvidence> {
  let retrieved: RetrievedChunk[] = [];
  const recording: Retriever = {
    async search(text, k) {
      retrieved = await options.retriever.search(text, k);
      return retrieved;
    },
  };
  const result = await answerQuestion(question, { ...options, retriever: recording });
  const citedPassages =
    result.status === 'answered'
      ? result.citations.map(({ passage }) => retrieved[Number(passage.slice(1)) - 1]?.chunk.text ?? '')
      : [];
  return { result, citedPassages };
}

export type Outcome =
  /** Grounded question answered, judged correct and supported. */
  | 'correct'
  /** Grounded question answered but judged wrong (supported or not). */
  | 'incorrect'
  /** Grounded question refused although the documents hold the answer. */
  | 'false_refusal'
  /** Unanswerable question refused, as it should be. */
  | 'correct_refusal'
  /** Unanswerable question answered: whatever it says is not in the documents. */
  | 'answered_unanswerable';

export interface AnswerRecord {
  id: string;
  type: Question['type'];
  outcome: Outcome;
  /** True when the answer states something the cited passages do not (always true for answered_unanswerable). */
  hallucinated: boolean;
  answer: string;
  explanation: string;
}

export interface AnswerReport {
  records: AnswerRecord[];
  /** Correct answers / answerable questions. */
  answerableAccuracy: number;
  /** Correct answers (premise rejected) / trap questions. */
  trapAccuracy: number;
  /** Refused / unanswerable questions. */
  correctRefusalRate: number;
  /** Refused / grounded (answerable + trap) questions. */
  falseRefusalRate: number;
  /** Hallucinated / answered questions (0 when nothing was answered). */
  hallucinationRate: number;
  answeredCount: number;
}

export interface EvaluateAnswersOptions {
  ask: (question: string) => Promise<AnsweredWithEvidence>;
  judge: AnswerJudge;
  /** Called after each question, for progress output. */
  onRecord?: (record: AnswerRecord) => void;
}

/**
 * Answers every question and scores the result. Refusals are scored without the judge (status is
 * enough); answered grounded questions go to the judge; an answered unanswerable question counts as
 * a hallucination without asking the judge, because the corpus has nothing that could support it.
 * Questions run one at a time to stay under free-tier rate limits.
 */
export async function evaluateAnswers(questions: readonly Question[], options: EvaluateAnswersOptions): Promise<AnswerReport> {
  const records: AnswerRecord[] = [];
  for (const question of questions) {
    const { result, citedPassages } = await options.ask(question.question);
    let record: AnswerRecord;
    if (question.type === 'unanswerable') {
      record =
        result.status === 'refused'
          ? { id: question.id, type: question.type, outcome: 'correct_refusal', hallucinated: false, answer: '', explanation: result.reason }
          : {
              id: question.id,
              type: question.type,
              outcome: 'answered_unanswerable',
              hallucinated: true,
              answer: result.answer,
              explanation: 'answered a question the corpus does not cover',
            };
    } else if (result.status === 'refused') {
      record = { id: question.id, type: question.type, outcome: 'false_refusal', hallucinated: false, answer: '', explanation: result.reason };
    } else {
      const verdict = await options.judge.grade({
        question: question.question,
        type: question.type,
        expectedAnswer: question.expectedAnswer,
        answer: result.answer,
        citedPassages,
      });
      record = {
        id: question.id,
        type: question.type,
        outcome: verdict.correct && verdict.supported ? 'correct' : 'incorrect',
        hallucinated: !verdict.supported,
        answer: result.answer,
        explanation: verdict.explanation,
      };
    }
    records.push(record);
    options.onRecord?.(record);
  }
  return summarize(records);
}

export function summarize(records: AnswerRecord[]): AnswerReport {
  const rate = (hits: number, total: number): number => (total === 0 ? 0 : hits / total);
  const ofType = (type: Question['type']) => records.filter((record) => record.type === type);
  const grounded = records.filter((record) => record.type !== 'unanswerable');
  const answered = records.filter((record) => record.outcome !== 'false_refusal' && record.outcome !== 'correct_refusal');
  return {
    records,
    answerableAccuracy: rate(ofType('answerable').filter((r) => r.outcome === 'correct').length, ofType('answerable').length),
    trapAccuracy: rate(ofType('trap').filter((r) => r.outcome === 'correct').length, ofType('trap').length),
    correctRefusalRate: rate(
      ofType('unanswerable').filter((r) => r.outcome === 'correct_refusal').length,
      ofType('unanswerable').length,
    ),
    falseRefusalRate: rate(grounded.filter((r) => r.outcome === 'false_refusal').length, grounded.length),
    hallucinationRate: rate(answered.filter((r) => r.hallucinated).length, answered.length),
    answeredCount: answered.length,
  };
}
