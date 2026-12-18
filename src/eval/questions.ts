import { z } from 'zod';

/**
 * One eval question. "answerable" and "trap" questions name the document and an evidence string
 * that must appear in a retrieved chunk for retrieval to count as a hit. "unanswerable" questions
 * have no source; the assistant is expected to refuse them.
 */
export const QuestionSchema = z.discriminatedUnion('type', [
  z.object({
    id: z.string(),
    type: z.enum(['answerable', 'trap']),
    question: z.string().min(1),
    document: z.string().min(1),
    evidence: z.string().min(1),
    expectedAnswer: z.string().min(1),
    note: z.string().optional(),
  }),
  z.object({
    id: z.string(),
    type: z.literal('unanswerable'),
    question: z.string().min(1),
    expectedAnswer: z.string().min(1),
  }),
]);

export type Question = z.infer<typeof QuestionSchema>;
export type GroundedQuestion = Extract<Question, { type: 'answerable' | 'trap' }>;

export function parseQuestions(json: unknown): Question[] {
  const questions = z.array(QuestionSchema).parse(json);
  const ids = new Set<string>();
  for (const { id } of questions) {
    if (ids.has(id)) throw new Error(`duplicate question id ${id}`);
    ids.add(id);
  }
  return questions;
}

export function isGrounded(question: Question): question is GroundedQuestion {
  return question.type !== 'unanswerable';
}
