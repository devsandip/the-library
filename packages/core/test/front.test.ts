import { describe, expect, it } from "vitest";
import {
  fillsFront,
  FRONT_ENOUGH,
  frontLayout,
  isSeen,
  SECTION_SIZE,
  type FrontCandidate,
  type FrontInput,
} from "../src/front.js";

const NOW = Date.parse("2026-12-23T06:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const TOPICS = ["AI", "Systems", "Business"];

/** Story `issueId#nn`; with no interests or ratings, the newest of one newsletter ranks first. */
const story = (
  issueId: string,
  n: number,
  hours: number,
  extra: Partial<FrontCandidate> = {},
): FrontCandidate => ({
  issueId,
  n,
  senderId: `s-${issueId}`,
  receivedAt: hoursAgo(hours),
  shelf: "news",
  topic: "AI",
  state: "unread",
  issueOpen: true,
  ...extra,
});

const layout = (stories: FrontCandidate[], over: Partial<FrontInput> = {}) =>
  frontLayout({
    stories,
    topics: TOPICS,
    senders: new Map(),
    interests: [],
    rated: [],
    now: NOW,
    day: "2026-12-23",
    ...over,
  });

const refs = (picks: { ref: string }[]) => picks.map((p) => p.ref);
const everywhere = (l: ReturnType<typeof layout>) =>
  [...l.five, ...l.sections.flatMap((s) => s.stories), ...l.learning].map((p) => p.ref);

describe("frontLayout", () => {
  it("takes the best stories, not newsletters: closest to the reader's interests first", () => {
    const l = layout(
      [
        story("a", 1, 2, { senderId: "s", vector: [0, 1] }),
        story("a", 2, 2, { senderId: "s", vector: [1, 0] }),
        story("a", 3, 2, { senderId: "s", vector: [0.6, 0.8] }),
      ],
      { interests: [{ name: "AI", vector: [1, 0] }] },
    );
    expect(refs(l.five)).toEqual(["a#02", "a#03", "a#01"]);
    expect(l.five[0]!.reason).toBeTruthy();
    expect(l.candidates).toBe(3);
  });

  it("a story's thumb lifts or sinks stories on its subject, whatever their newsletter (#248)", () => {
    const stories = [
      story("a", 1, 2, { senderId: "s", vector: [1, 0] }),
      story("b", 1, 2, { senderId: "s", vector: [0, 1] }),
    ];
    const thumb = (rating: 1 | -1) => ({
      rated: [
        {
          id: "x#03",
          subject: "Agents book travel",
          rating,
          ratedAt: hoursAgo(5),
          vector: [0, 1],
        },
      ],
    });
    const liked = layout(stories, thumb(1));
    expect(refs(liked.five)).toEqual(["b#01", "a#01"]);
    expect(liked.five[0]!.reason).toBe('Like "Agents book travel", which you found useful');
    expect(refs(layout(stories, thumb(-1)).five)).toEqual(["a#01", "b#01"]);
  });

  it("a story's thumb counts for its newsletter too (#248)", () => {
    // Thompson sampling draws by day, so count over many days.
    const wins = (up: number, down: number) => {
      let n = 0;
      for (let d = 1; d <= 60; d++) {
        const l = layout([story("a", 1, 2), story("b", 1, 2)], {
          day: `day-${d}`,
          senders: new Map([["s-a", { mustRead: false, up, down }]]),
        });
        if (l.five[0]!.ref === "a#01") n++;
      }
      return n;
    };
    expect(wins(6, 0)).toBeGreaterThan(40);
    expect(wins(0, 6)).toBeLessThan(20);
  });

  it("shows an event once, with the other newsletters that carried it, each once", () => {
    const l = layout([
      story("a", 1, 1, { eventId: "e" }),
      story("b", 4, 5, { eventId: "e", senderId: "s-b" }),
      story("b2", 1, 3, { eventId: "e", senderId: "s-b" }),
      story("c", 1, 4, { eventId: "e" }),
      story("d", 1, 2),
    ]);
    const shown = everywhere(l);
    expect(shown).toHaveLength(2);
    expect(shown).toContain("d#01");
    const event = l.five.find((p) => p.ref !== "d#01")!;
    const carriers = [event.ref, ...event.also].map((r) => (r.startsWith("b") ? "b" : r[0]));
    expect(carriers.sort()).toEqual(["a", "b", "c"]);
  });

  it("drops an event once any newsletter's story of it was read", () => {
    const l = layout([
      story("a", 1, 1, { eventId: "e" }),
      story("b", 1, 2, { eventId: "e", state: "read" }),
      story("c", 1, 3),
    ]);
    expect(everywhere(l)).toEqual(["c#01"]);
  });

  it("a News story goes with its issue; a Learning one does not", () => {
    expect(isSeen({ state: "unread", shelf: "news", issueOpen: false })).toBe(true);
    expect(isSeen({ state: "unread", shelf: "learning", issueOpen: false })).toBe(false);
    expect(isSeen({ state: "archived", shelf: "learning", issueOpen: true })).toBe(true);
  });

  it("keeps one digest from filling the five while others have stories", () => {
    const digest = Array.from({ length: 12 }, (_, i) => story("tldr", i + 1, 0));
    const others = ["b", "c", "d"].map((id) => story(id, 1, 60));
    const l = layout([...digest, ...others]);
    expect(l.five).toHaveLength(5);
    expect(refs(l.five).filter((r) => r.startsWith("tldr"))).toHaveLength(2);
    expect(refs(layout(digest).five)).toHaveLength(5);
  });

  it("holds today's five still, read or not, and never repeats their news below", () => {
    const stories = [
      story("a", 1, 40, { state: "read" }),
      story("b", 1, 1),
      story("c", 1, 2, { eventId: "e" }),
      story("d", 1, 3, { eventId: "e" }),
      story("f", 1, 4),
    ];
    const l = layout(stories, { five: ["c#01", "a#01", "gone#01"] });
    expect(refs(l.five)).toEqual(["c#01", "a#01"]);
    expect(l.five[0]!.also).toEqual(["d#01"]);
    expect(l.five[1]!.reason).toBeUndefined();
    expect(l.sections.flatMap((s) => refs(s.stories)).sort()).toEqual(["b#01", "f#01"]);
  });

  it("lays the rest out by topic in the reader's order, an unknown topic last", () => {
    const rest = [
      story("x", 1, 1, { topic: "Business" }),
      story("y", 1, 2, { topic: "An old topic" }),
      story("z", 1, 3, { topic: "AI" }),
      story("w", 1, 4, { topic: undefined }),
    ];
    const l = layout([story("five", 1, 0), ...rest], { five: ["five#01"] });
    expect(l.sections.map((s) => s.topic)).toEqual(["AI", "Business", undefined]);
    expect(refs(l.sections[2]!.stories).sort()).toEqual(["w#01", "y#01"]);
  });

  it("limits a section, and one newsletter's share of its first stories", () => {
    const digest = Array.from({ length: 20 }, (_, i) => story("tldr", i + 1, 0));
    const others = ["b", "c"].map((id) => story(id, 1, 60));
    const l = layout([story("five", 1, 0), ...digest, ...others], { five: ["five#01"] });
    const section = refs(l.sections[0]!.stories);
    expect(section).toHaveLength(SECTION_SIZE);
    expect(new Set(section).size).toBe(SECTION_SIZE);
    expect(section.slice(0, 4).filter((r) => r.startsWith("tldr"))).toHaveLength(2);
  });

  it("keeps Learning apart, unless another newsletter carried the same thing as News", () => {
    const l = layout([
      story("a", 1, 1, { shelf: "learning" }),
      story("b", 1, 1, { shelf: "learning", eventId: "e" }),
      story("c", 1, 2, { eventId: "e" }),
    ]);
    expect(refs(l.learning)).toEqual(["a#01"]);
    expect(refs(l.five)).toEqual(["c#01"]);
    expect(l.five[0]!.also).toEqual(["b#01"]);
  });

  it("is empty for a reader with nothing unread", () => {
    expect(layout([])).toEqual({ five: [], sections: [], learning: [], candidates: 0 });
  });
});

describe("fillsFront", () => {
  it("counts unread News only", () => {
    const news = Array.from({ length: FRONT_ENOUGH }, (_, i) => story("a", i + 1, 1));
    expect(fillsFront(news)).toBe(true);
    expect(fillsFront([...news.slice(1), story("b", 1, 1, { shelf: "learning" })])).toBe(false);
    expect(fillsFront([...news.slice(1), story("b", 1, 1, { state: "read" })])).toBe(false);
  });
});
