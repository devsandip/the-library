import { describe, expect, it } from "vitest";
import type { SenderListItem, UnreadCountsResponse } from "@library/core/types";
import { tally } from "../src/data.js";
import { changed, learningRowId, patchOf, undoOfStory } from "../src/learning.js";

describe("tally (#81)", () => {
  const counts: UnreadCountsResponse = {
    counts: [
      { senderId: "tldr", shelf: "news", topic: "AI", n: 3 },
      // An issue whose every story is Learning: it is counted as stories instead.
      { senderId: "bbg", shelf: "learning", topic: "Systems", n: 1 },
    ],
    saved: 0,
    savedStories: 0,
    learning: [
      { senderId: "tldr", shelf: "learning", topic: "AI", n: 2 },
      { senderId: "bbg", shelf: "learning", topic: "Systems", n: 4 },
    ],
  };
  const none: SenderListItem[] = [];

  it("counts News as issues and Learning as stories", () => {
    const f = tally(counts, none, { shelf: "learning", topics: [], senders: [] })!;
    expect(f.shelves).toEqual({ news: 3, learning: 6 });
    expect(f.total).toBe(6);
    expect(Object.fromEntries(f.senders)).toEqual({ tldr: 2, bbg: 4 });
    expect(tally(counts, none, { shelf: "news", topics: [], senders: [] })!.total).toBe(3);
  });

  it("filters Learning stories by their issue's topic and newsletter", () => {
    const f = tally(counts, none, { shelf: "learning", topics: ["AI"], senders: ["tldr"] })!;
    expect(f.total).toBe(2);
  });
});

describe("a story's change (#81)", () => {
  const story = {
    n: 2,
    headline: "How caches fail",
    summary: "A how-to.",
    shelf: "learning" as const,
  };

  it("reads unread as no state, and keeps what the change leaves alone", () => {
    expect(changed(story, { state: "read" })).toEqual({ ...story, state: "read" });
    expect(changed({ ...story, state: "archived" }, { state: "unread" })).toEqual(story);
    expect(changed({ ...story, state: "read" }, { shelf: "news" })).toEqual({
      ...story,
      shelf: "news",
      state: "read",
    });
  });

  it("names a row by its issue and story", () => {
    expect(learningRowId("abc", 3)).toBe("abc#3");
  });
});

describe("a story's own thumb and Save (#248)", () => {
  const story = { n: 1, headline: "H", summary: "S" };
  const at = "2026-12-23T08:00:00.000Z";

  it("shows and clears each without touching the rest", () => {
    const rated = changed({ ...story, state: "read" }, { rating: 1 });
    expect(rated).toEqual({ ...story, state: "read", rating: 1 });
    expect(changed(rated, { savedAt: at })).toEqual({ ...rated, savedAt: at });
    expect(changed(rated, { rating: undefined })).toEqual({ ...story, state: "read" });
    expect(changed({ ...story, savedAt: at }, { savedAt: undefined })).toEqual(story);
  });

  it("tells the API what changed, and leaves the unsaving to it when archiving", () => {
    expect(patchOf({ rating: -1 })).toEqual({ rating: -1 });
    expect(patchOf({ rating: undefined })).toEqual({ rating: 0 });
    expect(patchOf({ savedAt: at })).toEqual({ saved: true });
    expect(patchOf({ savedAt: undefined })).toEqual({ saved: false });
    expect(patchOf({ state: "archived", savedAt: undefined })).toEqual({ state: "archived" });
  });

  it("undoes an archive back to saved", () => {
    const saved = { ...story, state: "read" as const, savedAt: at, rating: 1 as const };
    const back = undoOfStory(saved, { state: "archived", savedAt: undefined });
    expect(back).toEqual({ state: "read", savedAt: at });
    expect(patchOf(back)).toEqual({ state: "read", saved: true });
    expect(undoOfStory(saved, { rating: undefined })).toEqual({ rating: 1 });
  });
});
