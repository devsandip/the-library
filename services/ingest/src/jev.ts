/**
 * Jev (TypeSafe AI, #27), a decision model: it picks among options it is given and returns a
 * probability for each, and writes no text. Its first job is News or Learning for each story
 * (#81), where Learning means craft. Not on Bedrock: it runs on TypeSafe's API, with the key in
 * SSM. Behind a small port so tests can fake it.
 */
import { CRAFT } from "@library/core/settings";
import { READER } from "@library/core";
import type { Topic } from "@library/core/types";

export const JEV_PARAM = "/thelibrary/prod/jev/api-key";
export const JEV_URL = "https://api.typesafe.ai/v1/systemone";
export const JEV_MODEL = "jev-latest";

/** A yes/no question, answered with the probability of yes. */
export interface NoulQuestion {
  type: "noul";
  question: string;
  criteria: { true: string; false: string };
}

/** A pick among options, each described in `criteria`. */
export interface ChoiceQuestion {
  type: "choice";
  question: string;
  criteria: Record<string, string>;
}

export type Question = NoulQuestion | ChoiceQuestion;

export type Answer =
  | { type: "noul"; noul: number }
  | {
      type: "choice";
      choice: string;
      confidence: number;
      probabilities: Record<string, number>;
    };

export interface Decision {
  model: string;
  answers: Record<string, Answer>;
  inputTokens: number;
  outputTokens: number;
}

export interface DecisionPort {
  decide(state: string, questions: Record<string, Question>): Promise<Decision>;
}

export class Jev implements DecisionPort {
  constructor(
    private readonly key: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async decide(state: string, questions: Record<string, Question>): Promise<Decision> {
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetchImpl(JEV_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${this.key}`, "content-type": "application/json" },
        body: JSON.stringify({ model: JEV_MODEL, state, questions }),
      });
      // Rate limits and server errors are retried; anything else is the request's fault.
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      if (!res.ok) throw new Error(`jev ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        model: string;
        answers: Record<string, Answer>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      return {
        model: body.model,
        answers: body.answers,
        inputTokens: body.usage?.input_tokens ?? 0,
        outputTokens: body.usage?.output_tokens ?? 0,
      };
    }
  }
}

/** What Learning means to Sandip; a reader's own is in their settings (#187). */
export { CRAFT } from "@library/core/settings";

export const NOT_CRAFT =
  "Reports or comments on what happened: news, launches, releases, funding and deals, markets, " +
  "politics, the industry's moves and people. Also essays on culture, society or life, and " +
  "consumer tech, even when they stay worth reading.";

/**
 * The one question every story gets. A choice between the two shelves scored worse against
 * Sandip's labels than this yes or no (#81).
 */
export function shelfQuestions(learning: string = CRAFT): Record<"craft", Question> {
  return {
    craft: {
      type: "noul",
      question: "Does this story build the reader's craft?",
      criteria: { true: learning, false: NOT_CRAFT },
    },
  };
}

/** Which of the reader's topics a story is about (#243), asked in the same call as its shelf. */
export function topicQuestion(topics: Topic[]): ChoiceQuestion {
  return {
    type: "choice",
    question: "Which topic fits this story best?",
    criteria: Object.fromEntries(topics.map((t) => [t.name, t.description])),
  };
}

/**
 * The topic Jev picked, when it is one of the reader's. Anything else is no answer: the story
 * goes by its newsletter's topic until a later run asks again.
 */
export function topicChosen(answer: Answer | undefined, topics: Topic[]): string | undefined {
  if (answer?.type !== "choice") return undefined;
  return topics.find((t) => t.name === answer.choice)?.name;
}

/** Sandip's question: the owner's while their settings keep today's meaning of Learning. */
export const SHELF_QUESTIONS = shelfQuestions();

// Unsure answers live in core now, so the tune-up (#158) counts them by the same band.
export { UNSURE, isUnsure } from "@library/core";

export function storyState(
  s: { publication: string; headline: string; summary: string },
  about = READER,
) {
  return [
    about,
    `Newsletter: ${s.publication}`,
    `Headline: ${s.headline}`,
    `Summary: ${s.summary}`,
  ].join("\n");
}

/** The probability that the story is Learning, from either phrasing; anything off throws. */
export function learningProbability(answer: Answer | undefined): number {
  const p =
    answer?.type === "choice"
      ? answer.probabilities?.learning
      : answer?.type === "noul"
        ? answer.noul
        : undefined;
  if (typeof p !== "number" || !Number.isFinite(p) || p < 0 || p > 1) {
    throw new Error(`unusable jev answer: ${JSON.stringify(answer)}`);
  }
  return p;
}
