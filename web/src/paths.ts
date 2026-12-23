import type { PredictionView, SearchSort, Shelf } from "@library/core/types";
import { BASE } from "./config.js";

/**
 * Every view is a URL (the redesign). The phone has four tabs (Today, Browse, Saved, Library);
 * the Mac has a console whose queue is News, Learning or Saved. Library's pages are shared.
 * This module turns paths into screens and back, and maps old and other-device URLs. The Stories
 * design (#245) adds a front page, which is home while it is on.
 */

export type Show = "unread" | "all" | "archived";
export type Order = "best" | "newest";
export type Deep = "timeline" | "backstory" | "takes" | "source";
export type QueueTab = "news" | "learning" | "saved";

export const SHOWS: Show[] = ["unread", "all", "archived"];
const DEEPS: Deep[] = ["timeline", "backstory", "takes", "source"];

/** Browse's sentence on the phone. Topics and senders are slugs (or a sender's id). */
export interface BrowseFilters {
  kind: Shelf;
  show: Show;
  topics: string[];
  senders: string[];
}

/** The Mac queue's filter line. */
export interface QueueFilters {
  show: Show;
  order: Order;
  topics: string[];
  senders: string[];
}

export type Screen =
  /** The front page (#245), whole or one topic's stories (a slug). */
  | { name: "front"; topic?: string }
  /** One story on its own page (#247). */
  | { name: "story"; id: string; n: number }
  | { name: "today"; mode: "deck" | "list" | "brief" }
  | { name: "browse"; filters: BrowseFilters }
  | { name: "saved" }
  | { name: "library" }
  | { name: "search"; q: string; sort: SearchSort }
  | { name: "ask"; q: string }
  | { name: "following" }
  | { name: "highlights" }
  | { name: "predictions"; view: PredictionView }
  | { name: "history"; day?: string }
  | { name: "newsletters" }
  | { name: "audit" }
  | { name: "tuneup" }
  | { name: "newsletter"; slug: string }
  | { name: "status" }
  | { name: "settings" }
  | { name: "issue"; id: string; story?: number; deep?: Deep; hl?: string }
  | {
      name: "queue";
      tab: QueueTab;
      filters: QueueFilters;
      id?: string;
      story?: number;
      deep?: Deep;
      hl?: string;
    }
  | { name: "not-found" };

type Query = Record<string, string | undefined>;

/** "AI & LLMs" -> "ai-llms", "The Ken" -> "the-ken": names as they read in a URL. */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const list = (v: string | undefined) => (v ? v.split(",").filter(Boolean) : []);
const showOf = (v: string | undefined): Show => SHOWS.find((s) => s === v) ?? "unread";
const storyOf = (v: string | undefined) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};
const deepOf = (v: string | undefined) => DEEPS.find((d) => d === v);
/** A highlight to open an issue at (#167): `<issueId>.<key>`. */
const hlOf = (v: string | undefined) =>
  v && /^[A-Za-z0-9_-]{1,64}\.[0-9a-z]{12}$/.test(v) ? v : undefined;

export function readBrowse(q: Query): BrowseFilters {
  return {
    kind: q.kind === "learning" ? "learning" : "news",
    show: showOf(q.show),
    topics: list(q.topic),
    senders: list(q.sender),
  };
}

export function readQueue(q: Query): QueueFilters {
  return {
    show: showOf(q.show),
    order: q.order === "newest" ? "newest" : "best",
    topics: list(q.topic),
    senders: list(q.sender),
  };
}

function queryString(pairs: [string, string | undefined][]): string {
  const q = new URLSearchParams();
  for (const [k, v] of pairs) if (v) q.set(k, v);
  // Commas read better unescaped in a URL bar, and URLSearchParams accepts them back.
  const s = q.toString().replace(/%2C/g, ",");
  return s ? `?${s}` : "";
}

export function browseHref(f: BrowseFilters): string {
  return `${BASE}/browse${queryString([
    ["kind", f.kind === "news" ? undefined : f.kind],
    ["show", f.show === "unread" ? undefined : f.show],
    ["topic", f.topics.join(",")],
    ["sender", f.senders.join(",")],
  ])}`;
}

function queueQuery(f: QueueFilters): string {
  return queryString([
    ["show", f.show === "unread" ? undefined : f.show],
    ["order", f.order === "best" ? undefined : f.order],
    ["topic", f.topics.join(",")],
    ["sender", f.senders.join(",")],
  ]);
}

const storyPath = (story?: number, deep?: Deep) =>
  story ? `/story/${story}${deep ? `/${deep}` : ""}` : "";

export const issueHref = (id: string, story?: number, deep?: Deep) =>
  `${BASE}/issue/${encodeURIComponent(id)}${storyPath(story, deep)}`;

/** A view of an issue opened at one of its highlights (#167), on either device. */
export const withHighlight = (href: string, hl: string | undefined) =>
  hl ? `${href}${href.includes("?") ? "&" : "?"}hl=${encodeURIComponent(hl)}` : href;

/** The issue opened at a highlight, from the Highlights page. */
export const highlightHref = (issueId: string, hl: string) => withHighlight(issueHref(issueId), hl);

export function queueHref(
  tab: QueueTab,
  filters: QueueFilters = DEFAULT_QUEUE,
  id?: string,
  story?: number,
  deep?: Deep,
): string {
  const issue = id ? `/${encodeURIComponent(id)}${storyPath(story, deep)}` : "";
  return `${BASE}/${tab}${issue}${queueQuery(filters)}`;
}

/**
 * Where a view was opened from, for its way back: "‹ Today", "‹ Browse", "‹ Search". `home` is
 * what the device calls its first screen.
 */
export function fromLabel(path: string | undefined, home = "Today"): string {
  const rel = path?.slice(BASE.length) ?? "";
  if (rel.startsWith("/browse")) return "Browse";
  if (rel.startsWith("/saved")) return "Saved";
  if (rel.startsWith("/learning")) return "Learning";
  if (rel.startsWith("/news")) return "Newsletters";
  if (rel.startsWith("/library/search")) return "Search";
  if (rel.startsWith("/library/history")) return "History";
  if (rel.startsWith("/library/newsletters")) return "Newsletters";
  if (rel.startsWith("/library")) return "Library";
  if (rel.startsWith("/issue") || rel.startsWith("/story/")) return "Back";
  return home;
}

export const DEFAULT_QUEUE: QueueFilters = {
  show: "unread",
  order: "best",
  topics: [],
  senders: [],
};
export const DEFAULT_BROWSE: BrowseFilters = {
  kind: "news",
  show: "unread",
  topics: [],
  senders: [],
};

/** The front page of stories (#245), or one topic's part of it (a slug). */
export const frontHref = (topic?: string) =>
  `${BASE}/stories${topic ? `/${encodeURIComponent(topic)}` : ""}`;
/** One story of an issue on its own page (#247), in the Stories design. */
export const storyHref = (id: string, n: number) => `${BASE}/story/${encodeURIComponent(id)}/${n}`;
export const todayHref = (mode: "deck" | "list" | "brief" = "deck") =>
  `${BASE}/today${mode === "deck" ? "" : `/${mode}`}`;
export const savedHref = () => `${BASE}/saved`;
export const libraryHref = () => `${BASE}/library`;
export const searchHref = (q = "", sort: SearchSort = "best") =>
  `${BASE}/library/search${queryString([
    ["q", q],
    ["sort", sort === "best" ? undefined : sort],
  ])}`;
/** Ask Nutgraf (#21): the question in the URL, so Back and a link bring its answer back. */
export const askHref = (q = "") => `${BASE}/library/ask${queryString([["q", q]])}`;
/** Followed stories (#22). */
export const followingHref = () => `${BASE}/library/following`;
/** Highlights (#168): every passage kept, with the Markdown export. */
export const highlightsHref = () => `${BASE}/library/highlights`;
/** Who called it (#24): open predictions by due date, or settled ones. */
export const predictionsHref = (view: PredictionView = "open") =>
  `${BASE}/library/predictions${view === "open" ? "" : "/settled"}`;
export const historyHref = (day?: string) =>
  `${BASE}/library/history${queryString([["day", day]])}`;
export const newslettersHref = () => `${BASE}/library/newsletters`;
/** Subscription audit (#25): keep or drop each newsletter. */
export const auditHref = () => `${BASE}/library/audit`;
/** Weekly tune-up (#26): newsletter rules from your corrections. */
export const tuneupHref = () => `${BASE}/library/tuneup`;
export const newsletterHref = (s: string) => `${BASE}/library/newsletters/${encodeURIComponent(s)}`;
export const statusHref = () => `${BASE}/library/status`;
export const settingsHref = () => `${BASE}/library/settings`;

/** The screen a path shows, on either device. */
export function parse(path: string, q: Query): Screen {
  const rel = path.startsWith(BASE) ? path.slice(BASE.length) : path;
  const parts = rel.split("/").filter(Boolean).map(decodeURIComponent);
  const [head, a, b, c, d] = parts;
  switch (head) {
    case "stories":
      if (!b) return { name: "front", ...(a ? { topic: a } : {}) };
      break;
    case "story": {
      const n = storyOf(b);
      if (a && n !== undefined && !c) return { name: "story", id: a, n };
      break;
    }
    case "today":
      if (!a) return { name: "today", mode: "deck" };
      if ((a === "list" || a === "brief") && !b) return { name: "today", mode: a };
      break;
    case "browse":
      if (!a) return { name: "browse", filters: readBrowse(q) };
      break;
    case "library":
      if (!a) return { name: "library" };
      if (a === "predictions" && (!b || (b === "settled" && !c))) {
        return { name: "predictions", view: b ? "settled" : "open" };
      }
      if (b && !(a === "newsletters" && !c)) break;
      if (a === "search") return { name: "search", q: q.q ?? "", sort: sortOf(q.sort) };
      if (a === "ask") return { name: "ask", q: q.q ?? "" };
      if (a === "following") return { name: "following" };
      if (a === "highlights") return { name: "highlights" };
      if (a === "history") return { name: "history", day: q.day || undefined };
      if (a === "newsletters") return b ? { name: "newsletter", slug: b } : { name: "newsletters" };
      if (a === "audit") return { name: "audit" };
      if (a === "tuneup") return { name: "tuneup" };
      if (a === "status") return { name: "status" };
      if (a === "settings") return { name: "settings" };
      break;
    case "issue": {
      if (!a) break;
      if (!b) return { name: "issue", id: a, hl: hlOf(q.hl) };
      const story = b === "story" ? storyOf(c) : undefined;
      if (story === undefined || (d && !deepOf(d)) || parts.length > 5) break;
      return { name: "issue", id: a, story, deep: deepOf(d) };
    }
    case "news":
    case "learning":
    case "saved": {
      const tab = head as QueueTab;
      if (!a)
        return tab === "saved" ? { name: "saved" } : { name: "queue", tab, filters: readQueue(q) };
      const story = b === "story" ? storyOf(c) : undefined;
      if (b && (story === undefined || (d && !deepOf(d)) || parts.length > 5)) break;
      return {
        name: "queue",
        tab,
        filters: readQueue(q),
        id: a,
        story,
        deep: deepOf(d),
        hl: story ? undefined : hlOf(q.hl),
      };
    }
  }
  return { name: "not-found" };
}

const sortOf = (v: string | undefined): SearchSort => (v === "newest" ? "newest" : "best");

/**
 * Where a URL should go instead, if anywhere: the pre-redesign paths (bookmarks, the home-screen
 * icon's start URL) and the other device's paths, so a URL opened on the wrong device still lands.
 * With `stories` (the Stories design, #245) home is the front page; without it the front page's
 * own URLs go to the home of the Newsletters design.
 */
export function redirect(
  path: string,
  q: Query,
  wide: boolean,
  stories = false,
): string | undefined {
  const rel = path.startsWith(BASE) ? path.slice(BASE.length) : path;
  const parts = rel.split("/").filter(Boolean);
  const [head, a] = parts;

  // The old Home: /?shelf=&view=&topic=<names>&sender=<ids>&issue=
  if (!head) {
    if (q.view === "saved") return savedHref();
    const kind: Shelf = q.shelf === "learning" ? "learning" : "news";
    const show = showOf(q.view);
    const topics = list(q.topic).map(slug);
    const senders = list(q.sender);
    if (stories && !Object.values(q).some(Boolean)) return frontHref();
    if (wide) {
      const filters = { show, order: "best" as const, topics, senders };
      return queueHref(kind, filters, q.issue || undefined);
    }
    if (q.issue) return issueHref(q.issue);
    const filtered = kind !== "news" || show !== "unread" || topics.length || senders.length;
    return filtered ? browseHref({ kind, show, topics, senders }) : todayHref();
  }
  if (head === "summary") {
    if (wide) return queueHref("news", DEFAULT_QUEUE, q.issue || undefined);
    return q.issue ? issueHref(q.issue) : todayHref();
  }
  if (head === "history" && !a) return historyHref(q.day);
  if (head === "search" && !a) return searchHref(q.q, sortOf(q.sort));
  if (head === "status" && !a) return statusHref();
  if (head === "senders") return a ? newsletterHref(a) : newslettersHref();
  if (head === "saved" && !a && q.issue) {
    return wide ? queueHref("saved", DEFAULT_QUEUE, q.issue) : issueHref(q.issue);
  }

  const screen = parse(path, q);
  if (screen.name === "front") {
    return stories ? undefined : wide ? queueHref("news") : todayHref();
  }
  if (screen.name === "story" && !stories) {
    const { id, n } = screen;
    return wide ? queueHref("news", DEFAULT_QUEUE, id, n) : issueHref(id, n);
  }
  if (wide) {
    // The Mac reaches Library's pages from ⌘K; its hub is the console, or the front page.
    if (screen.name === "today" || screen.name === "library") {
      return stories ? frontHref() : queueHref("news");
    }
    if (screen.name === "browse") {
      const f = screen.filters;
      return queueHref(f.kind, {
        ...DEFAULT_QUEUE,
        show: f.show,
        topics: f.topics,
        senders: f.senders,
      });
    }
    // The console opens an issue under News until it knows the issue's shelf.
    if (screen.name === "issue") {
      return withHighlight(
        queueHref("news", DEFAULT_QUEUE, screen.id, screen.story, screen.deep),
        screen.hl,
      );
    }
    return undefined;
  }
  // The deck is the Newsletters design's; the brief is a page of its own in both.
  if (screen.name === "today" && stories && screen.mode !== "brief") return frontHref();
  if (screen.name === "queue") {
    if (screen.id) return withHighlight(issueHref(screen.id, screen.story, screen.deep), screen.hl);
    // The Stories design's list of newsletters is Browse; the other's best of them is the deck.
    if (screen.tab === "news" && !stories) return todayHref();
    const f = screen.filters;
    const kind = screen.tab === "learning" ? "learning" : "news";
    return browseHref({ kind, show: f.show, topics: f.topics, senders: f.senders });
  }
  return undefined;
}
