import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@library/core/settings";
import type { IssueListItem, SenderListItem } from "@library/core/types";
import { Front, type FrontSource, type StoredStory } from "../src/front.js";

const NOW = Date.parse("2026-12-23T06:00:00.000Z");
const HOUR = 3_600_000;
const hoursAgo = (h: number) => new Date(NOW - h * HOUR).toISOString();

const stored = (
  issueId: string,
  n: number,
  hours: number,
  extra: Partial<StoredStory> & { shelf?: "news" | "learning"; topic?: string } = {},
): StoredStory => {
  const { shelf, topic, ...rest } = extra;
  return {
    issueId,
    senderId: `s-${issueId}`,
    receivedAt: hoursAgo(hours),
    story: {
      n,
      headline: `${issueId} ${n}`,
      summary: "What it says.",
      ...(shelf ? { shelf } : {}),
      ...(topic ? { topic } : {}),
    },
    ...rest,
  };
};
const row = (id: string, extra: Partial<IssueListItem> = {}): IssueListItem => ({
  id,
  senderId: `s-${id}`,
  publication: `Pub ${id}`,
  subject: id,
  snippet: "",
  receivedAt: hoursAgo(1),
  readMinutes: 3,
  state: "unread",
  topic: "Systems",
  ...extra,
});
const sender = (id: string, extra: Partial<SenderListItem> = {}): SenderListItem => ({
  senderId: `s-${id}`,
  senderKey: id,
  publication: `Pub ${id}`,
  muted: false,
  mustRead: false,
  up: 0,
  down: 0,
  issueCount: 1,
  lastSeenAt: hoursAgo(1),
  ...extra,
});

function setup(
  all: StoredStory[],
  opts: {
    rows?: Record<string, Partial<IssueListItem>>;
    senders?: SenderListItem[];
    five?: string[];
    /** Another request kept these first. */
    beaten?: string[];
  } = {},
) {
  const kept: string[][] = [];
  const source = {
    settings: async () => DEFAULT_SETTINGS,
    storiesBetween: vi.fn(async (from: string, to: string) =>
      all.filter((s) => s.receivedAt >= from && s.receivedAt < to),
    ),
    unreadLearning: vi.fn(async () => all.filter((s) => s.story.shelf === "learning")),
    storiesAt: vi.fn(async (refs: string[]) =>
      all.filter((s) => refs.includes(`${s.issueId}#${String(s.story.n).padStart(2, "0")}`)),
    ),
    listItems: vi.fn(async (ids: string[]) =>
      ids.filter((id) => id !== "gone").map((id) => row(id, opts.rows?.[id])),
    ),
    listSenders: async () => opts.senders ?? [],
    listTopics: async () => [
      { name: "AI", description: "Models." },
      { name: "Systems", description: "How things are built." },
    ],
    taste: async () => ({ interests: [], rated: [] }),
    narrative: async () => undefined,
    frontFive: async () => opts.five,
    keepFrontFive: vi.fn(async (_day: string, refs: string[]) => {
      kept.push(refs);
      return opts.beaten ?? refs;
    }),
  } satisfies FrontSource;
  return { front: new Front(source, () => NOW), source, kept };
}

const ids = (xs: { issue: { id: string } }[]) => xs.map((x) => x.issue.id);
const six = ["a", "b", "c", "d", "e", "f"].map((id, i) => stored(id, 1, i + 1));

describe("Front", () => {
  it("keeps the five the first time a full page is shown, and lays out the rest", async () => {
    const { front, kept } = setup(six);
    const page = await front.front();
    expect(page.day).toBe("2026-12-23");
    expect(page.five).toHaveLength(5);
    expect(kept).toEqual([page.five.map((f) => `${f.issue.id}#01`)]);
    expect(page.sections).toHaveLength(1);
    expect(page.sections[0]!.topic).toBe("Systems");
    expect(ids([...page.five, ...page.sections[0]!.stories]).sort()).toEqual(
      ids(six.map((s) => ({ issue: { id: s.issueId } }))),
    );
  });

  it("does not keep a short five, so a page opened before the mail is in can still fill", async () => {
    const { front, kept } = setup(six.slice(0, 3));
    expect((await front.front()).five).toHaveLength(3);
    expect(kept).toEqual([]);
  });

  it("shows the five kept earlier today, one from before the window and one read since", async () => {
    const old = stored("old", 1, 20 * 24);
    const { front, source, kept } = setup([...six, old], {
      five: ["old#01", "a#01"],
      rows: { a: { state: "read" } },
    });
    const page = await front.front();
    expect(ids(page.five)).toEqual(["old", "a"]);
    expect(source.storiesAt).toHaveBeenCalledWith(["old#01"]);
    expect(kept).toEqual([]);
  });

  it("goes by the five another request kept first", async () => {
    const beaten = ["f#01", "e#01", "d#01", "c#01", "b#01"];
    const { front } = setup(six, { beaten });
    const page = await front.front();
    expect(ids(page.five)).toEqual(["f", "e", "d", "c", "b"]);
    expect(ids(page.sections.flatMap((s) => s.stories))).toEqual(["a"]);
  });

  it("leaves out promos, muted newsletters, saved and read issues, and lost ones", async () => {
    const { front } = setup([...six.slice(0, 5), stored("gone", 1, 1)], {
      rows: { a: { promo: true }, c: { savedAt: hoursAgo(1) }, d: { state: "read" } },
      senders: [sender("b", { muted: true }), sender("e", { mustRead: true })],
    });
    const page = await front.front();
    expect(ids(page.five)).toEqual(["e"]);
    expect(page.five[0]!.issue.mustRead).toBe(true);
  });

  it("a story's own topic wins over its newsletter's, and its shelf over the issue's", async () => {
    const { front } = setup([stored("a", 1, 1, { topic: "AI" }), stored("b", 1, 1)], {
      rows: { b: { shelf: "learning" } },
    });
    const page = await front.front();
    expect(page.five.map((f) => f.topic)).toEqual(["AI"]);
    expect(ids(page.learning)).toEqual(["b"]);
  });

  it("names the other newsletters that carried the same news", async () => {
    const { front } = setup([
      stored("a", 1, 1, { eventId: "e" }),
      stored("b", 7, 2, { eventId: "e" }),
    ]);
    const page = await front.front();
    expect(page.five).toHaveLength(1);
    const [issueId, n, hours] = page.five[0]!.issue.id === "a" ? ["b", 7, 2] : ["a", 1, 1];
    expect(page.five[0]!.also).toEqual([
      {
        issueId,
        n,
        publication: `Pub ${issueId}`,
        headline: `${issueId} ${n}`,
        receivedAt: hoursAgo(hours as number),
      },
    ]);
  });

  it("looks back two weeks only when the last days do not fill a page", async () => {
    const few = setup([stored("a", 1, 1), stored("older", 1, 6 * 24)]);
    expect(ids((await few.front.front()).five).sort()).toEqual(["a", "older"]);
    expect(few.source.storiesBetween).toHaveBeenCalledTimes(2);

    const many = setup(Array.from({ length: 30 }, (_, i) => stored("a", i + 1, 1)));
    await many.front.front();
    expect(many.source.storiesBetween).toHaveBeenCalledTimes(1);
  });
});
