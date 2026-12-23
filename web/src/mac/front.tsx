import type { FrontResponse, FrontStory, Narrative } from "@library/core/types";
import { Byline, headlineSize, moreOnThis } from "../components/front-story.js";
import { Empty, Failed, Skeleton } from "../components/ui.js";
import { age, narrativeLine } from "../format.js";
import { seen, topicsOn, topicStories, useFront } from "../front.js";
import { useLibrary } from "../library.js";
import { useScrollMemory } from "../nav.js";
import { DEFAULT_QUEUE, frontHref, queueHref, slug, statusHref } from "../paths.js";

/** On the front page itself a section shows its best four; its topic's page shows them all. */
const IN_SECTION = 4;

/** Where a story opens: its newsletter at that story, on its own shelf. */
const storyHref = ({ issue, story }: FrontStory) =>
  queueHref(
    (story.shelf ?? issue.shelf) === "learning" ? "learning" : "news",
    undefined,
    issue.id,
    story.n,
  );

/** A story: its headline opens it, and so does a click anywhere on it. */
function Story({
  f,
  as: Heading = "h3",
  summary = false,
  class: cls = "",
}: {
  f: FrontStory;
  as?: "h2" | "h3";
  summary?: boolean;
  class?: string;
}) {
  return (
    <article class={`front-story${cls ? ` ${cls}` : ""}${seen(f) ? " seen" : ""}`}>
      <Heading class="front-h">
        <a class="front-link" href={storyHref(f)} data-story>
          {f.story.headline}
        </a>
      </Heading>
      {summary && f.story.summary && <p class="front-sum">{f.story.summary}</p>}
      <Byline f={f} />
    </article>
  );
}

/** The best story of the day, with what the other newsletters called it. */
function Lead({ f }: { f: FrontStory }) {
  const also = f.also ?? [];
  return (
    <article class={`front-story front-lead${seen(f) ? " seen" : ""}`}>
      {f.topic && <p class="front-kicker">{f.topic}</p>}
      <h1 class={`front-h${headlineSize(f.story.headline)}`}>
        <a class="front-link" href={storyHref(f)} data-story>
          {f.story.headline}
        </a>
      </h1>
      <p class="front-sum">{f.story.summary}</p>
      <Byline f={f} long also={false} />
      {also.length > 0 && (
        <div class="front-also">
          <h2>{moreOnThis(also.length)}</h2>
          {also.slice(0, 3).map((a) => (
            <p key={a.issueId}>
              <a href={queueHref("news", undefined, a.issueId, a.n)}>{a.headline}</a>{" "}
              <span class="front-by">
                {a.publication} · {age(a.receivedAt)}
              </span>
            </p>
          ))}
        </div>
      )}
    </article>
  );
}

/** The day in brief (#18), beside the five. */
function Brief({ n }: { n: Narrative }) {
  return (
    <aside class="front-brief" aria-label="The day in brief">
      <h2 class="front-section-title" title={narrativeLine(n)}>
        The day in brief
      </h2>
      <div class="front-threads">
        {n.threads.map((t) => (
          <article key={t.title}>
            <h3>{t.title}</h3>
            <p>{t.text}</p>
            <p class="front-by">
              {t.sources.map((s, k) => (
                <span key={s.issueId}>
                  {k > 0 && ", "}
                  <a href={queueHref("news", undefined, s.issueId)}>{s.publication}</a>
                </span>
              ))}
            </p>
          </article>
        ))}
      </div>
    </aside>
  );
}

function Section({
  title,
  href,
  stories,
}: {
  title: string;
  href?: string;
  stories: FrontStory[];
}) {
  return (
    <section class="front-section" aria-label={title}>
      <h2 class="front-section-title">{href ? <a href={href}>{title}</a> : title}</h2>
      <div class={`front-grid of-${Math.min(stories.length, IN_SECTION)}`}>
        {stories.map((f, k) => (
          <Story key={`${f.issue.id}#${f.story.n}`} f={f} summary={k === 0} />
        ))}
      </div>
    </section>
  );
}

function Today({ page }: { page: FrontResponse }) {
  const [lead, ...others] = page.five;
  // The lead's column is as tall as the others': what other newsletters said, or a second story.
  const second = !lead?.also?.length && others.length === 4 ? others[0] : undefined;
  const rest = second ? others.slice(1) : others;
  return (
    <>
      <div class={`front-top${page.narrative ? "" : " no-brief"}`}>
        {lead && (
          <section class="front-five" aria-label="Today's five">
            <span class="ybox" aria-hidden="true" />
            <div class="front-main">
              <Lead f={lead} />
              {second && <Story f={second} as="h2" summary class="front-second" />}
            </div>
            {rest.length > 0 && (
              <div class="front-side">
                {rest.map((f) => (
                  <Story key={`${f.issue.id}#${f.story.n}`} f={f} as="h2" summary />
                ))}
              </div>
            )}
          </section>
        )}
        {page.narrative && <Brief n={page.narrative} />}
      </div>
      {page.sections.map((s) => (
        <Section
          key={s.topic ?? ""}
          title={s.topic ?? "More stories"}
          href={s.topic && frontHref(slug(s.topic))}
          // Stories without a topic have no page of their own, so all of them show here.
          stories={s.topic ? s.stories.slice(0, IN_SECTION) : s.stories}
        />
      ))}
      {page.learning.length > 0 && (
        <Section
          title="Learning"
          href={queueHref("learning")}
          stories={page.learning.slice(0, IN_SECTION)}
        />
      )}
    </>
  );
}

function TopicPage({ page, topic, name }: { page: FrontResponse; topic: string; name?: string }) {
  const { news, learning } = topicStories(page, topic);
  const list = (stories: FrontStory[]) => (
    <div class="front-grid of-topic">
      {stories.map((f) => (
        <Story key={`${f.issue.id}#${f.story.n}`} f={f} as="h2" summary />
      ))}
    </div>
  );
  return (
    <div class="front-topic">
      <h1 class="front-topic-title">{name ?? "No such topic"}</h1>
      {news.length > 0 && list(news)}
      {learning.length > 0 && (
        <section class="front-section" aria-label="Learning">
          <h2 class="front-section-title">Learning</h2>
          {list(learning)}
        </section>
      )}
      {!news.length && !learning.length && (
        <p class="empty-text">
          Nothing unread on this in the last few days. <a href={frontHref()}>Back to today</a>
        </p>
      )}
      {name && (
        <a
          class="btn line sm front-more"
          href={queueHref("news", { ...DEFAULT_QUEUE, topics: [topic] })}
        >
          Every newsletter on {name}
        </a>
      )}
    </div>
  );
}

function View({ page, topic, order }: { page: FrontResponse; topic?: string; order: string[] }) {
  useScrollMemory(true);
  const on = topicsOn(page, order);
  const name = topic && [...on, ...order].find((t) => slug(t) === topic);
  // The open topic keeps its place in the row even when its last story has gone.
  const row = name && !on.includes(name) ? [...on, name] : on;
  const nothing = !page.five.length && !page.sections.length && !page.learning.length;
  return (
    <div class="front">
      {row.length > 0 && (
        <nav class="front-topics" aria-label="Topics">
          <a href={frontHref()} aria-current={topic ? undefined : "page"}>
            Today
          </a>
          {row.map((t) => (
            <a key={t} href={frontHref(slug(t))} aria-current={t === name ? "page" : undefined}>
              {t}
            </a>
          ))}
        </nav>
      )}
      {topic ? (
        <TopicPage page={page} topic={topic} name={name} />
      ) : nothing ? (
        <Empty title="No new stories.">
          <p class="empty-text">
            Stories show here once a newsletter has been read and split into them.{" "}
            <a href={queueHref("news")}>See the newsletters</a> or{" "}
            <a href={statusHref()}>check the mail</a>.
          </p>
        </Empty>
      ) : (
        <Today page={page} />
      )}
    </div>
  );
}

/**
 * The Mac's front page (#245): today's five in the yellow box with one lead, the day in brief
 * beside them, then a section per topic and Learning. The newsletter is the byline.
 */
export function FrontPage({ topic }: { topic?: string }) {
  const front = useFront();
  const { topics } = useLibrary();
  if (front.status === "loading") {
    return (
      <div class="front">
        <Skeleton rows={5} />
      </div>
    );
  }
  if (front.status === "error") {
    return (
      <div class="front">
        <Failed message={front.error} retry={front.reload} />
      </div>
    );
  }
  const order = (topics.data?.topics ?? []).map((t) => t.name);
  return <View key={topic ?? ""} page={front.data} topic={topic} order={order} />;
}
