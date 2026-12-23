import { useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { ArchiveIcon, FollowIcon, SavedIcon, ThumbIcon } from "../components/icons.js";
import { isWebLink } from "../components/peek.js";
import { MoreOnIt, NextStory, Passage, StoryHead } from "../components/story-page.js";
import { useToast } from "../components/toast.js";
import { Failed, Skeleton } from "../components/ui.js";
import { useFollow } from "../following.js";
import { clickInPlace, goBack, previousPath, stepTo, useScrollMemory } from "../nav.js";
import { frontHref, fromLabel, issueHref, storyHref } from "../paths.js";
import { useStoryPage } from "../story-page.js";

/**
 * A story on its own page on the phone (#247): the way back and where it stands in today's five
 * on top, the story and its newsletter's own words, then what else there is on it, and the
 * story's actions at the bottom.
 */
export function PhoneStory({ id, n }: { id: string; n: number }) {
  const { route } = useLocation();
  const toast = useToast();
  const { view, error, retry, actions, place, five, related } = useStoryPage(id, n);
  const follow = useFollow(id, n);
  const [from] = useState(() => fromLabel(previousPath()));
  useScrollMemory(view !== undefined);

  const back = () => goBack(route, frontHref());
  const archived = view?.story.state === "archived";
  const source = isWebLink(view?.story.link) ? view.story.link : undefined;

  return (
    <article class="front sp psp">
      <div class="top-bar">
        <button type="button" class="back" onClick={back}>
          ‹ {from}
        </button>
        {place?.five && <span class="front-by">{`${place.five} of ${five}`}</span>}
      </div>
      {!view && error && <Failed message={error} retry={retry} />}
      {!view && !error && <Skeleton rows={4} />}
      {view && (
        <>
          <div class="sp-main">
            <StoryHead view={view} />
            <Passage rest={view.rest} error={error && <Failed message={error} retry={retry} />} />
            <div class="sp-row">
              <a class="btn fill" href={issueHref(id, n)}>
                Full newsletter
              </a>
              {source && (
                <a class="btn line" href={source} target="_blank" rel="noopener noreferrer">
                  Source ↗
                </a>
              )}
            </div>
            <MoreOnIt view={view} n={n} related={related} />
          </div>
          {place?.next && (
            <NextStory
              next={place.next}
              onOpen={(e) =>
                clickInPlace(e, () =>
                  stepTo(route, storyHref(place.next!.issue.id, place.next!.story.n)),
                )
              }
            />
          )}
          <div class="action-bar sp-bar" role="toolbar" aria-label="Story actions">
            {([1, -1] as const).map((value) => (
              <button
                key={value}
                type="button"
                class={`act${view.story.rating === value ? ` on ${value === 1 ? "rel" : "irr"}` : ""}`}
                aria-pressed={view.story.rating === value}
                onClick={() => actions.rate(id, view.story, value)}
              >
                <ThumbIcon down={value === -1} />
                {value === 1 ? "Useful" : "Not useful"}
              </button>
            ))}
            <button
              type="button"
              class={`act${view.story.savedAt ? " on" : ""}`}
              aria-pressed={view.story.savedAt !== undefined}
              disabled={archived}
              onClick={() => actions.save(id, view.story)}
            >
              <SavedIcon on={view.story.savedAt !== undefined} />
              {view.story.savedAt ? "Saved" : "Save"}
            </button>
            <button
              type="button"
              class={`act${follow.followed ? " on" : ""}`}
              aria-pressed={follow.followed}
              disabled={!follow.ready || follow.busy}
              onClick={() =>
                follow.toggle().then(
                  (on) =>
                    toast.say(
                      on ? "Following. New steps show in Library › Following" : "Unfollowed",
                    ),
                  (err: Error) => toast.say(err.message),
                )
              }
            >
              <FollowIcon on={follow.followed} />
              {follow.followed ? "Following" : "Follow"}
            </button>
            <button
              type="button"
              class={`act${archived ? " on" : ""}`}
              aria-pressed={archived}
              onClick={() => {
                actions.archive(id, view.story);
                if (!archived) back();
              }}
            >
              <ArchiveIcon />
              {archived ? "Archived" : "Archive"}
            </button>
          </div>
        </>
      )}
    </article>
  );
}
