/**
 * The front page (#244): the best recent stories picked out of every newsletter, one per event.
 * Pure: the API reads the stories and the reader's taste, this decides what goes where. No model
 * call. Stories are scored with the Summary's formula (`rank`), each on its own embedding.
 */
import { DIGEST_SIZE, pickTop, rank, type Ranked, type RankInput } from "./rank.js";
import { storyRef } from "./stories.js";
import type { Shelf, StoryState } from "./types.js";

/** The page is made from stories this recent... */
export const FRONT_DAYS = 3;
/** ...unless fewer than this many of them are unread News; then from the last two weeks. */
export const FRONT_ENOUGH = 30;
/** At most this many of the five, and of a section's first stories, from one newsletter. */
export const FRONT_PER_SENDER = 2;
/** A section's stories on the page itself; the rest show when its topic is picked. */
export const SECTION_LEADS = 4;
export const SECTION_SIZE = 8;
export const FRONT_LEARNING = 8;

/** A recent story as the front page weighs it. Muted newsletters and promos are already out. */
export interface FrontCandidate {
  issueId: string;
  n: number;
  senderId: string;
  receivedAt: string;
  /** Its shelf, or its issue's before Jev has read it. */
  shelf: Shelf;
  /** Its topic, or its issue's before Jev has picked one. */
  topic?: string;
  eventId?: string;
  state: StoryState;
  /** Its issue is unread and not saved for later: a News story goes with its issue. */
  issueOpen: boolean;
  vector?: ArrayLike<number>;
}

/** A story's place on the page: its key, why it is there, and who else carried the news. */
export interface FrontPick {
  ref: string;
  /** Why it ranks where it does; absent on one of the five the reader has since seen. */
  reason?: string;
  topic?: string;
  /** Other newsletters' stories of the same event, one per newsletter, earliest first. */
  also: string[];
}

export interface FrontLayout {
  /** Today's five, the lead first. */
  five: FrontPick[];
  /** The rest of the News by topic, in the reader's topic order; no topic comes last. */
  sections: { topic?: string; stories: FrontPick[] }[];
  learning: FrontPick[];
  /** Unread events that were weighed. */
  candidates: number;
}

export const frontRef = (s: { issueId: string; n: number }) => storyRef(s.issueId, s.n);

/** Read or put away: by itself or, for News, with its whole issue. Learning outlives its issue. */
export const isSeen = (s: Pick<FrontCandidate, "state" | "shelf" | "issueOpen">): boolean =>
  s.state !== "unread" || (s.shelf === "news" && !s.issueOpen);

/** Whether these stories fill a page, or the API should look further back. */
export const fillsFront = (stories: FrontCandidate[]): boolean =>
  stories.filter((s) => s.shelf === "news" && !isSeen(s)).length >= FRONT_ENOUGH;

export interface FrontInput extends Omit<RankInput, "candidates"> {
  stories: FrontCandidate[];
  /** The reader's topics, in their order. */
  topics: string[];
  /** Today's five as first shown, once they were: they hold still, read or not. */
  five?: string[];
}

/**
 * Lay out the page. An event is shown once, as its best-scored unread story, and not at all once
 * the reader has seen any newsletter's story of it. It is News if any of its unread stories is.
 */
export function frontLayout(input: FrontInput): FrontLayout {
  const { stories, topics, five: fixed, ...taste } = input;
  const byRef = new Map(stories.map((s) => [frontRef(s), s]));
  const eventOf = (s: FrontCandidate) => s.eventId ?? frontRef(s);
  const events = new Map<string, FrontCandidate[]>();
  for (const s of stories) {
    const e = events.get(eventOf(s));
    if (e) e.push(s);
    else events.set(eventOf(s), [s]);
  }

  const unseen = [...events.values()].filter((e) => !e.some(isSeen)).flat();
  const ranked = rank({
    ...taste,
    candidates: unseen.map((s) => ({
      id: frontRef(s),
      senderId: s.senderId,
      receivedAt: s.receivedAt,
      vector: s.vector,
    })),
  });

  const pick = (ref: string, reason?: string): FrontPick => {
    const s = byRef.get(ref)!;
    const senders = new Set([s.senderId]);
    const also = [...events.get(eventOf(s))!]
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.n - b.n)
      .filter((o) => !senders.has(o.senderId) && senders.add(o.senderId))
      .map(frontRef);
    const topic = s.topic && topics.includes(s.topic) ? s.topic : undefined;
    return { ref, also, ...(reason ? { reason } : {}), ...(topic ? { topic } : {}) };
  };

  // Today's five first, so their events are taken before the rest of the page is laid out.
  const taken = new Set<string>();
  const kept = (fixed ?? []).filter((ref) => byRef.has(ref));
  for (const ref of kept) taken.add(eventOf(byRef.get(ref)!));

  const news: Ranked[] = [];
  const learning: Ranked[] = [];
  const isNews = new Set(unseen.filter((s) => s.shelf === "news").map(eventOf));
  for (const r of ranked) {
    const s = byRef.get(r.id)!;
    const event = eventOf(s);
    if (taken.has(event)) continue;
    if (isNews.has(event) && s.shelf !== "news") continue;
    taken.add(event);
    (isNews.has(event) ? news : learning).push(r);
  }

  const reasons = new Map(ranked.map((r) => [r.id, r.reason]));
  const top = fixed ? [] : pickTop(news, DIGEST_SIZE, FRONT_PER_SENDER);
  const five = fixed
    ? kept.map((ref) => pick(ref, reasons.get(ref)))
    : top.map((r) => pick(r.id, r.reason));

  const inTop = new Set(top.map((r) => r.id));
  const byTopic = new Map<string | undefined, Ranked[]>();
  for (const r of news) {
    if (inTop.has(r.id)) continue;
    const { topic } = pick(r.id, r.reason);
    byTopic.set(topic, [...(byTopic.get(topic) ?? []), r]);
  }
  const sections = [...topics, undefined].flatMap((topic) => {
    const all = byTopic.get(topic);
    if (!all) return [];
    const leads = pickTop(all, SECTION_LEADS, FRONT_PER_SENDER);
    const rest = all.filter((r) => !leads.includes(r)).slice(0, SECTION_SIZE - leads.length);
    return [
      {
        ...(topic ? { topic } : {}),
        stories: [...leads, ...rest].map((r) => pick(r.id, r.reason)),
      },
    ];
  });

  return {
    five,
    sections,
    learning: pickTop(learning, FRONT_LEARNING, FRONT_PER_SENDER).map((r) => pick(r.id, r.reason)),
    candidates: news.length + learning.length + (fixed ? kept.length : 0),
  };
}
