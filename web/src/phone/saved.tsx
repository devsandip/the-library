import { useApp } from "../context.js";
import { savedCount } from "../data.js";
import { useDesign } from "../design.js";
import { useLibrary } from "../library.js";
import { useIssueList } from "../list.js";
import { useScrollMemory } from "../nav.js";
import { useSavedStories } from "../learning.js";
import { issueHref, savedHref, storyHref } from "../paths.js";
import { ContinuePill } from "../components/now-reading.js";
import { Row } from "../components/row.js";
import { StoryRow } from "../components/story-row.js";
import { Empty, Failed, LoadMore, Skeleton } from "../components/ui.js";

/**
 * Saved (#43): the read-later queue, newest saved first, read or not. Saving takes an issue out
 * of Unread; archiving takes it off Saved. A row taken off stays, faded, until the view changes.
 * Stories saved on their own (#248) come first, when there are any.
 */
export function Saved() {
  const { api } = useApp();
  const { counts } = useLibrary();
  const design = useDesign();
  const list = useIssueList(savedHref(), (cursor) => api.listIssues({ view: "saved", cursor }));
  const stories = useSavedStories();
  useScrollMemory(list.status === "ok" && stories.status !== "loading");
  const total = savedCount(counts.data);
  const some = stories.items.length > 0;

  return (
    <section class="saved">
      <header class="screen-head">
        <h1 class="screen-title">Saved</h1>
        <ContinuePill />
      </header>
      <p class="screen-sub label">
        {total === undefined ? "To read later" : `${total} saved`} · newest saved first
      </p>
      {list.status === "loading" && <Skeleton />}
      {list.status === "error" && <Failed message={list.error!} retry={list.reload} />}
      {list.status === "ok" && !list.items.length && stories.status === "ok" && !some && (
        <Empty title="Nothing saved.">
          <p class="empty-text">
            {design === "stories"
              ? "Save on a story, or on a newsletter, keeps it here."
              : "Later on a card, or Save in the reader, keeps an issue here."}
          </p>
        </Empty>
      )}
      {stories.status === "error" && <Failed message={stories.error!} retry={stories.reload} />}
      {some && (
        <>
          <h2 class="saved-head">Stories</h2>
          <ul class="rows">
            {stories.items.map((r) => (
              <StoryRow
                key={r.id}
                row={r}
                href={storyHref(r.issue.id, r.story.n)}
                dim={stories.kept.has(r.id) || r.story.savedAt === undefined}
              />
            ))}
          </ul>
          <LoadMore has={stories.hasMore} loading={stories.loadingMore} onMore={stories.loadMore} />
          {list.items.length > 0 && <h2 class="saved-head">Newsletters</h2>}
        </>
      )}
      <ul class="rows">
        {list.items.map((i) => (
          <Row
            key={i.id}
            issue={i}
            href={issueHref(i.id)}
            savedTag={false}
            onChange={list.patch}
            dim={list.kept.has(i.id) || i.savedAt === undefined}
          />
        ))}
      </ul>
      <LoadMore has={list.hasMore} loading={list.loadingMore} onMore={list.loadMore} />
    </section>
  );
}
