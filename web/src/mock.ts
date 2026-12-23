/**
 * In-memory backend for local UI work (VITE_MOCK=1 pnpm --filter @library/web dev).
 * Loaded with a dynamic import, so production bundles never include it.
 */
import { readerDay } from "@library/core/days";
import { trackRecord } from "@library/core/predictions";
import { byVerdict, suggest } from "@library/core/audit";
import { followOrder, followView, type StoredFollow } from "@library/core/follow";
import { frontLayout, frontRef, type FrontPick } from "@library/core/front";
import { storyPassage } from "@library/core/passage";
import { storyRef } from "@library/core/stories";
import { issueDoc, queryTerms, rankByWords, storyDoc } from "@library/core/search";
import {
  cleanNote,
  cleanQuote,
  HIGHLIGHT_MAX,
  newHighlightKey,
  sameQuote,
} from "@library/core/highlights";
import { readerZone } from "./zone.js";
import { EXPORT_ABOUT, type ReaderExport } from "@library/core/export";
import { DEFAULT_SETTINGS, type ReaderSettings, type SettingsAnswer } from "@library/core/settings";
import type {
  AskResponse,
  AuditCard,
  AuditResponse,
  TuneupNewsletter,
  TuneupProposal,
  TuneupResponse,
  DigestStats,
  Follow,
  FollowingResponse,
  FollowPoint,
  FrontResponse,
  FrontStory,
  Highlight,
  HighlightQuote,
  HighlightsResponse,
  HistoryResponse,
  IssueDetailResponse,
  IssueListItem,
  IssueListResponse,
  IssueStoriesResponse,
  IssueStory,
  LearningItem,
  LearningListResponse,
  Narrative,
  NowReadingResponse,
  Rating,
  ReaderState,
  RelatedResponse,
  SearchHit,
  SearchResponse,
  SearchSort,
  SenderDetailResponse,
  SenderListItem,
  SenderListResponse,
  SenderPatch,
  Shelf,
  StatusResponse,
  StoryPageResponse,
  StoryPatch,
  SourceCheck,
  SourceResponse,
  SummaryResponse,
  Takes,
  TakesResponse,
  Timeline,
  TimelinePoint,
  TimelineResponse,
  Topic,
  TopicListResponse,
  UnreadCount,
  UnreadCountsResponse,
  View,
  Prediction,
  PredictionStatus,
  PredictionsResponse,
  PredictionView,
} from "@library/core/types";
import type { LibraryApi, ListIssuesOptions, ListLearningOptions } from "./api.js";

/** VITE_ONBOARDING=1 starts the mock as a new reader, who sees onboarding first (#221). */
let mockOnboarded = import.meta.env.VITE_ONBOARDING !== "1";

/** VITE_OPERATOR=0 starts the mock as a reader who is not an operator (#224). */
const mockOperator = import.meta.env.VITE_OPERATOR !== "0";

/** The reader's settings (#184): VITE_ZONE starts the mock in another time zone. */
let mockSettings: ReaderSettings = {
  ...DEFAULT_SETTINGS,
  timeZone: import.meta.env.VITE_ZONE ?? DEFAULT_SETTINGS.timeZone,
};
const HOUR = 3_600_000;
const now = Date.now();

/** [publication, Must Read] */
const SENDERS: [string, boolean][] = [
  ["The Ken", true],
  ["ByteByteGo", true],
  ["System Design Newsletter", true],
  ["Lenny's Newsletter", true],
  ["The Pragmatic Engineer", true],
  ["Business Insider", true],
  ["Platformer", true],
  ["Product Talk", true],
  ["System Design Roadmap", false],
  ["Fortune 500 Digest", false],
  ["TLDR Dev", false],
  ["The Juggernaut", false],
  ["Pirate Wires Daily", false],
  ["WSJ What's News", false],
  ["TLDR Data", false],
  ["The Verge", false],
  ["Example Weekly", false],
  ["TLDR AI", false],
  ["TLDR", false],
  ["The Batch", false],
  ["Inc42", false],
  ["Exponential View", false],
  ["Stratechery", false],
];

const senders: SenderListItem[] = SENDERS.map(([publication, mustRead], i) => {
  const senderId = `s${String(i + 1).padStart(12, "0")}`;
  return {
    senderId,
    senderKey: `${publication.toLowerCase().replace(/[^a-z]+/g, "")}@example.test`,
    publication,
    muted: false,
    mustRead,
    up: 0,
    down: 0,
    issueCount: 0,
    lastSeenAt: new Date(now).toISOString(),
    unsubscribeUrl: `https://example.test/unsubscribe/${senderId}`,
  };
});

const topics: Topic[] = [
  "AI & LLMs",
  "AI Infrastructure",
  "Product Management",
  "System Design",
  "Software Engineering",
  "Startups & Business",
  "Tech Industry",
  "Data & Analytics",
  "General Interest",
].map((name) => ({ name, description: `Issues about ${name.toLowerCase()}` }));

/** [publication, shelf, topic, subject, summary, hours ago, minutes, state] */
type Row = [
  string,
  Shelf | null,
  string | null,
  string,
  string | null,
  number,
  number,
  ReaderState,
];
const ROWS: Row[] = [
  [
    "The Ken",
    "news",
    "Startups & Business",
    "How do we fix how India sells insurance?",
    "Why India's insurance market rewards the people who sell policies over the people who buy them, and what a fix would take.",
    2,
    6,
    "unread",
  ],
  [
    "Platformer",
    "news",
    "AI & LLMs",
    "Does intelligence need a hard cap?",
    "The case for and against capping how capable frontier models may get, and who could enforce it.",
    5,
    9,
    "unread",
  ],
  [
    "Business Insider",
    "news",
    "AI & LLMs",
    "Meta wanted to train AI on employee data",
    "Meta's plan to train models on internal work chats, and the pushback from staff.",
    7,
    2,
    "unread",
  ],
  [
    "TLDR Dev",
    "news",
    "AI & LLMs",
    "Gemini 4 Argon, gRPC vs REST, securing agents",
    "Google ships Gemini 4 Argon; when gRPC beats REST; three ways to keep coding agents in bounds.",
    6,
    5,
    "unread",
  ],
  [
    "Fortune 500 Digest",
    "news",
    "AI Infrastructure",
    "Nscale files for a $35 billion IPO",
    "An AI data-centre builder goes public despite losses; Bitcoin rallies on rate news.",
    8,
    7,
    "unread",
  ],
  [
    "WSJ What's News",
    "news",
    "Startups & Business",
    "The Fed is set to raise rates",
    "A first rate rise in years looks likely; a pipeline shutdown lifts oil prices.",
    9,
    5,
    "unread",
  ],
  [
    "Pirate Wires Daily",
    "news",
    "Tech Industry",
    "Three morning takes",
    "Takes on AI regulation, the defence-tech boom and a founder feud.",
    10,
    4,
    "unread",
  ],
  [
    "The Verge",
    "news",
    "Tech Industry",
    "Inside the sudden boom in AI safety",
    "Why AI safety went from niche research to a crowded, well-funded field this year.",
    26,
    6,
    "unread",
  ],
  ["Example Weekly", null, null, "Images from everywhere", null, 30, 3, "unread"],
  [
    "ByteByteGo",
    "learning",
    "System Design",
    "How Netflix taught an LLM to recommend movies",
    "How Netflix tuned a language model on viewing history to rank what you see next.",
    25,
    12,
    "unread",
  ],
  [
    "System Design Newsletter",
    "learning",
    "System Design",
    "How vector databases search billions of vectors in milliseconds",
    "Approximate nearest-neighbour search, HNSW graphs and quantisation, step by step.",
    49,
    10,
    "unread",
  ],
  [
    "Lenny's Newsletter",
    "learning",
    "Product Management",
    "Inside Gemini: how Google runs product for its model",
    "How the Gemini team plans, ships and measures a model as a product.",
    73,
    14,
    "unread",
  ],
  [
    "The Pragmatic Engineer",
    "learning",
    "Software Engineering",
    "Building resilient systems with Sam Newman",
    "Timeouts, retries and bulkheads: resilience patterns that hold up in production.",
    50,
    16,
    "unread",
  ],
  [
    "Product Talk",
    "learning",
    "Product Management",
    "Testing assumptions",
    "Turning risky assumptions into small, fast tests before anyone writes code.",
    120,
    8,
    "unread",
  ],
  [
    "System Design Roadmap",
    "learning",
    "System Design",
    "Design an API gateway: a walkthrough",
    "Routing, auth and rate limiting for an API gateway, designed one decision at a time.",
    97,
    6,
    "unread",
  ],
  [
    "TLDR Data",
    "learning",
    "Data & Analytics",
    "Postgres at 118 million queries a second",
    "How one team scaled Postgres reads with sharding and connection pooling.",
    75,
    5,
    "unread",
  ],
  [
    "The Juggernaut",
    "learning",
    "General Interest",
    "How snakes and ladders lost its soul",
    "The board game began as an Indian lesson in karma before it became a children's race.",
    145,
    7,
    "unread",
  ],
  [
    "The Verge",
    "news",
    "Tech Industry",
    "The week's best phones, ranked",
    "A quick ranking of this year's phones by camera, battery and price.",
    60,
    4,
    "read",
  ],
  [
    "TLDR Dev",
    "news",
    "Software Engineering",
    "Bun 2, Deno's comeback and a faster Git",
    "Bun 2 lands; Deno courts enterprises; a Git change makes big clones quicker.",
    54,
    5,
    "read",
  ],
  [
    "ByteByteGo",
    "learning",
    "System Design",
    "Consistent hashing, explained with one diagram",
    "Why consistent hashing keeps caches stable when servers come and go.",
    170,
    9,
    "read",
  ],
  [
    "Fortune 500 Digest",
    "news",
    "Startups & Business",
    "Ten deals that defined the quarter",
    "The quarter's biggest mergers and what each one says about the market.",
    200,
    6,
    "archived",
  ],
  // More News, so the Today deck and the five have a day's worth (the redesign).
  [
    "TLDR AI",
    "news",
    "AI & LLMs",
    "OpenAI agents book travel, Mistral goes small",
    "OpenAI opens booking agents to all paid users; Mistral releases a 3B model that runs on phones; Apple lets its on-device model call apps; an eval startup raises $60M as labs buy in; Google brings deep research to Workspace.",
    3,
    5,
    "unread",
  ],
  [
    "TLDR",
    "news",
    "Tech Industry",
    "Meta's display glasses, Uber's robotaxi pilot",
    "Meta's display glasses go on sale; Uber starts a robotaxi pilot in two cities; Figma turns prompts into slide decks; Stripe adds stablecoin payouts.",
    7,
    5,
    "unread",
  ],
  [
    "The Batch",
    "news",
    "AI & LLMs",
    "Small models, big margins",
    "Why labs are racing to ship 1 to 4B models: cheaper inference and on-device privacy.",
    24,
    6,
    "unread",
  ],
  [
    "Inc42",
    "news",
    "Startups & Business",
    "Quick commerce's quiet consolidation",
    "Two of India's quick-commerce apps are merging dark stores as the discounts dry up.",
    9,
    5,
    "unread",
  ],
  [
    "Exponential View",
    "news",
    "Tech Industry",
    "The price of a token, falling",
    "Token prices fell tenfold in a year. What that does to the margins of software built on them.",
    22,
    8,
    "unread",
  ],
  [
    "Platformer",
    "news",
    "AI & LLMs",
    "The agents are here, and they're bad at checkout",
    "A week with the new booking agents: good at planning a trip, still stuck at payment pages and airline logins.",
    2,
    9,
    "unread",
  ],
  [
    "The Ken",
    "news",
    "Startups & Business",
    "Zepto's IPO math",
    "Zepto's draft filing shows dark stores in profit in nine cities. The Ken asks whether that lasts once the discounts stop.",
    5,
    11,
    "unread",
  ],
  [
    "Stratechery",
    "news",
    "Tech Industry",
    "Aggregators and agents",
    "If agents do the shopping, who owns the customer? A look at what changes for the aggregators.",
    12,
    14,
    "unread",
  ],
];

/** Offline placeholder image, so mock mode makes no network requests. */
const PLACEHOLDER_IMAGE =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="1200" height="600" fill="#d9d4c7"/><path d="M0 480 L300 300 L520 420 L800 220 L1200 460 V600 H0Z" fill="#b8b09c"/></svg>',
  );

const issues: (IssueListItem & { html: string; ratedAt?: string })[] = ROWS.map(
  ([publication, shelf, topic, subject, summary, hours, minutes, state], i) => {
    const s = senders.find((x) => x.publication === publication)!;
    s.issueCount++;
    return {
      id: `mock-${i + 1}`,
      senderId: s.senderId,
      publication,
      subject,
      snippet:
        "A short preview line from the top of the issue, the way Gmail shows it in the inbox list.",
      receivedAt: new Date(now - hours * HOUR).toISOString(),
      readMinutes: minutes,
      state,
      viewOnlineUrl: `https://example.test/p/${i + 1}`,
      ...(shelf ? { shelf } : {}),
      ...(topic ? { topic } : {}),
      ...(summary ? { summary } : {}),
      html: sampleHtml(subject, publication),
    };
  },
);

/** A few screens long, in numbered parts, so the place in an issue (#44) can be seen. */
function sampleHtml(subject: string, publication: string): string {
  const parts = [1, 2, 3, 4, 5, 6]
    .map(
      (n) => `<h2 style="font-size:20px">Part ${n}</h2>
<p>${Array.from({ length: 10 }, (_, k) => `Sentence ${k + 1} of part ${n} is placeholder text for local development. `).join("")}</p>
${n % 2 ? `<img src="${PLACEHOLDER_IMAGE}" width="600" alt="illustration ${n}">` : ""}`,
    )
    .join("\n");
  return `<table width="600" align="center" style="font-family:Georgia,serif;color:#222"><tr><td>
<p style="font-size:12px;color:#888">${publication}</p>
<h1 style="font-size:28px;line-height:1.2">${subject}</h1>
<p>Newsletters arrive as 600 pixel wide tables like this one. The reader frame makes them fit a phone screen without breaking the layout.</p>
${parts}
<p><a href="https://example.test/read-more">Read the full post</a></p>
<p style="font-size:12px;color:#888">You are reading ${publication}. Unsubscribe any time.</p>
</td></tr></table>`;
}

const delay = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const statesFor: Record<View, ReaderState[]> = {
  unread: ["unread"],
  all: ["unread", "read"],
  archived: ["archived"],
  saved: ["unread", "read"],
};
const strip = ({
  html: _html,
  ratedAt: _ratedAt,
  ...item
}: IssueListItem & { html: string; ratedAt?: string }): IssueListItem => item;
const mustSet = () => new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));
const withStar = (i: IssueListItem): IssueListItem =>
  mustSet().has(i.senderId) ? { ...i, mustRead: true } : i;

function find(id: string) {
  const issue = issues.find((i) => i.id === id);
  if (!issue) throw new Error("issue not found");
  return issue;
}

// Two issues start saved (#43): one read, one not.
for (const [id, hours] of [
  ["mock-6", 5],
  ["mock-9", 26],
] as const) {
  const i = issues.find((x) => x.id === id);
  if (i && i.state !== "archived") i.savedAt = new Date(now - hours * HOUR).toISOString();
}

/**
 * Kept passages (#167, #168). The first issue starts with two: one with a note, and one its page
 * no longer holds, which the reader lists under the issue. A few more, over the last two weeks,
 * fill the Highlights page.
 */
const highlights = new Map<string, Highlight>();
for (const [issueId, exact, hours, note] of [
  [
    "mock-1",
    "Newsletters arrive as 600 pixel wide tables like this one.",
    3,
    "Why the frame scales.",
  ],
  ["mock-1", "A passage from an older version of this issue, gone from its page.", 2, undefined],
  ["mock-3", "Sentence 3 of part 2 is placeholder text for local development.", 30, undefined],
  [
    "mock-3",
    "Sentence 1 of part 4 is placeholder text for local development.",
    29,
    "Worth a post on [[Reading]], with the $5 to $10 figure.",
  ],
  ["mock-7", "Sentence 6 of part 1 is placeholder text for local development.", 120, undefined],
  [
    "mock-12",
    "Sentence 2 of part 5 is placeholder text for local development.",
    300,
    "Ask about this.",
  ],
] as const) {
  const at = now - hours * HOUR;
  const h: Highlight = {
    id: `${issueId}.${newHighlightKey(at)}`,
    issueId,
    exact,
    prefix: "",
    suffix: "",
    ...(note ? { note } : {}),
    createdAt: new Date(at).toISOString(),
  };
  highlights.set(h.id, h);
}
const issueHighlights = (id: string) =>
  [...highlights.values()]
    .filter((h) => h.issueId === id)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/** Today's top 5 as first shown, like the API's digest log, and when. */
let mockDigest: string[] | undefined;
let mockDigestAt: string | undefined;

/** Now reading (#44): starts a third of the way into an issue, as if read on another device. */
let mockPlace: { issueId: string; position: number; since: string; at: string } | undefined = {
  issueId: "mock-3",
  position: 0.35,
  since: new Date(now - 3 * HOUR).toISOString(),
  at: new Date(now - 2 * HOUR).toISOString(),
};

/** The API's rules: hidden once finished, archived, or rated after it was opened. */
function mockNowReading(): NowReadingResponse {
  if (!mockPlace || mockPlace.position >= 1) return {};
  const i = issues.find((x) => x.id === mockPlace!.issueId);
  if (!i || i.state === "archived" || (i.rating && i.ratedAt! >= mockPlace.since)) return {};
  return { nowReading: { issue: strip(i), position: mockPlace.position, at: mockPlace.at } };
}

/** A stand-in for the success measure: three earlier days, plus today's digest as rated so far. */
function digestStats(): DigestStats {
  const today = issues.filter((i) => mockDigest?.includes(i.id));
  return {
    days: 3 + (mockDigest ? 1 : 0),
    shown: 15 + today.length,
    useful: 7 + today.filter((i) => i.rating === 1).length,
    notUseful: 3 + today.filter((i) => i.rating === -1).length,
  };
}

/**
 * A stand-in for read history (#42): four issues opened on each of today, yesterday and three
 * days ago, so previous and next skip the empty day between. Opens after now are not shown yet.
 */
function mockHistory(day: string): HistoryResponse {
  const days = [0, 1, 3].map((k) => readerDay(now - k * 24 * HOUR, readerZone()));
  const opens = days
    .flatMap((d, k) =>
      issues.slice(k * 4, k * 4 + 4).map((issue, n) => ({
        day: d,
        issue,
        at: new Date(`${d}T${String(8 + n * 3).padStart(2, "0")}:15:00+05:30`).toISOString(),
      })),
    )
    .filter((o) => Date.parse(o.at) <= now);
  const withReads = [...new Set(opens.map((o) => o.day))].sort();
  const earlier = withReads.filter((d) => d < day).pop();
  const later = withReads.find((d) => d > day);
  return {
    day,
    items: opens
      .filter((o) => o.day === day)
      // Every third read a peek left open (#56), as History tells them apart.
      .map((o, n) => ({
        ...withStar(strip(o.issue)),
        openedAt: o.at,
        via: n % 3 === 2 ? ("peek" as const) : ("open" as const),
      }))
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt)),
    ...(earlier ? { previousDay: earlier } : {}),
    ...(later ? { nextDay: later } : {}),
  };
}

/** A stand-in for the day in brief (#18): sample threads citing the top News issues. */
function mockNarrative(top: IssueListItem[]): Narrative | undefined {
  if (top.length < 4) return undefined;
  const from = (...n: number[]) =>
    n.map((k) => ({ issueId: top[k]!.id, publication: top[k]!.publication }));
  return {
    at: new Date(now - 2 * HOUR).toISOString(),
    stories: 42,
    newsletters: 7,
    threads: [
      {
        title: "Cheaper small models reach the enterprise",
        text:
          "Two labs released small models priced for high-volume work, and a cloud provider cut " +
          "its per-token rates by a third the same day. Together they make routine agent work " +
          "cheaper for teams already paying for larger models.",
        sources: from(0, 2),
      },
      {
        title: "App stores set rules for AI agents",
        text:
          "An app store now requires apps to say when an agent acts for the user. Two developer " +
          "newsletters walked through what changes for apps that book, buy or message on a " +
          "user's behalf.",
        sources: from(1),
      },
      {
        title: "Chip demand keeps suppliers stretched",
        text:
          "A foundry reported another record month on AI chip orders, and a memory maker said " +
          "its supply is sold out through next year.",
        sources: from(3),
      },
    ],
  };
}

/** Each story's own shelf, state, thumb and save as changed in mock mode (#81, #248), by `<issue id>#<n>`. */
const storyMarks = new Map<
  string,
  Partial<Pick<IssueStory, "shelf" | "state" | "rating" | "savedAt">>
>();

/**
 * A stand-in for Jev (#81): a Learning issue's stories are Learning, and inside a News digest a
 * story that reads like a how-to ("when gRPC beats REST", "three ways to...") is.
 */
function mockShelf(i: IssueListItem, headline: string, digest: boolean): Shelf {
  if (i.shelf === "learning") return "learning";
  return digest && /\b(how|when|ways|why)\b/i.test(headline) ? "learning" : "news";
}

/** A stand-in for Jev's topic (#243): a few of a digest's stories differ from their newsletter. */
function mockTopic(i: IssueListItem, headline: string): { topic?: string } {
  const own = /\$60M|stablecoin|Bitcoin|oil prices/i.test(headline)
    ? "Startups & Business"
    : /coding agents|gRPC/i.test(headline)
      ? "Software Engineering"
      : undefined;
  return own ? { topic: own } : i.topic ? { topic: i.topic } : {};
}

/** Stories the mock's newsletters share (#15), so one can lead with the others under it (#244). */
const SHARED: { id: string; stories: [publication: string, headline: RegExp][] }[] = [
  {
    id: "event-booking-agents",
    stories: [
      ["Platformer", /bad at checkout/],
      ["TLDR AI", /booking agents/],
      ["Stratechery", /Aggregators/],
    ],
  },
  {
    id: "event-small-models",
    stories: [
      ["TLDR AI", /Mistral/],
      ["The Batch", /Small models/],
    ],
  },
];
const sharedEvent = (i: IssueListItem, headline: string) =>
  SHARED.find((e) => e.stories.some(([p, h]) => p === i.publication && h.test(headline)))?.id;

/** Stand-ins for the embeddings: how near a topic is to AI, to startups and to neither. */
const MOCK_INTERESTS = [
  { name: "AI", vector: [1, 0, 0] },
  { name: "startups", vector: [0, 1, 0] },
];
const mockVector = (topic = "") =>
  topic.startsWith("AI")
    ? [1, 0.1, 0.1]
    : topic.startsWith("Startups")
      ? [0.3, 0.8, 0.2]
      : topic.startsWith("Tech")
        ? [0.6, 0.4, 0.4]
        : [0.2, 0.2, 0.9];
/** Today's five as first shown, like the API's. */
let mockFive: string[] | undefined;

/**
 * A stand-in for the story index (#15): a digest's subject or Claude's line lists its stories with
 * semicolons, so each part is a story; anything else is one story. Promos have none, as in the API.
 */
function mockStories(i: IssueListItem): IssueStoriesResponse {
  if (i.promo) return { stories: [] };
  const listed = [i.subject, i.summary ?? ""].find((t) => t.includes(";")) ?? i.subject;
  const parts = listed
    .split(";")
    .map((p) => p.trim().replace(/\.$/, ""))
    .filter(Boolean);
  return {
    stories: parts.map((part, k) => ({
      n: k + 1,
      headline: part.charAt(0).toUpperCase() + part.slice(1),
      summary:
        parts.length > 1
          ? `What ${i.publication} says about this, in a sentence or two, with the source linked.`
          : (i.summary ?? i.snippet) +
            " A second sentence from the story index says a little more than the line above.",
      ...(parts.length > 1 ? { link: `https://example.test/${i.id}/story-${k + 1}` } : {}),
      ...namesIn(part),
      shelf: mockShelf(i, part, parts.length > 1),
      ...mockTopic(i, part),
      ...storyMarks.get(`${i.id}#${k + 1}`),
    })),
  };
}

/** Stories saved on their own (#248), newest saved first. */
const mockSavedStories = (): LearningItem[] =>
  issues
    .flatMap((i) =>
      mockStories(i)
        .stories.filter((s) => s.savedAt)
        .map((story) => ({ issue: withStar(strip(i)), story })),
    )
    .sort((a, b) => b.story.savedAt!.localeCompare(a.story.savedAt!));

/** An issue's clean text, its stories under their headings, for a story's page (#247). */
const mockText = (i: IssueListItem) =>
  mockStories(i)
    .stories.map(
      (s) =>
        `${s.headline}\n\n${s.headline}, says ${i.publication}, and this paragraph stands in for the newsletter's own words about it. It runs to a few sentences, the way a digest's item does.\n\nA second paragraph gives the detail behind it, and ends where the next story starts.`,
    )
    .join("\n\n");

/** An issue follows its stories (#81): Learning when every one is. */
function deriveShelf(i: IssueListItem) {
  const stories = mockStories(i).stories;
  if (stories.length) i.shelf = stories.every((s) => s.shelf === "learning") ? "learning" : "news";
}

/** A stand-in for the story index's names: the capitalised words after the first. */
function namesIn(text: string): { names?: string[] } {
  const names = [...new Set(text.split(/\s+/).slice(1))]
    .map((w) => w.replace(/[^\p{L}\p{N}]+$/u, "").replace(/'s$/, ""))
    .filter((w) => /^\p{Lu}/u.test(w) && w.length > 2)
    .slice(0, 3);
  return names.length ? { names } : {};
}

/** Timelines written in mock mode (#19), by "<issueId>#<n>". */
const timelines = new Map<string, Timeline>();
const takesKept = new Map<string, Takes>();
const checksKept = new Map<string, SourceCheck>();
/** Source checks running in mock mode's stand-in background, done after a few seconds. */
const checksRunning = new Map<string, { since: string; check: SourceCheck }>();
const MOCK_CHECK_MS = 5500;
/** Followed stories in mock mode (#22), by event; seeded on first read. */
const follows = new Map<string, StoredFollow>();

/** A story as a follow's point: the story itself, opening at it inside a digest. */
function storyPoint(i: IssueListItem, n: number, at = i.receivedAt): FollowPoint {
  const own = mockStories(i).stories;
  const s = own.find((x) => x.n === n)!;
  return {
    at,
    text: s.summary || s.headline,
    sources: [
      {
        issueId: i.id,
        publication: i.publication,
        ...(own.length > 1 ? { story: { n, headline: s.headline } } : {}),
      },
    ],
  };
}

/**
 * Two followed stories to try the screens with: one a newer issue moved an hour ago (one new
 * point), and one quiet for over 30 days.
 */
function seedFollows() {
  if (follows.size) return;
  const storied = issues
    .filter((i) => !i.promo && mockStories(i).stories.length)
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  const [first, later, old] = [storied[0], storied[storied.length - 1], storied[1]];
  if (!first || !later || !old) return;
  const iso = (ms: number) => new Date(ms).toISOString();
  const moved: StoredFollow = {
    eventId: storyRef(first.id, 1),
    issueId: first.id,
    n: 1,
    headline: mockStories(first).stories[0]!.headline,
    publication: first.publication,
    followedAt: first.receivedAt,
    seenAt: iso(now - 2 * HOUR),
    movedAt: later.receivedAt,
    points: [
      { ...storyPoint(first, 1), current: true },
      { ...storyPoint(later, 1), added: iso(now - HOUR) },
    ],
    checked: [],
  };
  const quiet: StoredFollow = {
    eventId: storyRef(old.id, 1),
    issueId: old.id,
    n: 1,
    headline: mockStories(old).stories[0]!.headline,
    publication: old.publication,
    followedAt: iso(now - 45 * 24 * HOUR),
    seenAt: iso(now - 35 * 24 * HOUR),
    movedAt: iso(now - 35 * 24 * HOUR),
    points: [
      { ...storyPoint(old, 1, iso(now - 45 * 24 * HOUR)), current: true },
      { ...storyPoint(old, 1, iso(now - 35 * 24 * HOUR)), added: iso(now - 35 * 24 * HOUR) },
    ],
    checked: [],
  };
  for (const f of [moved, quiet]) follows.set(f.eventId, f);
}

/** Predictions in mock mode (#24): open, due and settled ones, seeded on first read. */
/**
 * The audit's numbers (#151), one newsletter for each reason worth showing: [publication, issues,
 * promos, opened, useful, not useful, stories, repeats, carried first by, only here]. Must Read and
 * muted come from the senders as they are now, so muting from the page moves a card.
 */
const AUDIT: [string, number, number, number, number, number, number, number, string?, number?][] =
  [
    ["Fortune 500 Digest", 14, 3, 1, 0, 0, 20, 9, "Business Insider", 2],
    ["TLDR Dev", 20, 0, 6, 0, 0, 40, 30, "TLDR", 3],
    ["Pirate Wires Daily", 8, 0, 4, 0, 3, 10, 2, "The Verge", 4],
    ["The Ken", 9, 0, 7, 2, 0, 15, 1, "Inc42", 11],
    ["System Design Newsletter", 11, 3, 0, 0, 0, 17, 0, undefined, 17],
    ["Stratechery", 6, 0, 5, 3, 0, 12, 2, "Platformer", 7],
    ["The Verge", 18, 1, 5, 0, 0, 30, 6, "Platformer", 9],
    ["Exponential View", 2, 0, 1, 0, 0, 4, 0, undefined, 4],
  ];
const AUDIT_DAYS_SO_FAR = 19;

/**
 * The tune-up's corrections (#159): [publication, stories, on Learning, moved, to Learning, to News,
 * unsure, promos, pulled back], and the rules they propose: [publication, shelf, fixes, moves].
 * A proposal goes once its newsletter has a setting or is put off with Not now.
 */
const TUNEUP: [string, number, number, number, number, number, number, number, number][] = [
  ["ByteByteGo", 62, 56, 4, 4, 0, 1, 0, 0],
  ["TLDR Dev", 382, 133, 5, 3, 1, 2, 0, 0],
  ["The Juggernaut", 40, 0, 3, 0, 3, 0, 0, 0],
  ["Fortune 500 Digest", 31, 1, 0, 0, 0, 0, 3, 2],
];
const TUNEUP_RULES: [string, Shelf, number, number][] = [
  ["ByteByteGo", "learning", 4, 2],
  ["The Juggernaut", "news", 3, 0],
];
const tuneupPutOff = new Set<string>();

const predictions = new Map<string, Prediction>();

function seedPredictions() {
  if (predictions.size) return;
  const at = (ms: number) => new Date(ms).toISOString();
  const day = (ms: number) => at(ms).slice(0, 10);
  const DAY = 24 * HOUR;
  const by = (publication: string) =>
    issues.find((i) => i.publication === publication) ?? issues[0]!;
  const evidence = (publication: string) => {
    const i = by(publication);
    const s = mockStories(i).stories[0];
    return {
      issueId: i.id,
      n: 1,
      publication: i.publication,
      headline: s?.headline ?? i.subject,
      receivedAt: i.receivedAt,
    };
  };
  const base = (publication: string, over: Partial<Prediction>): Prediction => {
    const i = by(publication);
    return {
      id: `${i.id}.1`,
      issueId: i.id,
      n: 1,
      senderId: i.senderId,
      publication: i.publication,
      saidAt: i.receivedAt,
      text: "",
      who: i.publication,
      own: false,
      kind: "forecast",
      quote: "",
      by: "2027",
      due: day(now + 300 * DAY),
      status: "open",
      ...over,
    };
  };
  for (const p of [
    base("Fortune 500 Digest", {
      text: "Nscale's shares will trade above their IPO price by the end of the year.",
      who: "Fortune 500 Digest",
      own: true,
      quote: "we expect Nscale to trade above its IPO price by year end",
      by: "2026-12",
      due: day(now + 60 * DAY),
    }),
    base("TLDR Dev", {
      text: "Google will make Gemini 4 Argon the default model in Workspace by March.",
      who: "Google",
      kind: "promise",
      quote: "Argon becomes the default across Workspace by March",
      by: "2027-03",
      due: day(now - 2 * DAY),
    }),
    base("WSJ What's News", {
      text: "The Fed will raise interest rates by a quarter point at its next meeting.",
      who: "Interest-rate futures market",
      quote: "futures put the odds of a quarter-point rise at 70%",
      by: "2026-09",
      due: day(now - 40 * DAY),
      status: "right",
      why: "The Fed raised rates by a quarter point at its September meeting, four stories show.",
      evidence: [evidence("Fortune 500 Digest"), evidence("WSJ What's News")],
      settledAt: at(now - 3 * DAY),
    }),
    base("The Ken", {
      text: "HDFC Bank will pass its state-owned peer in market value by October.",
      who: "The Ken",
      own: true,
      quote: "HDFC Bank will be worth more than SBI by October",
      by: "2026-10",
      due: day(now - 10 * DAY),
      status: "wrong",
      why: "SBI was still the larger of the two at the end of October, one story shows.",
      evidence: [evidence("Business Insider")],
      settledAt: at(now - 2 * DAY),
    }),
    base("TLDR AI", {
      text: "OpenAI will open booking agents to free users before the end of the quarter.",
      who: "OpenAI",
      kind: "promise",
      quote: "free users get booking agents before the quarter is out",
      by: "2026-Q3",
      due: day(now - 30 * DAY),
      status: "unclear",
      why: "Nothing in your newsletters since has mentioned it.",
      evidence: [],
      settledAt: at(now - 1 * DAY),
    }),
  ]) {
    predictions.set(p.id, p);
  }
}

export class MockLibraryApi implements LibraryApi {
  async listIssues(opts: ListIssuesOptions): Promise<IssueListResponse> {
    await delay();
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const must = mustSet();
    const picked = opts.senders?.length ? new Set(opts.senders) : undefined;
    // Saved (#43) is its own queue, newest saved first: saved issues leave Unread, and hide no one.
    const saved = opts.view === "saved";
    const matching = issues
      .filter(
        (i) =>
          statesFor[opts.view].includes(i.state) &&
          (saved ? i.savedAt !== undefined : opts.view !== "unread" || i.savedAt === undefined) &&
          (picked
            ? picked.has(i.senderId)
            : opts.view === "archived" || saved || !muted.has(i.senderId)) &&
          (!opts.shelf || (i.shelf ?? "news") === opts.shelf) &&
          (!opts.topics?.length || (i.topic !== undefined && opts.topics.includes(i.topic))),
      )
      .sort((a, b) =>
        saved ? b.savedAt!.localeCompare(a.savedAt!) : b.receivedAt.localeCompare(a.receivedAt),
      );
    // Unread lists Must Read newsletters first, like the API.
    const all =
      opts.view === "unread" && !picked
        ? [
            ...matching.filter((i) => must.has(i.senderId)),
            ...matching.filter((i) => !must.has(i.senderId)),
          ]
        : matching;
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const limit = opts.limit ?? 30;
    const page = all.slice(start, start + limit).map((i) => withStar(strip(i)));
    return { items: page, cursor: start + limit < all.length ? String(start + limit) : undefined };
  }
  /**
   * A stand-in for Ask (#21): the mock's stories that hold the question's words, best first, as
   * one paragraph each, after a pause like the real two calls.
   */
  async ask(q: string): Promise<AskResponse> {
    await delay(2500);
    const terms = queryTerms(q);
    const listed = issues.filter((i) => !i.promo);
    const stories = listed.flatMap((i) =>
      mockStories(i).stories.map((s) => ({ i, s, digest: mockStories(i).stories.length > 1 })),
    );
    const docs = stories.map(({ i, s }) => ({
      ...storyDoc({ ...s, id: i.id }, i.publication),
      issueId: `${i.id}#${s.n}`,
    }));
    const hits = rankByWords(terms, docs).slice(0, 3);
    const base = {
      q,
      searches: [q.replace(/[?.!]+$/, "")],
      stories: hits.length,
      ms: 2500,
      cents: 0.6,
    };
    if (!hits.length)
      return { ...base, paragraphs: [], none: "Nothing in your newsletters matches this." };
    return {
      ...base,
      paragraphs: hits.map((h) => {
        const { i, s, digest } = stories.find((x) => `${x.i.id}#${x.s.n}` === h.issueId)!;
        return {
          text: `A stand-in from mock mode: ${i.publication} says ${s.headline.charAt(0).toLowerCase()}${s.headline.slice(1)}. ${s.summary}`,
          sources: [
            {
              issueId: i.id,
              publication: i.publication,
              ...(digest ? { story: { n: s.n, headline: s.headline } } : {}),
            },
          ],
        };
      }),
    };
  }
  async listLearning(opts: ListLearningOptions): Promise<LearningListResponse> {
    await delay();
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const picked = opts.senders?.length ? new Set(opts.senders) : undefined;
    const shows = (s: IssueStory) =>
      opts.view === "unread"
        ? s.state === undefined
        : opts.view === "archived"
          ? s.state === "archived"
          : s.state !== "archived";
    const all: LearningItem[] = issues
      .filter(
        (i) =>
          (picked ? picked.has(i.senderId) : opts.view === "archived" || !muted.has(i.senderId)) &&
          (!opts.topics?.length || (i.topic !== undefined && opts.topics.includes(i.topic))),
      )
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .flatMap((i) =>
        mockStories(i)
          .stories.filter((s) => s.shelf === "learning" && shows(s))
          .map((story) => ({ issue: withStar(strip(i)), story })),
      );
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const limit = opts.limit ?? 30;
    return {
      items: all.slice(start, start + limit),
      cursor: start + limit < all.length ? String(start + limit) : undefined,
    };
  }
  async story(id: string, n: number): Promise<StoryPageResponse> {
    await delay(250);
    const i = find(id);
    const { stories } = mockStories(i);
    const story = stories.find((s) => s.n === n);
    if (!story) throw new Error("story not found");
    const event = sharedEvent(i, story.headline);
    const also = issues
      .filter((x) => event && x.senderId !== i.senderId && !x.promo)
      .flatMap((x) =>
        mockStories(x)
          .stories.filter((s) => sharedEvent(x, s.headline) === event)
          .slice(0, 1)
          .map((s) => ({
            issueId: x.id,
            n: s.n,
            publication: x.publication,
            headline: s.headline,
            receivedAt: x.receivedAt,
          })),
      )
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const passage = storyPassage(mockText(i), stories, n);
    return {
      issue: withStar(strip(i)),
      story,
      of: stories.length,
      ...(passage ? { passage } : {}),
      ...(also.length ? { also } : {}),
    };
  }
  async setStory(id: string, n: number, patch: StoryPatch): Promise<IssueStory> {
    await delay(80);
    const i = find(id);
    const story = mockStories(i).stories.find((s) => s.n === n);
    if (!story) throw new Error("story not found");
    const mark = { ...storyMarks.get(`${id}#${n}`) };
    if (patch.shelf) mark.shelf = patch.shelf;
    if (patch.state === "unread") delete mark.state;
    else if (patch.state) mark.state = patch.state;
    // Archiving takes a story off Saved, like an issue (#248).
    if (mark.state === "archived" && patch.saved) {
      throw new Error("archived stories cannot be saved");
    }
    if (mark.state === "archived" || patch.saved === false) delete mark.savedAt;
    else if (patch.saved) mark.savedAt ??= new Date().toISOString();
    if (patch.rating !== undefined) {
      const s = senders.find((x) => x.senderId === i.senderId)!;
      if (mark.rating === 1) s.up--;
      if (mark.rating === -1) s.down--;
      if (patch.rating === 1) s.up++;
      if (patch.rating === -1) s.down++;
      if (patch.rating) mark.rating = patch.rating;
      else delete mark.rating;
    }
    storyMarks.set(`${id}#${n}`, mark);
    if (patch.shelf) deriveShelf(i);
    return mockStories(i).stories.find((s) => s.n === n)!;
  }
  async savedStories(): Promise<LearningListResponse> {
    await delay();
    return { items: mockSavedStories() };
  }
  async getIssue(id: string): Promise<IssueDetailResponse> {
    await delay();
    const i = find(id);
    const position = mockPlace?.issueId === id ? mockPlace.position : 0;
    return {
      ...withStar(strip(i)),
      html: i.html,
      fromAddr: "hello@example.test",
      unsubscribeUrl: "https://example.test/unsubscribe",
      ...(position > 0 && position < 1 ? { position } : {}),
      highlights: issueHighlights(id),
    };
  }
  async highlights(opts: { limit?: number; before?: string } = {}): Promise<HighlightsResponse> {
    await delay();
    const all = [...highlights.values()]
      .filter((h) => !opts.before || h.createdAt < opts.before)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const page = all.slice(0, opts.limit ?? 50);
    return {
      items: page.map((h) => ({ ...h, issue: withStar(strip(find(h.issueId))) })),
      ...(all.length > page.length ? { next: page[page.length - 1]!.createdAt } : {}),
    };
  }
  async addHighlight(issueId: string, quote: HighlightQuote, note?: string): Promise<Highlight> {
    await delay(120);
    find(issueId);
    const q = cleanQuote(quote);
    if (!q.exact || q.exact.length > HIGHLIGHT_MAX) throw new Error("passage too long or empty");
    const kept = issueHighlights(issueId).find((h) => sameQuote(h, q));
    if (kept) return kept;
    const at = Date.now();
    const n = note === undefined ? undefined : cleanNote(note);
    const h: Highlight = {
      id: `${issueId}.${newHighlightKey(at)}`,
      issueId,
      ...q,
      ...(n ? { note: n } : {}),
      createdAt: new Date(at).toISOString(),
    };
    highlights.set(h.id, h);
    return h;
  }
  async setHighlightNote(id: string, note: string | null): Promise<Highlight> {
    await delay(80);
    const h = highlights.get(id);
    if (!h) throw new Error("highlight not found");
    const { note: _old, ...rest } = h;
    const n = note === null ? undefined : cleanNote(note);
    const next: Highlight = {
      ...rest,
      ...(n ? { note: n } : {}),
      updatedAt: new Date().toISOString(),
    };
    highlights.set(id, next);
    return next;
  }
  async deleteHighlight(id: string): Promise<void> {
    await delay(80);
    highlights.delete(id);
  }
  async setState(id: string, state: ReaderState) {
    await delay(80);
    const i = find(id);
    i.state = state;
    // Archiving takes an issue off the Saved list (#43).
    if (state === "archived") delete i.savedAt;
    return strip(i);
  }
  async setSaved(id: string, saved: boolean) {
    await delay(80);
    const i = find(id);
    if (saved && i.state === "archived") throw new Error("archived issues cannot be saved");
    if (!saved) delete i.savedAt;
    else i.savedAt ??= new Date().toISOString();
    return strip(i);
  }
  async setShelf(id: string, shelf: Shelf) {
    await delay(80);
    const i = find(id);
    // Moving an issue moves its stories (#81).
    for (const s of mockStories(i).stories) {
      storyMarks.set(`${id}#${s.n}`, { ...storyMarks.get(`${id}#${s.n}`), shelf });
    }
    i.shelf = shelf;
    return strip(i);
  }
  async listTopics(): Promise<TopicListResponse> {
    await delay();
    return { topics };
  }
  async settings(): Promise<SettingsAnswer> {
    await delay();
    return { ...structuredClone(mockSettings), onboarded: mockOnboarded };
  }
  async deleteAccount(): Promise<{ deleting: true }> {
    await delay();
    throw new Error("The mock keeps its one library.");
  }
  async exportData(): Promise<ReaderExport> {
    await delay();
    const { limits: _limits, ...settings } = mockSettings;
    return {
      about: EXPORT_ABOUT,
      exportedAt: new Date().toISOString(),
      settings,
      newsletters: [],
      issues: issues.map((i) => ({
        id: i.id,
        publication: i.publication,
        subject: i.subject,
        receivedAt: i.receivedAt,
        state: i.state,
      })),
      stories: [...storyMarks].flatMap(([ref, { rating, savedAt }]) => {
        const [issueId = "", n] = ref.split("#");
        const s = mockStories(find(issueId)).stories.find((x) => x.n === Number(n));
        return s && (rating || savedAt)
          ? [{ issueId, n: s.n, headline: s.headline, rating, savedAt }]
          : [];
      }),
      highlights: [...highlights.values()],
      predictions: [],
      following: [],
      history: [],
      usage: [],
    };
  }
  async saveSettings(patch: Partial<ReaderSettings>): Promise<SettingsAnswer> {
    await delay();
    mockSettings = { ...mockSettings, ...structuredClone(patch) };
    mockOnboarded = true;
    return { ...structuredClone(mockSettings), onboarded: true };
  }
  async unreadCounts(): Promise<UnreadCountsResponse> {
    await delay();
    const tally = new Map<string, UnreadCount>();
    for (const i of issues.filter((x) => x.state === "unread" && x.savedAt === undefined)) {
      const key = `${i.senderId}|${i.shelf ?? ""}|${i.topic ?? ""}`;
      const t = tally.get(key);
      if (t) t.n++;
      else tally.set(key, { senderId: i.senderId, shelf: i.shelf, topic: i.topic, n: 1 });
    }
    const learning = new Map<string, UnreadCount>();
    for (const i of issues) {
      for (const s of mockStories(i).stories) {
        if (s.shelf !== "learning" || s.state !== undefined) continue;
        const key = `${i.senderId}|${i.topic ?? ""}`;
        const t = learning.get(key);
        if (t) t.n++;
        else learning.set(key, { senderId: i.senderId, shelf: "learning", topic: i.topic, n: 1 });
      }
    }
    return {
      counts: [...tally.values()],
      saved: issues.filter((i) => i.savedAt).length,
      savedStories: mockSavedStories().length,
      learning: [...learning.values()],
    };
  }
  async related(id: string): Promise<RelatedResponse> {
    await delay();
    // A stand-in for the API's nearest neighbours: other issues on the same topic.
    const me = issues.find((i) => i.id === id);
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const own = me ? mockStories(me).stories : [];
    if (me && own.length > 1) {
      // A digest: each story's relatives are other issues' stories sharing a word with it.
      const words = (t: string) => new Set(queryTerms(t).filter((w) => w.length >= 4));
      const theirs = issues
        .filter((i) => i.id !== id && !i.promo && !muted.has(i.senderId))
        .flatMap((i) => {
          const st = mockStories(i).stories;
          return st.map((s) => ({ i, s, digest: st.length > 1, words: words(s.headline) }));
        });
      const stories = own.flatMap((s) => {
        const mine = words(s.headline);
        const seen = new Set<string>();
        const near = theirs
          .filter((t) => [...t.words].some((w) => mine.has(w)) && !seen.has(t.i.id))
          .filter((t) => seen.add(t.i.id))
          .slice(0, 3)
          .map((t) => ({
            ...strip(t.i),
            similarity: 0.5,
            ...(t.digest ? { story: { n: t.s.n, headline: t.s.headline } } : {}),
          }));
        const before = (i: IssueListItem) => i.receivedAt < me.receivedAt;
        return near.length
          ? [
              {
                n: s.n,
                headline: s.headline,
                earlier: near.filter(before),
                since: near.filter((i) => !before(i)),
              },
            ]
          : [];
      });
      return { earlier: [], since: [], stories };
    }
    const near = issues
      .filter(
        (i) =>
          me?.topic && i.id !== id && i.topic === me.topic && !i.promo && !muted.has(i.senderId),
      )
      .map((i) => ({ ...strip(i), similarity: 0.3 }));
    const side = (before: boolean) =>
      near.filter((i) => i.receivedAt < me!.receivedAt === before).slice(0, 3);
    return { earlier: side(true), since: side(false) };
  }

  async stories(id: string): Promise<IssueStoriesResponse> {
    await delay(250);
    return mockStories(find(id));
  }

  async timeline(id: string, n: number): Promise<TimelineResponse> {
    await delay();
    const timeline = timelines.get(`${id}#${n}`);
    return timeline ? { timeline } : {};
  }

  /** A stand-in for Claude's timeline (#19): the story's related stories, one point each. */
  async writeTimeline(id: string, n: number): Promise<TimelineResponse> {
    const started = Date.now();
    const me = find(id);
    const own = mockStories(me).stories;
    const story = own.find((s) => s.n === n);
    if (!story) throw new Error("issue has no such story");
    const related = await this.related(id);
    const near = own.length > 1 ? related.stories?.find((s) => s.n === n) : related;
    const others = near ? [...near.earlier, ...near.since] : [];
    await delay(2600);
    if (!others.length)
      return { none: "Nothing close in your newsletters from the last four weeks." };
    const points: TimelinePoint[] = [
      ...others.map((i) => ({
        at: i.receivedAt,
        text: `${(i.story?.headline ?? i.summary ?? i.subject).replace(/\.$/, "")}.`,
        sources: [
          { issueId: i.id, publication: i.publication, ...(i.story ? { story: i.story } : {}) },
        ],
      })),
      {
        at: me.receivedAt,
        text: `${story.headline}.`,
        sources: [
          {
            issueId: id,
            publication: me.publication,
            ...(own.length > 1 ? { story: { n, headline: story.headline } } : {}),
          },
        ],
        current: true as const,
      },
    ].sort((a, b) => a.at.localeCompare(b.at));
    const timeline: Timeline = {
      gist: "A stand-in from mock mode: the story's related stories, one point each, oldest first.",
      points,
      at: new Date().toISOString(),
      stories: points.length,
      ms: Date.now() - started,
      cents: 0.4,
    };
    timelines.set(`${id}#${n}`, timeline);
    return { timeline };
  }

  async following(): Promise<FollowingResponse> {
    await delay();
    seedFollows();
    const at = Date.now();
    const items = [...follows.values()].map((f) => followView(f, at)).sort(followOrder);
    return { items, unseen: items.reduce((sum, f) => sum + f.unseen, 0) };
  }

  /** Follows the story's event, starting from its mock timeline or the story itself. */
  async follow(id: string, n: number): Promise<Follow> {
    await delay(300);
    seedFollows();
    const me = find(id);
    const story = mockStories(me).stories.find((s) => s.n === n);
    if (!story) throw new Error("issue has no such story");
    const eventId = storyRef(id, n);
    const at = new Date().toISOString();
    const kept = follows.get(eventId) ?? {
      eventId,
      issueId: id,
      n,
      headline: story.headline,
      publication: me.publication,
      followedAt: at,
      seenAt: at,
      points: timelines.get(`${id}#${n}`)?.points ?? [{ ...storyPoint(me, n), current: true }],
      checked: [],
    };
    follows.set(eventId, kept);
    return followView(kept, Date.now());
  }

  async unfollow(id: string, n: number): Promise<void> {
    await delay(200);
    for (const [k, f] of follows) {
      if (k === storyRef(id, n) || (f.issueId === id && f.n === n)) follows.delete(k);
    }
  }

  async seenFollowing(): Promise<void> {
    await delay(100);
    const at = new Date().toISOString();
    for (const f of follows.values()) f.seenAt = at;
  }

  async predictions(view: PredictionView): Promise<PredictionsResponse> {
    await delay();
    seedPredictions();
    const today = readerDay(Date.now(), readerZone());
    const all = [...predictions.values()];
    const open = all.filter((p) => p.status === "open");
    const items =
      view === "open"
        ? open.sort((a, b) => a.due.localeCompare(b.due))
        : all
            .filter((p) => p.status !== "open")
            .sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? ""));
    return { items, due: open.filter((p) => p.due <= today).length };
  }

  async setVerdict(
    id: string,
    verdict: Exclude<PredictionStatus, "open"> | null,
  ): Promise<Prediction> {
    await delay(120);
    const p = predictions.get(id);
    if (!p) throw new Error("no such prediction");
    const { setBy: _s, why: _w, evidence: _e, settledAt: _a, ...rest } = p;
    const next: Prediction = verdict
      ? { ...p, status: verdict, setBy: "reader", settledAt: new Date().toISOString() }
      : { ...rest, status: "open" };
    predictions.set(id, next);
    return next;
  }

  async audit(): Promise<AuditResponse> {
    await delay(250);
    const cards = AUDIT.flatMap(
      ([publication, n, promos, opened, useful, notUseful, stories, repeats, by, only = 0]) => {
        const s = senders.find((x) => x.publication === publication);
        if (!s) return [];
        const first = by ? senders.find((x) => x.publication === by) : undefined;
        const onlyHeadlines = issues
          .filter((i) => i.senderId === s.senderId)
          .flatMap((i) =>
            mockStories(i).stories.map((st) => ({ issueId: i.id, n: st.n, headline: st.headline })),
          )
          .slice(0, Math.min(3, only));
        const card: AuditCard = {
          senderId: s.senderId,
          publication,
          muted: s.muted,
          mustRead: s.mustRead,
          ...(s.unsubscribeUrl ? { unsubscribeUrl: s.unsubscribeUrl } : {}),
          issues: n,
          promos,
          opened,
          useful,
          notUseful,
          stories,
          repeats,
          ...(first && repeats
            ? {
                firstBy: {
                  senderId: first.senderId,
                  publication: first.publication,
                  stories: Math.ceil(repeats / 2),
                },
              }
            : {}),
          only,
          onlyHeadlines,
          verdict: "new",
          reason: "few",
        };
        return [{ ...card, ...suggest(card) }];
      },
    );
    return {
      from: new Date(now - AUDIT_DAYS_SO_FAR * 24 * HOUR).toISOString(),
      to: new Date().toISOString(),
      days: AUDIT_DAYS_SO_FAR,
      cards: cards.sort(byVerdict),
    };
  }

  async tuneup(): Promise<TuneupResponse> {
    await delay(250);
    const by = (publication: string) => senders.find((x) => x.publication === publication);
    const headlines = (senderId: string) =>
      issues
        .filter((i) => i.senderId === senderId)
        .flatMap((i) =>
          mockStories(i).stories.map((st) => ({ issueId: i.id, n: st.n, headline: st.headline })),
        );
    const proposals = TUNEUP_RULES.flatMap(([publication, shelf, fixes, moves]) => {
      const s = by(publication);
      const id = s && `${s.senderId}.${shelf}`;
      if (!s || !id || s.shelf || tuneupPutOff.has(id)) return [];
      const all = headlines(s.senderId);
      const p: TuneupProposal = {
        id,
        senderId: s.senderId,
        publication,
        shelf,
        fixes,
        moves,
        stories: TUNEUP.find((t) => t[0] === publication)![1],
        onShelf: TUNEUP.find((t) => t[0] === publication)![1] - moves,
        fixed: all.slice(0, Math.min(3, fixes)),
        wouldMove: all.slice(3, 3 + Math.min(3, moves)),
      };
      return [p];
    });
    const newsletters = TUNEUP.flatMap(
      ([publication, stories, learning, moved, toLearning, toNews, unsure, promos, pulledBack]) => {
        const s = by(publication);
        if (!s) return [];
        const n: TuneupNewsletter = {
          senderId: s.senderId,
          publication,
          ...(s.shelf ? { shelf: s.shelf } : {}),
          stories,
          learning: s.shelf === "learning" ? stories : s.shelf === "news" ? 0 : learning,
          moved,
          toLearning,
          toNews,
          unsure,
          promos,
          pulledBack,
        };
        return [n];
      },
    );
    const sum = (k: keyof TuneupResponse["totals"]) => newsletters.reduce((t, n) => t + n[k], 0);
    return {
      proposals,
      dismissed: tuneupPutOff.size,
      newsletters,
      totals: {
        stories: 2713,
        moved: sum("moved"),
        toLearning: sum("toLearning"),
        toNews: sum("toNews"),
        unsure: sum("unsure"),
        promos: sum("promos"),
        pulledBack: sum("pulledBack"),
      },
    };
  }

  async dismissTuneup(id: string): Promise<TuneupResponse> {
    tuneupPutOff.add(id);
    return this.tuneup();
  }

  async source(id: string, n: number): Promise<SourceResponse> {
    await delay();
    const key = `${id}#${n}`;
    const run = checksRunning.get(key);
    const ran = run ? Date.now() - Date.parse(run.since) : 0;
    if (run && ran < MOCK_CHECK_MS) {
      // A page read every 1.5 seconds, along the path the check keeps.
      const path = run.check.path ?? [];
      const done = Math.min(path.length, Math.floor(ran / 1500));
      return {
        running: {
          since: run.since,
          pages: path.slice(0, done),
          ...(done < path.length ? { reading: path[done]!.url } : {}),
        },
      };
    }
    if (run) {
      checksRunning.delete(key);
      checksKept.set(key, { ...run.check, ms: Date.now() - Date.parse(run.since) });
    }
    const check = checksKept.get(key);
    return check ? { check } : {};
  }

  /**
   * A stand-in for the source check (#23), which runs in the background for a few seconds: a
   * digest's story has a link to a news report, the hunt (#128) follows it to a wire story that
   * cannot be read and then to the company's own post, and the check finds one claim that holds
   * and one the newsletter took further; a story with no link has nothing.
   */
  async checkSource(id: string, n: number): Promise<SourceResponse> {
    const story = mockStories(find(id)).stories.find((s) => s.n === n);
    if (!story) throw new Error("issue has no such story");
    await delay(300);
    if (!story.link) return { none: "This story has no source link to check." };
    const key = `${id}#${n}`;
    const running = checksRunning.get(key);
    if (running) return { running: { since: running.since } };
    const since = new Date().toISOString();
    const post = "https://example.test/company/blog/announcement";
    const check: SourceCheck = {
      url: post,
      original: true,
      path: [
        { url: story.link },
        {
          url: "https://wire.example.test/story",
          why: "the wire report",
          failed: "the page answered 403",
        },
        { url: post, why: "the company's post", what: "the company's own announcement" },
      ],
      verdict: "mixed",
      claims: [
        {
          claim: `${story.headline}.`,
          source: "The page says the same, in its first paragraph.",
          quote: `${story.headline.toLowerCase()}, the company said`,
          verdict: "holds",
        },
        {
          claim: "It is the biggest change of the year.",
          source: "The page calls it one of several changes this quarter.",
          verdict: "further",
        },
      ],
      note: "A stand-in from mock mode: the story links to a report of the company's own post.",
      at: since,
      ms: 0,
      cents: 1.4,
    };
    checksRunning.set(key, { since, check });
    return { running: { since } };
  }

  async takes(id: string, n: number): Promise<TakesResponse> {
    await delay();
    const takes = takesKept.get(`${id}#${n}`);
    return takes ? { takes } : {};
  }

  /**
   * A stand-in for Claude's takes (#17): the story's related stories from other newsletters, the
   * first half "Just the facts", the rest "Reads more into it".
   */
  async writeTakes(id: string, n: number): Promise<TakesResponse> {
    const started = Date.now();
    const me = find(id);
    const own = mockStories(me).stories;
    const story = own.find((s) => s.n === n);
    if (!story) throw new Error("issue has no such story");
    const related = await this.related(id);
    const near = own.length > 1 ? related.stories?.find((s) => s.n === n) : related;
    const others = (near ? [...near.earlier, ...near.since] : []).filter(
      (i, k, all) =>
        i.publication !== me.publication &&
        all.findIndex((x) => x.publication === i.publication) === k,
    );
    await delay(2200);
    if (!others.length) return { none: `Only ${me.publication} carried this in your newsletters.` };
    const take = (i: (typeof others)[number]) => ({
      text: `${i.publication} leads with ${(i.story?.headline ?? i.subject).replace(/\.$/, "").toLowerCase()}.`,
      source: { issueId: i.id, publication: i.publication, ...(i.story ? { story: i.story } : {}) },
    });
    const half = Math.ceil(others.length / 2);
    const takes: Takes = {
      gist: "A stand-in from mock mode: the story's related stories, split into two groups.",
      groups: [
        {
          label: "Just the facts",
          takes: [
            {
              text: `${me.publication} reports ${story.headline.toLowerCase()}.`,
              source: {
                issueId: id,
                publication: me.publication,
                ...(own.length > 1 ? { story: { n, headline: story.headline } } : {}),
              },
              current: true as const,
            },
            ...others.slice(0, half).map(take),
          ],
        },
        ...(others.length > half
          ? [{ label: "Reads more into it", takes: others.slice(half).map(take) }]
          : []),
      ],
      at: new Date().toISOString(),
      newsletters: others.length + 1,
      ms: Date.now() - started,
      cents: 0.8,
    };
    takesKept.set(`${id}#${n}`, takes);
    return { takes };
  }

  /**
   * Search (#53) by the API's word rules over the mock issues and their stories. The mock has no
   * embeddings, so a stand-in for search by meaning: other issues on the topic of the best match.
   */
  async search(q: string, sort: SearchSort): Promise<SearchResponse> {
    await delay(200);
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const listed = issues.filter((i) => !i.promo && !muted.has(i.senderId));
    const stories = new Map(listed.map((i) => [i.id, mockStories(i).stories]));
    const docs = listed.flatMap((i) => [
      issueDoc(i),
      ...stories.get(i.id)!.map((s) => storyDoc({ ...s, id: i.id }, i.publication)),
    ]);
    const terms = queryTerms(q);
    const byWords = rankByWords(terms, docs).filter((m) => !m.partial);
    const found = new Set(byWords.map((m) => m.issueId));
    const topic = listed.find((i) => i.id === byWords[0]?.issueId)?.topic;
    const near = listed.filter((i) => topic && i.topic === topic && !found.has(i.id)).slice(0, 3);
    const hit = (id: string, match: SearchHit["match"], story?: number): SearchHit => {
      const i = find(id);
      const all = stories.get(id) ?? [];
      const headline = all.length > 1 ? all.find((s) => s.n === story)?.headline : undefined;
      return {
        ...withStar(strip(i)),
        match,
        ...(headline ? { story: { n: story!, headline } } : {}),
      };
    };
    const newest = (a: SearchHit, b: SearchHit) => b.receivedAt.localeCompare(a.receivedAt);
    const words = byWords.map((m) => hit(m.issueId, "words", m.story));
    const meaning = near.map((i) => hit(i.id, "meaning", 1));
    if (sort === "newest") {
      words.sort(newest);
      meaning.sort(newest);
    }
    return { q, terms, items: [...words, ...meaning], byMeaning: true };
  }

  async summary(): Promise<SummaryResponse> {
    await delay();
    // A stand-in for the API's ranking: Must Read and AI topics lift, freshness decays.
    const must = mustSet();
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const news = issues.filter(
      (i) =>
        i.state === "unread" &&
        i.savedAt === undefined &&
        (i.shelf ?? "news") === "news" &&
        !muted.has(i.senderId),
    );
    const scored = news.map((i) => {
      const fresh = 0.5 ** ((now - Date.parse(i.receivedAt)) / HOUR / 48);
      const sender = must.has(i.senderId) ? 0.75 : 0.5;
      const topic = i.topic?.startsWith("AI") ? 0.8 : 0.5;
      const up = senders.find((x) => x.senderId === i.senderId)?.up ?? 0;
      const reason =
        up > 0
          ? `You found this newsletter useful ${up === 1 ? "once" : up === 2 ? "twice" : `${up} times`}`
          : sender > 0.5
            ? "From a Must Read newsletter"
            : topic > 0.5
              ? "Close to your interest in AI"
              : fresh > 0.9
                ? "Just in"
                : "Trying a newsletter you haven't rated yet";
      return { i, score: 0.4 * sender + 0.4 * topic + 0.2 * fresh, reason };
    });
    scored.sort((a, b) => b.score - a.score);
    return {
      items: scored.slice(0, 20).map((s) => ({ ...withStar(strip(s.i)), scoreReason: s.reason })),
      candidates: news.length,
      digest: (mockDigest ??= scored.slice(0, 5).map((s) => s.i.id)),
      digestAt: (mockDigestAt ??= new Date().toISOString()),
      digestStats: digestStats(),
      narrative: mockNarrative(scored.map((s) => s.i)),
    };
  }
  /** The API's own layout (#244), over the mock's stories. */
  async front(): Promise<FrontResponse> {
    await delay(250);
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const all = issues
      .filter((i) => !i.promo && !muted.has(i.senderId))
      .flatMap((i) =>
        mockStories(i).stories.map((story) => ({ issue: withStar(strip(i)), story })),
      );
    const byRef = new Map(all.map((s) => [frontRef({ issueId: s.issue.id, n: s.story.n }), s]));
    const day = readerDay(now, readerZone());
    const layout = frontLayout({
      stories: all.map(({ issue, story }) => ({
        issueId: issue.id,
        n: story.n,
        senderId: issue.senderId,
        receivedAt: issue.receivedAt,
        shelf: story.shelf ?? "news",
        topic: story.topic,
        eventId: sharedEvent(issue, story.headline),
        state: story.state ?? "unread",
        issueOpen: issue.state === "unread" && issue.savedAt === undefined,
        vector: mockVector(story.topic),
      })),
      topics: topics.map((t) => t.name),
      senders: new Map(senders.map((s) => [s.senderId, s])),
      interests: MOCK_INTERESTS,
      rated: [],
      now,
      // One day's draw for every day, so the mock's page always leads with a story others carried.
      day: "mock-154",
      five: mockFive,
    });
    mockFive ??= layout.five.map((p) => p.ref);
    const show = (p: FrontPick): FrontStory => ({
      ...byRef.get(p.ref)!,
      topic: p.topic,
      reason: p.reason,
      ...(p.also.length
        ? {
            also: p.also.map((ref) => {
              const { issue, story } = byRef.get(ref)!;
              return {
                issueId: issue.id,
                n: story.n,
                publication: issue.publication,
                headline: story.headline,
                receivedAt: issue.receivedAt,
              };
            }),
          }
        : {}),
    });
    const five = layout.five.map(show);
    return {
      day,
      five,
      sections: layout.sections.map((s) => ({ ...s, stories: s.stories.map(show) })),
      learning: layout.learning.map(show),
      candidates: layout.candidates,
      narrative: mockNarrative(five.map((f) => f.issue)),
    };
  }
  async history(day?: string): Promise<HistoryResponse> {
    await delay();
    return mockHistory(day ?? readerDay(now, readerZone()));
  }
  async rate(id: string, value: Rating | 0) {
    await delay(80);
    const i = find(id);
    const s = senders.find((x) => x.senderId === i.senderId)!;
    if (i.rating === 1) s.up--;
    if (i.rating === -1) s.down--;
    i.rating = value === 0 ? undefined : value;
    i.ratedAt = value === 0 ? undefined : new Date().toISOString();
    if (value === 1) s.up++;
    if (value === -1) s.down++;
    return strip(i);
  }
  async logOpen(id: string) {
    const at = new Date().toISOString();
    const kept = mockPlace?.issueId === id ? mockPlace.position : 0;
    mockPlace = { issueId: id, position: kept < 1 ? kept : 0, since: at, at };
  }
  /** The mock's history is a stand-in (see mockHistory), so a peek leaves it as it is. */
  async logPeek(id: string) {
    find(id);
    await delay(20);
  }
  async nowReading(): Promise<NowReadingResponse> {
    await delay();
    return mockNowReading();
  }
  async savePosition(id: string, position: number) {
    const at = new Date().toISOString();
    if (mockPlace?.issueId === id) Object.assign(mockPlace, { position, at });
    else if (position < 1) mockPlace = { issueId: id, position, since: at, at };
  }
  async listSenders(): Promise<SenderListResponse> {
    await delay();
    return { items: [...senders].sort((a, b) => a.publication.localeCompare(b.publication)) };
  }
  async getSender(senderId: string): Promise<SenderDetailResponse> {
    await delay();
    const s = senders.find((x) => x.senderId === senderId);
    if (!s) throw new Error("sender not found");
    seedPredictions();
    const record = trackRecord([...predictions.values()], senderId);
    return {
      ...s,
      ...(record ? { record } : {}),
      addresses: [s.senderKey],
      issues: issues
        .filter((i) => i.senderId === senderId)
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .map(strip),
    };
  }
  async updateSender(senderId: string, patch: SenderPatch) {
    await delay(80);
    const s = senders.find((x) => x.senderId === senderId)!;
    const { shelf, ...flags } = patch;
    Object.assign(s, flags);
    if (shelf) {
      s.shelf = shelf;
      for (const i of issues) if (i.senderId === senderId) i.shelf = shelf;
    } else if (shelf === null) {
      delete s.shelf;
    }
    return { ...s };
  }
  async refreshNow() {
    await delay(400);
  }
  async status(): Promise<StatusResponse> {
    await delay();
    // A reader's own status, as the API answers it: no mail in yet, so no check (#224).
    if (!mockOperator) return { stage: "mock", operator: false, digestStats: digestStats() };
    return {
      stage: "mock",
      operator: true,
      digestStats: digestStats(),
      lastRunAt: new Date(now - 40 * 60_000).toISOString(),
      lastRunStats: {
        query: "mock",
        listed: 12,
        alreadyStored: 10,
        newsletters: 2,
        filtered: 0,
        errors: 0,
        errorSamples: [],
        durationMs: 1800,
      },
      lastError: null,
      lastStories: {
        checked: 2,
        storied: 2,
        stories: 14,
        linked: 3,
        deferred: 0,
        errors: 0,
        errorSamples: [],
        inputTokens: 9100,
        outputTokens: 1650,
        embedTokens: 900,
        durationMs: 21_000,
      },
      lastShelves: {
        checked: 14,
        shelved: 14,
        learning: 3,
        unsure: 1,
        deferred: 0,
        errors: 0,
        errorSamples: [],
        inputTokens: 8600,
        durationMs: 4_000,
      },
    };
  }
}
