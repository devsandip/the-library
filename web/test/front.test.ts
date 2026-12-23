import { describe, expect, it } from "vitest";
import type { FrontResponse, FrontStory } from "@library/core/types";
import {
  onFront,
  placeOf,
  seen,
  topicsOn,
  topicStories,
  withIssue,
  withStory,
} from "../src/front.js";

const story = (id: string, n: number, extra: Partial<FrontStory> = {}): FrontStory => ({
  issue: {
    id,
    senderId: "s",
    publication: "Platformer",
    subject: id,
    snippet: "",
    receivedAt: "2026-12-23T06:00:00.000Z",
    readMinutes: 3,
    state: "unread",
  },
  story: { n, headline: `${id} ${n}`, summary: "What it says.", shelf: "news" },
  ...extra,
});
const learning = (id: string, n: number, topic: string) => {
  const s = story(id, n, { topic });
  return { ...s, story: { ...s.story, shelf: "learning" as const } };
};
const page: FrontResponse = {
  day: "2026-12-23",
  five: [story("a", 1, { topic: "AI & LLMs" }), story("a", 2)],
  sections: [
    { topic: "Tech Industry", stories: [story("b", 1, { topic: "Tech Industry" })] },
    { topic: "AI & LLMs", stories: [story("c", 1, { topic: "AI & LLMs" })] },
    { stories: [story("d", 1)] },
  ],
  learning: [learning("a", 3, "System Design"), learning("e", 1, "AI & LLMs")],
  candidates: 7,
};
const seenRefs = (p: FrontResponse) =>
  [...p.five, ...p.sections.flatMap((s) => s.stories), ...p.learning]
    .filter(seen)
    .map((s) => `${s.issue.id}${s.story.n}`);

describe("what was read since the page was laid out", () => {
  it("marks an issue's News read with the issue, and leaves its Learning alone", () => {
    expect(seenRefs(page)).toEqual([]);
    expect(seenRefs(withIssue(page, "a", { state: "read" }))).toEqual(["a1", "a2"]);
    expect(seenRefs(withIssue(page, "a", { savedAt: "2026-12-23T07:00:00.000Z" }))).toEqual([
      "a1",
      "a2",
    ]);
  });

  it("marks one story, and brings it back when it is unread again", () => {
    const read = withStory(page, "a", 3, { state: "read" });
    expect(seenRefs(read)).toEqual(["a3"]);
    expect(seenRefs(withStory(read, "a", 3, { state: undefined }))).toEqual([]);
  });

  it("moves nothing on the page", () => {
    const read = withIssue(page, "c", { state: "archived" });
    expect(read.sections.map((s) => s.stories.map((x) => x.issue.id))).toEqual([
      ["b"],
      ["c"],
      ["d"],
    ]);
  });
});

describe("topics", () => {
  it("lists the page's topics in the reader's order, once each", () => {
    expect(topicsOn(page, ["AI & LLMs", "Product Management", "System Design"])).toEqual([
      "AI & LLMs",
      "System Design",
      "Tech Industry",
    ]);
  });

  it("gathers one topic's stories, the five first, with Learning apart", () => {
    const { news, learning } = topicStories(page, "ai-llms");
    expect(news.map((s) => s.issue.id)).toEqual(["a", "c"]);
    expect(learning.map((s) => s.issue.id)).toEqual(["e"]);
    expect(topicStories(page, "nothing").news).toEqual([]);
  });
});

describe("going from one story to the next (#247)", () => {
  const ref = (s?: FrontStory) => s && `${s.issue.id}${s.story.n}`;
  const place = (p: FrontResponse, id: string, n: number) => {
    const { five, previous, next } = placeOf(p, id, n);
    return [five, ref(previous), ref(next)];
  };

  it("numbers today's five and goes on down the page", () => {
    expect(place(page, "a", 1)).toEqual([1, undefined, "a2"]);
    expect(place(page, "a", 2)).toEqual([2, "a1", "b1"]);
    expect(place(page, "b", 1)).toEqual([undefined, "a2", "c1"]);
    expect(place(page, "e", 1)).toEqual([undefined, "a3", undefined]);
  });

  it("skips what was read, but steps back to it", () => {
    const read = withStory(page, "a", 2, { state: "read" });
    expect(place(read, "a", 1)).toEqual([1, undefined, "b1"]);
    expect(place(read, "b", 1)).toEqual([undefined, "a2", "c1"]);
  });

  it("leads a story that is not on the page to the first unread one", () => {
    expect(place(withStory(page, "a", 1, { state: "read" }), "z", 9)).toEqual([
      undefined,
      undefined,
      "a2",
    ]);
    expect(onFront(page, "z", 9)).toBeUndefined();
    expect(ref(onFront(page, "c", 1))).toBe("c1");
  });
});
