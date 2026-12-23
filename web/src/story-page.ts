/**
 * One story on its own page (#247), as both devices show it: the story and its newsletter's own
 * words about it, who else covered it, what is related, and where to go from here. What the front
 * page already has shows at once. Being read here marks the story read and leaves its newsletter
 * as it was.
 */
import { useEffect, useRef } from "preact/hooks";
import type {
  AlsoStory,
  IssueListItem,
  IssueStory,
  RelatedItem,
  StoryPageResponse,
} from "@library/core/types";
import { useApp } from "./context.js";
import { storyRelated, useRelated } from "./data.js";
import { onFront, placeOf, useKeptFront } from "./front.js";
import { useAsync, type Async } from "./hooks.js";
import { changed, useStoryActions, type StoryActions } from "./learning.js";

/** Kept open this long, a story counts as reading its newsletter in History, like a peek (#56). */
const READ_MS = 2000;
/** Related stories shown at most. */
const RELATED = 5;

export interface StoryView {
  issue: IssueListItem;
  story: IssueStory;
  also: AlsoStory[];
  /** Why it is where it is on the front page, when it is on it. */
  reason?: string;
  /** What only the page's own request knows; undefined until it answers. */
  rest?: Pick<StoryPageResponse, "of" | "passage">;
}

export function useStoryPage(id: string, n: number) {
  const { api } = useApp();
  const front = useKeptFront();
  /** The API has answered: until then the page may be the one kept from an earlier visit. */
  const fresh = useRef(false);
  const page = useAsync(
    () => api.story(id, n).then((p) => ((fresh.current = true), p)),
    [id, n],
    `story:${id}#${n}`,
  );
  const related = useRelated(id);
  const actions: StoryActions = useStoryActions((sid, sn, change) => {
    if (sid === id && sn === n) page.set((p) => ({ ...p, story: changed(p.story, change) }));
  });

  // Judged on the API's answer: a kept page may not know the story was archived since.
  const data = page.data;
  const marked = useRef(false);
  useEffect(() => {
    if (!data || !fresh.current || marked.current) return;
    marked.current = true;
    actions.read(id, data.story);
  }, [data]);
  useEffect(() => {
    const timer = setTimeout(() => void api.logPeek(id).catch(() => undefined), READ_MS);
    return () => clearTimeout(timer);
  }, [id, n]);

  const known = onFront(front, id, n);
  const view: StoryView | undefined = data
    ? {
        issue: data.issue,
        story: data.story,
        also: data.also ?? [],
        reason: known?.reason,
        rest: { of: data.of, passage: data.passage },
      }
    : known && {
        issue: known.issue,
        story: known.story,
        also: known.also ?? [],
        reason: known.reason,
      };

  return {
    view,
    error: page.status === "error" ? page.error : undefined,
    retry: page.reload,
    actions,
    place: front && placeOf(front, id, n),
    five: front?.five.length ?? 0,
    related: relatedTo(related, view, n),
  };
}

/** A story's relatives, newest first, without those already under Also covered by. */
function relatedTo(
  related: Async<Parameters<typeof storyRelated>[0]>,
  view: StoryView | undefined,
  n: number,
): Async<RelatedItem[]> {
  if (related.status === "error") return related;
  if (related.status === "loading" || !view?.rest) return { status: "loading" };
  const { earlier, since } = storyRelated(related.data, n, view.rest.of > 1);
  return { status: "ok", data: closest([...earlier, ...since], view.also) };
}

export function closest(items: RelatedItem[], also: AlsoStory[]): RelatedItem[] {
  const covered = new Set(also.map((a) => a.issueId));
  return items
    .filter((i) => !covered.has(i.id))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
    .slice(0, RELATED);
}
