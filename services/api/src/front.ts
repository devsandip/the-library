/**
 * The front page (#244): reads the recent stories, their issues and the reader's taste, and lays
 * them out with `frontLayout` in core. No model call. The day's five are kept as first shown, so
 * they hold still while the reader works through them.
 */
import {
  CANDIDATE_DAYS,
  DIGEST_SIZE,
  fillsFront,
  FRONT_DAYS,
  frontLayout,
  frontRef,
  readerDay,
  type FrontCandidate,
  type FrontPick,
  type InterestVector,
  type RatedIssue,
} from "@library/core";
import type { ReaderSettings } from "@library/core/settings";
import type {
  FrontResponse,
  FrontStory,
  IssueListItem,
  IssueStory,
  Narrative,
  SenderListItem,
  Topic,
} from "@library/core/types";
import type { FrontPort } from "./port.js";

/** A stored story with what ranking needs beside what the reader sees. */
export interface StoredStory {
  issueId: string;
  senderId: string;
  receivedAt: string;
  story: IssueStory;
  eventId?: string;
  vector?: Float32Array;
}

/** Where the front page reads from. DynamoRepo implements it; tests use a fake. */
export interface FrontSource {
  settings(): Promise<ReaderSettings>;
  storiesBetween(fromIso: string, toIso: string): Promise<StoredStory[]>;
  unreadLearning(limit: number): Promise<StoredStory[]>;
  storiesAt(refs: string[]): Promise<StoredStory[]>;
  /** These issues as list rows, read now; any filtered since are left out. */
  listItems(ids: string[]): Promise<IssueListItem[]>;
  listSenders(): Promise<SenderListItem[]>;
  listTopics(): Promise<Topic[]>;
  taste(): Promise<{ interests: InterestVector[]; rated: RatedIssue[] }>;
  narrative(now: number): Promise<Narrative | undefined>;
  frontFive(day: string): Promise<string[] | undefined>;
  keepFrontFive(day: string, refs: string[]): Promise<string[]>;
}

/** Learning stories outlast the news: the newest unread this many are weighed. */
const LEARNING_WEIGHED = 40;

const refOf = (s: StoredStory) => frontRef({ issueId: s.issueId, n: s.story.n });

export class Front implements FrontPort {
  constructor(
    private readonly source: FrontSource,
    private readonly now: () => number = Date.now,
  ) {}

  async front(): Promise<FrontResponse> {
    const now = this.now();
    const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();
    const day = readerDay(now, (await this.source.settings()).timeZone);
    const [recent, learning, senders, topics, taste, narrative, kept] = await Promise.all([
      // A little past now, for mail dated a minute ahead.
      this.source.storiesBetween(daysAgo(FRONT_DAYS), daysAgo(-1)),
      this.source.unreadLearning(LEARNING_WEIGHED),
      this.source.listSenders(),
      this.source.listTopics(),
      this.source.taste(),
      this.source.narrative(now),
      this.source.frontFive(day),
    ]);

    const bySender = new Map(senders.map((s) => [s.senderId, s]));
    const stories = new Map<string, StoredStory>();
    const issues = new Map<string, IssueListItem>();
    const add = async (more: StoredStory[]) => {
      for (const s of more) stories.set(refOf(s), s);
      const ids = [...new Set(more.map((s) => s.issueId))].filter((id) => !issues.has(id));
      for (const i of await this.source.listItems(ids)) issues.set(i.id, i);
    };
    /** The stories read so far as candidates, without promos, muted newsletters or lost issues. */
    const candidates = (): FrontCandidate[] =>
      [...stories.values()].flatMap((s) => {
        const issue = issues.get(s.issueId);
        if (!issue || issue.promo || bySender.get(s.senderId)?.muted) return [];
        const topic = s.story.topic ?? issue.topic;
        return [
          {
            issueId: s.issueId,
            n: s.story.n,
            senderId: s.senderId,
            receivedAt: s.receivedAt,
            shelf: s.story.shelf ?? issue.shelf ?? "news",
            state: s.story.state ?? "unread",
            issueOpen: issue.state === "unread" && !issue.savedAt,
            ...(topic ? { topic } : {}),
            ...(s.eventId ? { eventId: s.eventId } : {}),
            ...(s.vector ? { vector: s.vector } : {}),
          },
        ];
      });

    await add([...recent, ...learning]);
    if (!fillsFront(candidates())) {
      await add(await this.source.storiesBetween(daysAgo(CANDIDATE_DAYS), daysAgo(FRONT_DAYS)));
    }
    const lay = async (five?: string[]) => {
      const missing = (five ?? []).filter((ref) => !stories.has(ref));
      if (missing.length) await add(await this.source.storiesAt(missing));
      return frontLayout({
        stories: candidates(),
        topics: topics.map((t) => t.name),
        senders: bySender,
        ...taste,
        now,
        day,
        five,
      });
    };

    let layout = await lay(kept);
    if (!kept && layout.five.length === DIGEST_SIZE) {
      const mine = layout.five.map((p) => p.ref);
      const day5 = await this.source.keepFrontFive(day, mine);
      if (day5.join() !== mine.join()) layout = await lay(day5);
    }

    const show = (p: FrontPick): FrontStory => {
      const s = stories.get(p.ref)!;
      const issue = issues.get(s.issueId)!;
      const also = p.also.map((ref) => {
        const o = stories.get(ref)!;
        const { publication } = issues.get(o.issueId)!;
        const { n, headline } = o.story;
        return { issueId: o.issueId, n, publication, headline, receivedAt: o.receivedAt };
      });
      return {
        issue: bySender.get(s.senderId)?.mustRead ? { ...issue, mustRead: true } : issue,
        story: s.story,
        ...(p.topic ? { topic: p.topic } : {}),
        ...(p.reason ? { reason: p.reason } : {}),
        ...(also.length ? { also } : {}),
      };
    };
    return {
      day,
      five: layout.five.map(show),
      sections: layout.sections.map((s) => ({ ...s, stories: s.stories.map(show) })),
      learning: layout.learning.map(show),
      candidates: layout.candidates,
      ...(narrative ? { narrative } : {}),
    };
  }
}
