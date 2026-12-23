import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import type { FrontStory } from "@library/core/types";
import { ThumbIcon } from "../components/icons.js";
import { isWebLink } from "../components/peek.js";
import { MoreOnIt, NextStory, Passage, StoryHead } from "../components/story-page.js";
import { useToast } from "../components/toast.js";
import { Failed, Skeleton } from "../components/ui.js";
import { useFollow } from "../following.js";
import { clickInPlace, goBack, previousPath, stepTo, useScrollMemory } from "../nav.js";
import { frontHref, fromLabel, queueHref, storyHref } from "../paths.js";
import { useStoryPage } from "../story-page.js";
import { useTimeline } from "../timeline.js";
import { usePageKeys } from "./stories.js";

/** What the keys do here, for the status line. */
export const STORY_KEYS = [
  "J/K next, previous",
  "↩ newsletter",
  "O source",
  "Y N useful or not",
  "S save",
  "F follow",
  "L timeline",
  "E archive",
  "Esc back",
];

/**
 * A story on its own page on the Mac (#247): what it says and its newsletter's own words, with
 * who else covered it, its timeline and related stories beside them, and the next story below.
 */
export function StoryPage({ id, n }: { id: string; n: number }) {
  const { route } = useLocation();
  const toast = useToast();
  const { view, error, retry, actions, place, five, related } = useStoryPage(id, n);
  const follow = useFollow(id, n);
  const timeline = useTimeline(id, n);
  const [from] = useState(() => fromLabel(previousPath(), "Front page"));
  useScrollMemory(view !== undefined);

  const back = () => goBack(route, frontHref());
  const step = (to?: FrontStory) => to && stepTo(route, storyHref(to.issue.id, to.story.n));
  const shelf = view?.story.shelf ?? view?.issue.shelf ?? "news";
  const full = queueHref(shelf, undefined, id, n);
  const source = isWebLink(view?.story.link) ? view.story.link : undefined;
  const archived = view?.story.state === "archived";
  const archive = () => {
    if (!view) return;
    actions.archive(id, view.story);
    if (!archived) back();
  };
  const toggleFollow = () => {
    if (!follow.ready || follow.busy) return;
    follow.toggle().then(
      (on) => toast.say(on ? "Following this story" : "Unfollowed this story"),
      (err: Error) => toast.say(err.message),
    );
  };
  usePageKeys({
    j: () => step(place?.next),
    k: () => step(place?.previous),
    Enter: () => route(full),
    o: () => {
      if (source) window.open(source, "_blank", "noopener");
      else toast.say("No source link");
    },
    y: () => view && actions.rate(id, view.story, 1),
    n: () => view && actions.rate(id, view.story, -1),
    s: () => view && actions.save(id, view.story),
    f: toggleFollow,
    l: () => {
      if (timeline.state.status === "idle") timeline.write();
    },
    e: archive,
    Escape: back,
  });

  return (
    <article class="front sp">
      <div class="sp-top">
        <button type="button" class="sp-back" onClick={back}>
          ‹ {from}
        </button>
        {place?.five && (
          <span class="front-by">{`${place.five} of today's ${NAMED[five] ?? five}`}</span>
        )}
      </div>
      {!view && error && <Failed message={error} retry={retry} />}
      {!view && !error && <Skeleton rows={4} />}
      {view && (
        <>
          <div class="sp-cols">
            <div class="sp-main">
              <StoryHead view={view} />
              <Passage rest={view.rest} error={error && <Failed message={error} retry={retry} />} />
              <div class="sp-row">
                <a class="btn fill" href={full}>
                  Open full newsletter
                </a>
                {source && (
                  <a class="btn line" href={source} target="_blank" rel="noopener noreferrer">
                    Go to the source ↗
                  </a>
                )}
              </div>
              <div class="sp-row sp-actions" role="toolbar" aria-label="Story actions">
                {([1, -1] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    class={`btn line${view.story.rating === value ? ` on ${value === 1 ? "rel" : "irr"}` : ""}`}
                    aria-pressed={view.story.rating === value}
                    onClick={() => actions.rate(id, view.story, value)}
                  >
                    <ThumbIcon down={value === -1} size={17} />
                    {value === 1 ? "Useful" : "Not useful"}
                  </button>
                ))}
                <button
                  type="button"
                  class={`btn line${view.story.savedAt ? " on" : ""}`}
                  aria-pressed={view.story.savedAt !== undefined}
                  disabled={archived}
                  onClick={() => actions.save(id, view.story)}
                >
                  {view.story.savedAt ? "Saved ✓" : "Save"}
                </button>
                <button
                  type="button"
                  class={`btn line${follow.followed ? " on" : ""}`}
                  aria-pressed={follow.followed}
                  disabled={!follow.ready || follow.busy}
                  onClick={toggleFollow}
                >
                  {follow.followed ? "Following ✓" : "Follow story"}
                </button>
                <button
                  type="button"
                  class={`btn line${archived ? " on" : ""}`}
                  aria-pressed={archived}
                  onClick={archive}
                >
                  {archived ? "Archived" : "Archive"}
                </button>
              </div>
            </div>
            <aside class="sp-rail" aria-label="More on this story">
              <MoreOnIt view={view} n={n} related={related} />
            </aside>
          </div>
          {place?.next && (
            <NextStory next={place.next} onOpen={(e) => clickInPlace(e, () => step(place.next))} />
          )}
        </>
      )}
    </article>
  );
}

const NAMED: Record<number, string> = { 1: "one", 2: "two", 3: "three", 4: "four", 5: "five" };
