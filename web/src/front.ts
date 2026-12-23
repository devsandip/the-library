import { useCallback, useEffect, useState } from "preact/hooks";
import { isSeen } from "@library/core/front";
import type { FrontResponse, FrontStory, IssueListItem, IssueStory } from "@library/core/types";
import { useApp } from "./context.js";
import type { Async } from "./hooks.js";
import { useOnRefresh } from "./library.js";
import { cameBack } from "./nav.js";
import { slug } from "./paths.js";
import { today } from "./zone.js";

/** Coming back to the app after this long asks for a new page. */
const STALE_MS = 30 * 60_000;

/** The front page as last shown, for as long as the app is open. */
let kept: { page: FrontResponse; at: number } | undefined;
let asks = 0;
const views = new Set<(page: FrontResponse) => void>();

function keep(page: FrontResponse, at: number) {
  kept = { page, at };
  for (const view of views) view(page);
}

/** Every story on the page, changed by `f`. */
function mapStories(page: FrontResponse, f: (s: FrontStory) => FrontStory): FrontResponse {
  return {
    ...page,
    five: page.five.map(f),
    sections: page.sections.map((s) => ({ ...s, stories: s.stories.map(f) })),
    learning: page.learning.map(f),
  };
}

/** The page after an issue changed: each of its stories carries the issue's new state. */
export const withIssue = (page: FrontResponse, id: string, change: Partial<IssueListItem>) =>
  mapStories(page, (s) => (s.issue.id === id ? { ...s, issue: { ...s.issue, ...change } } : s));

/** The page after one story changed. */
export const withStory = (
  page: FrontResponse,
  id: string,
  n: number,
  change: Partial<IssueStory>,
) =>
  mapStories(page, (s) =>
    s.issue.id === id && s.story.n === n ? { ...s, story: { ...s.story, ...change } } : s,
  );

/** An issue was opened, saved or archived here: the kept page follows, and nothing moves on it. */
export function frontIssue(id: string, change: Partial<IssueListItem>) {
  changePage((page) => withIssue(page, id, change));
}

export function frontStory(id: string, n: number, change: Partial<IssueStory>) {
  changePage((page) => withStory(page, id, n, change));
}

function changePage(f: (page: FrontResponse) => FrontResponse) {
  if (!kept) return;
  // A page asked for before this change would come back without it, so that answer is dropped.
  asks++;
  keep(f(kept.page), kept.at);
}

/** Read or put away since the page was laid out: it stays in its place, marked read. */
export const seen = ({ issue, story }: FrontStory) =>
  isSeen({
    state: story.state ?? "unread",
    shelf: story.shelf ?? issue.shelf ?? "news",
    issueOpen: issue.state === "unread" && issue.savedAt === undefined,
  });

const everyStory = (page: FrontResponse) => [
  ...page.five,
  ...page.sections.flatMap((s) => s.stories),
  ...page.learning,
];

const same = (id: string, n: number) => (s: FrontStory) => s.issue.id === id && s.story.n === n;

/** A story as the page on screen has it, so its own page (#247) opens with it at once. */
export const onFront = (page: FrontResponse | undefined, id: string, n: number) =>
  page && everyStory(page).find(same(id, n));

/**
 * Where a story stands on the page, for going from one to the next: its number among today's
 * five, the story before it, and the next one not read yet. A story that is not on the page is
 * followed by the page's first unread one.
 */
export function placeOf(page: FrontResponse, id: string, n: number) {
  const all = everyStory(page);
  const at = all.findIndex(same(id, n));
  return {
    ...(at !== -1 && at < page.five.length ? { five: at + 1 } : {}),
    previous: at > 0 ? all[at - 1] : undefined,
    next: all.slice(at + 1).find((s) => !seen(s)),
  };
}

/** The topics with a story on the page, in the reader's order. */
export function topicsOn(page: FrontResponse, order: string[]): string[] {
  const on = new Set(everyStory(page).flatMap((s) => (s.topic ? [s.topic] : [])));
  return [...order.filter((t) => on.has(t)), ...[...on].filter((t) => !order.includes(t))];
}

/** One topic's stories, by its slug: the News, with any of the five first, then the Learning. */
export function topicStories(page: FrontResponse, topic: string) {
  const mine = (s: FrontStory) => s.topic !== undefined && slug(s.topic) === topic;
  return {
    news: [...page.five, ...page.sections.flatMap((s) => s.stories)].filter(mine),
    learning: page.learning.filter(mine),
  };
}

/**
 * The front page (#244). Back shows it as it was left, with what was read since marked; any other
 * way in shows the last one at once and lays it out again behind it. So stories never move under
 * a reader who is going through them.
 */
export function useFront(): Async<FrontResponse> & { reload: () => void } {
  const { api } = useApp();
  const [state, setState] = useState<Async<FrontResponse>>(() =>
    kept ? { status: "ok", data: kept.page } : { status: "loading" },
  );

  const reload = useCallback(() => {
    const ask = ++asks;
    api.front().then(
      (page) => ask === asks && keep(page, Date.now()),
      // A page already on screen is better than an error in its place.
      (err: Error) =>
        setState((s) => (s.status === "ok" ? s : { status: "error", error: err.message })),
    );
  }, [api]);

  useEffect(() => {
    const view = (page: FrontResponse) => setState({ status: "ok", data: page });
    views.add(view);
    if (!kept || !cameBack() || kept.page.day !== today()) reload();
    const onShow = () => {
      if (document.visibilityState !== "visible") return;
      if (!kept || Date.now() - kept.at > STALE_MS) reload();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      views.delete(view);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [reload]);
  useOnRefresh(reload);

  return { ...state, reload };
}

/**
 * The front page as it stands, for a story's own page: never laid out again from there, so Back
 * finds it as it was left. Asked for only when a link led straight to the story.
 */
export function useKeptFront(): FrontResponse | undefined {
  const { api } = useApp();
  const [page, setPage] = useState(kept?.page);
  useEffect(() => {
    const view = (p: FrontResponse) => setPage(p);
    views.add(view);
    if (!kept) {
      const ask = ++asks;
      api.front().then(
        (p) => ask === asks && keep(p, Date.now()),
        // The story's page stands without it.
        () => undefined,
      );
    }
    return () => void views.delete(view);
  }, [api]);
  return page;
}
