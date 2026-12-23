import { Byline } from "../components/front-story.js";
import { ThumbMark } from "../components/story-row.js";
import { Empty, Failed, LoadMore, Skeleton } from "../components/ui.js";
import { useApp } from "../context.js";
import { age } from "../format.js";
import { useSavedStories, type LearningRow } from "../learning.js";
import { useIssueList } from "../list.js";
import { useScrollMemory } from "../nav.js";
import { queueHref, savedHref, storyHref } from "../paths.js";

/** What the keys do here, for the status line. */
export const SAVED_KEYS = ["J/K saved", "↩ open"];

function SavedStory({ row, gone }: { row: LearningRow; gone: boolean }) {
  const { issue, story } = row;
  return (
    <article class={`front-story${gone ? " seen" : ""}`}>
      <h3 class="front-h">
        <a class="front-link" href={storyHref(issue.id, story.n)} data-story>
          {story.headline}
        </a>
      </h3>
      {story.summary && <p class="front-sum">{story.summary}</p>}
      <Byline f={row} read={false}>
        <ThumbMark rating={story.rating} />
        {gone && " · Taken off"}
      </Byline>
    </article>
  );
}

/**
 * Saved on the Mac in the Stories design (#248): the stories saved on their own, and beside them
 * the newsletters saved whole, each newest saved first. A story opens on its page, a newsletter in
 * the console.
 */
export function SavedPage() {
  const { api } = useApp();
  const stories = useSavedStories();
  const issues = useIssueList(savedHref(), (cursor) => api.listIssues({ view: "saved", cursor }));
  const ready = stories.status !== "loading" && issues.status !== "loading";
  useScrollMemory(ready);
  const none =
    stories.status === "ok" &&
    issues.status === "ok" &&
    !stories.items.length &&
    !issues.items.length;
  return (
    <div class="front">
      <div class="front-topic">
        <h1 class="front-topic-title">Saved</h1>
        {!ready && <Skeleton rows={4} />}
        {ready && none && (
          <Empty title="Nothing saved.">
            <p class="empty-text">Save on a story, or on a newsletter, keeps it here.</p>
          </Empty>
        )}
        {ready && !none && (
          <div class="saved-cols">
            <section aria-label="Saved stories">
              <h2 class="front-section-title">Stories</h2>
              {stories.status === "error" && (
                <Failed message={stories.error!} retry={stories.reload} />
              )}
              {stories.status === "ok" && !stories.items.length && (
                <p class="empty-text">No stories yet. Save on a story keeps it here.</p>
              )}
              {stories.items.map((r) => (
                <SavedStory
                  key={r.id}
                  row={r}
                  gone={stories.kept.has(r.id) || r.story.savedAt === undefined}
                />
              ))}
              <LoadMore
                has={stories.hasMore}
                loading={stories.loadingMore}
                onMore={stories.loadMore}
              />
            </section>
            <section aria-label="Saved newsletters">
              <h2 class="front-section-title">Newsletters</h2>
              {issues.status === "error" && (
                <Failed message={issues.error!} retry={issues.reload} />
              )}
              {issues.status === "ok" && !issues.items.length && (
                <p class="empty-text">No newsletters saved.</p>
              )}
              {issues.items.map((i) => (
                <article
                  key={i.id}
                  class={`front-story${issues.kept.has(i.id) || !i.savedAt ? " seen" : ""}`}
                >
                  <h3 class="front-h">
                    <a class="front-link" href={queueHref("saved", undefined, i.id)} data-story>
                      {i.subject}
                    </a>
                  </h3>
                  <p class="front-by">
                    <span class="front-pub">{i.publication}</span>
                    {i.mustRead && " ★"} · {age(i.receivedAt)} · {i.readMinutes} min
                  </p>
                </article>
              ))}
              <LoadMore
                has={issues.hasMore}
                loading={issues.loadingMore}
                onMore={issues.loadMore}
              />
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
