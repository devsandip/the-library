import { describe, expect, it } from "vitest";
import {
  askHref,
  auditHref,
  tuneupHref,
  followingHref,
  frontHref,
  predictionsHref,
  browseHref,
  DEFAULT_QUEUE,
  highlightHref,
  highlightsHref,
  issueHref,
  parse,
  queueHref,
  readBrowse,
  redirect,
  searchHref,
  slug,
  storyHref,
  fromLabel,
  withHighlight,
} from "../src/paths.js";

// Tests run with Vite's BASE_URL of "/", so BASE is "" here; in the app it is "/nutgraf".
const query = (href: string) => Object.fromEntries(new URL(href, "https://x.test").searchParams);
const at = (href: string) => {
  const u = new URL(href, "https://x.test");
  return parse(u.pathname, Object.fromEntries(u.searchParams));
};

describe("slug", () => {
  it("turns names into URL words", () => {
    expect(slug("AI & LLMs")).toBe("ai-llms");
    expect(slug("Startups & Business")).toBe("startups-business");
    expect(slug("The Ken")).toBe("the-ken");
    expect(slug("Lenny's Newsletter")).toBe("lenny-s-newsletter");
  });
});

describe("browse filters in the URL", () => {
  it("leaves the defaults out and reads every part back", () => {
    expect(browseHref({ kind: "news", show: "unread", topics: [], senders: [] })).toBe("/browse");
    const href = browseHref({
      kind: "learning",
      show: "archived",
      topics: ["ai-llms", "startups-business"],
      senders: ["the-ken"],
    });
    expect(href).toBe(
      "/browse?kind=learning&show=archived&topic=ai-llms,startups-business&sender=the-ken",
    );
    expect(readBrowse(query(href))).toEqual({
      kind: "learning",
      show: "archived",
      topics: ["ai-llms", "startups-business"],
      senders: ["the-ken"],
    });
  });

  it("reads anything unknown as the default", () => {
    expect(readBrowse({ kind: "podcasts", show: "saved" })).toEqual({
      kind: "news",
      show: "unread",
      topics: [],
      senders: [],
    });
  });
});

describe("parse", () => {
  it("knows every view", () => {
    expect(at("/today")).toEqual({ name: "today", mode: "deck" });
    expect(at("/today/list")).toEqual({ name: "today", mode: "list" });
    expect(at("/today/brief")).toEqual({ name: "today", mode: "brief" });
    expect(at("/saved")).toEqual({ name: "saved" });
    expect(at("/library")).toEqual({ name: "library" });
    expect(at(searchHref("rate cut & Fed", "newest"))).toEqual({
      name: "search",
      q: "rate cut & Fed",
      sort: "newest",
    });
    expect(at("/library/history?day=2026-10-10")).toEqual({ name: "history", day: "2026-10-10" });
    expect(at("/library/newsletters/the-ken")).toEqual({ name: "newsletter", slug: "the-ken" });
    expect(at("/library/status")).toEqual({ name: "status" });
    expect(at("/library/settings")).toEqual({ name: "settings" });
  });

  it("reads an issue, its story and the deep dive", () => {
    expect(at(issueHref("a b"))).toEqual({ name: "issue", id: "a b" });
    expect(at(issueHref("x", 3))).toEqual({ name: "issue", id: "x", story: 3, deep: undefined });
    expect(at(issueHref("x", 3, "backstory"))).toEqual({
      name: "issue",
      id: "x",
      story: 3,
      deep: "backstory",
    });
  });

  it("reads the Mac's queues", () => {
    const href = queueHref("learning", { ...DEFAULT_QUEUE, order: "newest" }, "x", 2);
    expect(href).toBe("/learning/x/story/2?order=newest");
    expect(at(href)).toEqual({
      name: "queue",
      tab: "learning",
      filters: { show: "unread", order: "newest", topics: [], senders: [] },
      id: "x",
      story: 2,
      deep: undefined,
    });
    expect(at("/news")).toMatchObject({ name: "queue", tab: "news" });
    expect(at("/saved/x")).toMatchObject({ name: "queue", tab: "saved", id: "x" });
  });

  it("finds nothing at a bad path", () => {
    for (const p of [
      "/nope",
      "/today/x",
      "/issue",
      "/issue/x/story/0",
      "/issue/x/story/2/maps",
      "/library/x/y",
    ]) {
      expect(at(p)).toEqual({ name: "not-found" });
    }
  });
});

describe("redirect", () => {
  it("sends the old Home to Today, Browse or the console", () => {
    expect(redirect("/", {}, false)).toBe("/today");
    expect(redirect("/", {}, true)).toBe("/news");
    expect(redirect("/", { shelf: "learning", topic: "AI & LLMs" }, false)).toBe(
      "/browse?kind=learning&topic=ai-llms",
    );
    expect(redirect("/", { view: "saved" }, false)).toBe("/saved");
    expect(redirect("/", { issue: "x" }, false)).toBe("/issue/x");
    expect(redirect("/", { issue: "x" }, true)).toBe("/news/x");
  });

  it("sends the old pages to Library's", () => {
    expect(redirect("/summary", {}, false)).toBe("/today");
    expect(redirect("/history", { day: "2026-10-10" }, false)).toBe(
      "/library/history?day=2026-10-10",
    );
    expect(redirect("/search", { q: "kafka" }, true)).toBe("/library/search?q=kafka");
    expect(redirect("/status", {}, false)).toBe("/library/status");
    expect(redirect("/senders", {}, false)).toBe("/library/newsletters");
    expect(redirect("/senders/abc", {}, false)).toBe("/library/newsletters/abc");
  });

  it("maps each device's views to the other's", () => {
    expect(redirect("/today", {}, true)).toBe("/news");
    expect(redirect("/library", {}, true)).toBe("/news");
    expect(redirect("/browse", { kind: "learning", topic: "ai-llms" }, true)).toBe(
      "/learning?topic=ai-llms",
    );
    expect(redirect("/issue/x/story/2", {}, true)).toBe("/news/x/story/2");
    expect(redirect("/news/x/story/2", {}, false)).toBe("/issue/x/story/2");
    expect(redirect("/news", {}, false)).toBe("/today");
    expect(redirect("/learning", { show: "all" }, false)).toBe("/browse?kind=learning&show=all");
  });

  it("opens an issue at a highlight on either device (#167)", () => {
    const hl = "mock-1.mh0abcd1wxyz";
    expect(highlightHref("mock-1", hl)).toBe(`/issue/mock-1?hl=${hl}`);
    expect(parse("/issue/mock-1", { hl })).toEqual({ name: "issue", id: "mock-1", hl });
    expect(redirect("/issue/mock-1", { hl }, true)).toBe(`/news/mock-1?hl=${hl}`);
    expect(redirect("/learning/mock-1", { show: "all", hl }, false)).toBe(`/issue/mock-1?hl=${hl}`);
    expect(parse("/news/mock-1", { show: "all", hl })).toMatchObject({ id: "mock-1", hl });
    expect(withHighlight("/news/mock-1?show=all", hl)).toBe(`/news/mock-1?show=all&hl=${hl}`);
    // Not a highlight's id: ignored.
    expect(parse("/issue/mock-1", { hl: "x" })).toEqual({ name: "issue", id: "mock-1" });
  });

  it("leaves a view that is already right alone", () => {
    expect(redirect("/today", {}, false)).toBeUndefined();
    expect(redirect("/saved", {}, true)).toBeUndefined();
    expect(redirect("/library/status", {}, true)).toBeUndefined();
    expect(redirect("/news/x", {}, true)).toBeUndefined();
  });
});

describe("Ask (#21)", () => {
  it("lives under Library with its question in the URL", () => {
    expect(askHref()).toBe("/library/ask");
    expect(at(askHref("agent evals?"))).toEqual({ name: "ask", q: "agent evals?" });
  });
});

describe("Following (#22)", () => {
  it("lives under Library", () => {
    expect(followingHref()).toBe("/library/following");
    expect(at(followingHref())).toEqual({ name: "following" });
    expect(at(highlightsHref())).toEqual({ name: "highlights" });
    expect(at("/library/following/x")).toEqual({ name: "not-found" });
    expect(predictionsHref()).toBe("/library/predictions");
    expect(at(predictionsHref())).toEqual({ name: "predictions", view: "open" });
    expect(at(predictionsHref("settled"))).toEqual({ name: "predictions", view: "settled" });
    expect(at("/library/predictions/other")).toEqual({ name: "not-found" });
    expect(at("/library/predictions/settled/x")).toEqual({ name: "not-found" });
    expect(auditHref()).toBe("/library/audit");
    expect(at(auditHref())).toEqual({ name: "audit" });
    expect(at("/library/audit/x")).toEqual({ name: "not-found" });
    expect(tuneupHref()).toBe("/library/tuneup");
    expect(at(tuneupHref())).toEqual({ name: "tuneup" });
    expect(at("/library/tuneup/x")).toEqual({ name: "not-found" });
  });
});

describe("the front page (#245)", () => {
  it("has a page of its own, and one per topic", () => {
    expect(frontHref()).toBe("/stories");
    expect(at(frontHref())).toEqual({ name: "front" });
    expect(at(frontHref(slug("AI & LLMs")))).toEqual({ name: "front", topic: "ai-llms" });
    expect(at("/stories/ai-llms/more")).toEqual({ name: "not-found" });
  });

  it("is home on the Mac while the Stories design is on", () => {
    expect(redirect("/", {}, true, true)).toBe("/stories");
    expect(redirect("/today", {}, true, true)).toBe("/stories");
    expect(redirect("/library", {}, true, true)).toBe("/stories");
    expect(redirect("/stories/ai-llms", {}, true, true)).toBeUndefined();
    // An old link to one issue or a filtered list still opens it.
    expect(redirect("/", { issue: "abc" }, true, true)).toBe("/news/abc");
    expect(redirect("/news", {}, true, true)).toBeUndefined();
  });

  it("is home on the iPhone too, in place of the deck (#246)", () => {
    expect(redirect("/", {}, false, true)).toBe("/stories");
    expect(redirect("/today", {}, false, true)).toBe("/stories");
    expect(redirect("/today/list", {}, false, true)).toBe("/stories");
    expect(redirect("/stories/ai-llms", {}, false, true)).toBeUndefined();
    // The brief keeps its own page, and the other tabs are the same in both designs.
    expect(redirect("/today/brief", {}, false, true)).toBeUndefined();
    expect(redirect("/browse", {}, false, true)).toBeUndefined();
    expect(redirect("/library", {}, false, true)).toBeUndefined();
  });

  it("sends the Mac's list of newsletters to Browse on the iPhone", () => {
    expect(redirect("/news", {}, false, true)).toBe("/browse");
    expect(redirect("/learning", {}, false, true)).toBe("/browse?kind=learning");
    expect(redirect("/news/abc/story/2", {}, false, true)).toBe("/issue/abc/story/2");
    expect(redirect("/news", {}, false)).toBe("/today");
  });

  it("leads home in the Newsletters design, which opens where it always did", () => {
    expect(redirect("/stories/ai-llms", {}, true)).toBe("/news");
    expect(redirect("/stories", {}, false)).toBe("/today");
    expect(redirect("/", {}, true)).toBe("/news");
    expect(redirect("/", {}, false)).toBe("/today");
  });
});

describe("a story's own page (#247)", () => {
  it("has a URL of its own, apart from the topics'", () => {
    expect(storyHref("abc", 3)).toBe("/story/abc/3");
    expect(at("/story/abc/3")).toEqual({ name: "story", id: "abc", n: 3 });
    for (const bad of ["/story/abc", "/story/abc/0", "/story/abc/x", "/story/abc/3/4"]) {
      expect(at(bad)).toEqual({ name: "not-found" });
    }
  });

  it("opens in the Stories design, and as the newsletter's story in the other", () => {
    expect(redirect("/story/abc/3", {}, true, true)).toBeUndefined();
    expect(redirect("/story/abc/3", {}, false, true)).toBeUndefined();
    expect(redirect("/story/abc/3", {}, true)).toBe("/news/abc/story/3");
    expect(redirect("/story/abc/3", {}, false)).toBe("/issue/abc/story/3");
  });

  it("names the view it was opened from", () => {
    expect(fromLabel("/stories/ai-llms")).toBe("Today");
    expect(fromLabel(undefined, "Front page")).toBe("Front page");
    expect(fromLabel("/story/abc/3")).toBe("Back");
    expect(fromLabel("/issue/abc")).toBe("Back");
    expect(fromLabel("/browse?kind=learning")).toBe("Browse");
  });
});
