import { describe, expect, it, vi } from "vitest";
import type { IssueListItem, IssueStory, SenderListItem } from "@library/core/types";
import type { StoredStory } from "../src/front.js";
import { StoryPages, type StoryPageSource } from "../src/story-page.js";

const AT = "2026-12-23T06:00:00.000Z";
const hoursFrom = (h: number) => new Date(Date.parse(AT) + h * 3_600_000).toISOString();

const row = (id: string, extra: Partial<IssueListItem> = {}): IssueListItem => ({
  id,
  senderId: `s-${id}`,
  publication: `Pub ${id}`,
  subject: id,
  snippet: "",
  receivedAt: AT,
  readMinutes: 3,
  state: "unread",
  ...extra,
});
const stored = (issueId: string, n: number, hours: number, eventId = "ev"): StoredStory => ({
  issueId,
  senderId: `s-${issueId}`,
  receivedAt: hoursFrom(hours),
  story: { n, headline: `${issueId} ${n}`, summary: "" },
  eventId,
});
const sender = (id: string, extra: Partial<SenderListItem>) =>
  ({ senderId: `s-${id}`, muted: false, mustRead: false, ...extra }) as SenderListItem;

const digest: IssueStory[] = [
  { n: 1, headline: "Apple opens its on-device model", summary: "", names: ["Apple"] },
  { n: 2, headline: "Stripe pays out in stablecoins", summary: "", names: ["Stripe"] },
];
const text =
  "Apple opens its on-device model to every app.\n\nStripe pays out in stablecoins in 40 countries.";

function setup(
  opts: {
    all?: StoredStory[];
    rows?: Record<string, Partial<IssueListItem>>;
    senders?: SenderListItem[];
    text?: string;
  } = {},
) {
  const all = opts.all ?? [stored("a", 2, 0)];
  const source = {
    stories: vi.fn(async () => ({ stories: digest })),
    storiesAt: vi.fn(async (refs: string[]) =>
      all.filter((s) => refs.includes(`${s.issueId}#0${s.story.n}`)),
    ),
    storiesBetween: vi.fn(async (from: string, to: string, eventId?: string) =>
      all.filter((s) => s.receivedAt >= from && s.receivedAt < to && s.eventId === eventId),
    ),
    listItems: vi.fn(async (ids: string[]) =>
      ids.filter((id) => id !== "gone").map((id) => row(id, opts.rows?.[id])),
    ),
    listSenders: async () => opts.senders ?? [],
    issueText: vi.fn(async () => ("text" in opts ? opts.text : text)),
  } satisfies StoryPageSource;
  return { pages: new StoryPages(source), source };
}

describe("a story's page", () => {
  it("is the story, its newsletter and its own part of the text", async () => {
    const { pages } = setup({ senders: [sender("a", { mustRead: true })] });
    expect(await pages.page("a", 2)).toEqual({
      issue: { ...row("a"), mustRead: true },
      story: digest[1],
      of: 2,
      passage: ["Stripe pays out in stablecoins in 40 countries."],
    });
  });

  it("names each other newsletter once, earliest first, without promos, mutes or its own", async () => {
    const { pages } = setup({
      all: [
        stored("a", 2, 0),
        stored("a", 1, 0),
        stored("late", 1, 5),
        stored("early", 3, -20),
        stored("early", 4, -10),
        stored("promo", 1, 1),
        stored("mute", 1, 1),
        stored("gone", 1, 1),
        stored("other", 1, 1, "another-event"),
      ],
      rows: { promo: { promo: true } },
      senders: [sender("mute", { muted: true })],
    });
    const { also } = await pages.page("a", 2);
    expect(also?.map((s) => `${s.issueId}#${s.n}`)).toEqual(["early#3", "late#1"]);
    expect(also?.[0]).toEqual({
      issueId: "early",
      n: 3,
      publication: "Pub early",
      headline: "early 3",
      receivedAt: hoursFrom(-20),
    });
  });

  it("opens without a passage when the text is gone, and 404s for a story that is not there", async () => {
    const { pages } = setup({ text: undefined });
    expect(await pages.page("a", 1)).not.toHaveProperty("passage");
    await expect(pages.page("a", 7)).rejects.toMatchObject({ status: 404 });
  });
});
