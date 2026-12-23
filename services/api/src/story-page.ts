/**
 * One story on its own page (#247): the story, its newsletter's own paragraphs about it, and who
 * else covered it. No model call, and nothing is written: the page marks the story read itself.
 */
import { EVENT_WINDOW_DAYS, frontRef, storyPassage } from "@library/core";
import type {
  AlsoStory,
  IssueListItem,
  IssueStoriesResponse,
  SenderListItem,
  StoryPageResponse,
} from "@library/core/types";
import { notFound } from "./errors.js";
import type { StoredStory } from "./front.js";
import type { StoryPagePort } from "./port.js";

/** Where a story's page reads from. DynamoRepo implements it; tests use a fake. */
export interface StoryPageSource {
  /** The issue's stories in order; throws when there is no such issue. */
  stories(id: string): Promise<IssueStoriesResponse>;
  storiesAt(refs: string[]): Promise<StoredStory[]>;
  storiesBetween(fromIso: string, toIso: string, eventId?: string): Promise<StoredStory[]>;
  /** These issues as list rows, read now; any filtered since are left out. */
  listItems(ids: string[]): Promise<IssueListItem[]>;
  listSenders(): Promise<SenderListItem[]>;
  /** The issue's clean text, while it is kept. */
  issueText(id: string): Promise<string | undefined>;
}

/** Each story is linked to an event within `EVENT_WINDOW_DAYS`, so a chain of two is reached. */
const ALSO_DAYS = 2 * EVENT_WINDOW_DAYS;

export class StoryPages implements StoryPagePort {
  constructor(private readonly source: StoryPageSource) {}

  async page(id: string, n: number): Promise<StoryPageResponse> {
    const [{ stories }, [stored], [issue], senders, text] = await Promise.all([
      this.source.stories(id),
      this.source.storiesAt([frontRef({ issueId: id, n })]),
      this.source.listItems([id]),
      this.source.listSenders(),
      this.source.issueText(id),
    ]);
    const story = stories.find((s) => s.n === n);
    if (!story || !issue) throw notFound("story not found");

    const bySender = new Map(senders.map((s) => [s.senderId, s]));
    const also = stored ? await this.also(stored, bySender) : [];
    const passage = text ? storyPassage(text, stories, n) : undefined;
    return {
      issue: bySender.get(issue.senderId)?.mustRead ? { ...issue, mustRead: true } : issue,
      story,
      of: stories.length,
      ...(passage?.length ? { passage } : {}),
      ...(also.length ? { also } : {}),
    };
  }

  /** The other newsletters' stories of its event, without promos and muted newsletters. */
  private async also(
    story: StoredStory,
    bySender: Map<string, SenderListItem>,
  ): Promise<AlsoStory[]> {
    if (!story.eventId) return [];
    const day = (d: number) =>
      new Date(Date.parse(story.receivedAt) + d * 86_400_000).toISOString();
    const found = await this.source.storiesBetween(day(-ALSO_DAYS), day(ALSO_DAYS), story.eventId);
    const others = found.filter(
      (s) => s.senderId !== story.senderId && !bySender.get(s.senderId)?.muted,
    );
    if (!others.length) return [];
    const rows = await this.source.listItems([...new Set(others.map((s) => s.issueId))]);
    const issues = new Map(rows.filter((i) => !i.promo).map((i) => [i.id, i]));
    const seen = new Set<string>();
    return others
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.story.n - b.story.n)
      .flatMap((s) => {
        const issue = issues.get(s.issueId);
        if (!issue || seen.has(s.senderId)) return [];
        seen.add(s.senderId);
        const { n, headline } = s.story;
        return [
          {
            issueId: s.issueId,
            n,
            publication: issue.publication,
            headline,
            receivedAt: s.receivedAt,
          },
        ];
      });
  }
}
