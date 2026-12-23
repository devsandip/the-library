import { useEffect, useRef } from "preact/hooks";
import { useLocation } from "preact-iso";
import type { FrontResponse, FrontStory, Narrative } from "@library/core/types";
import { Byline, headlineSize, Story } from "../components/front-story.js";
import { ContinuePill } from "../components/now-reading.js";
import { Empty, Failed, PullToRefresh, Skeleton } from "../components/ui.js";
import { dateShort } from "../format.js";
import { seen, topicsOn, topicStories, useFront } from "../front.js";
import { useLibrary } from "../library.js";
import { clickInPlace, goBack, previousPath, stepTo, useScrollMemory } from "../nav.js";
import {
  browseHref,
  DEFAULT_BROWSE,
  frontHref,
  slug,
  statusHref,
  storyHref,
  todayHref,
} from "../paths.js";

/** On Today itself a section shows its best four; its topic's chip shows them all. */
const IN_SECTION = 4;

const hrefOf = ({ issue, story }: FrontStory) => storyHref(issue.id, story.n);
const learningHref = () => browseHref({ ...DEFAULT_BROWSE, kind: "learning" });

/**
 * All, then the topics with a story today, in a row that scrolls sideways. The first topic is a
 * step from All, so Back returns to it at its place; moving between topics replaces that step.
 */
function Chips({ topics, topic }: { topics: string[]; topic?: string }) {
  const { route } = useLocation();
  const row = useRef<HTMLElement>(null);
  // The open topic is brought into view, sideways only: the page itself does not move.
  useEffect(() => {
    const nav = row.current;
    const on = nav?.querySelector<HTMLElement>("[aria-current]");
    if (!nav || !on) return;
    const left = on.offsetLeft - nav.offsetLeft;
    if (left < nav.scrollLeft || left + on.offsetWidth > nav.scrollLeft + nav.clientWidth) {
      nav.scrollLeft = left - 16;
    }
  }, [topic, topics.length]);

  const open = (to?: string) => {
    if (to === topic) return scrollTo(0, 0);
    if (!to && previousPath() === frontHref()) return goBack(route, frontHref());
    if (topic === undefined) route(frontHref(to));
    else stepTo(route, frontHref(to));
  };
  const chip = (label: string, to?: string) => (
    <a
      key={label}
      class={`chip${to === topic ? " on" : ""}`}
      href={frontHref(to)}
      aria-current={to === topic ? "page" : undefined}
      onClick={(e) => clickInPlace(e, () => open(to))}
    >
      {label}
    </a>
  );
  return (
    <nav class="pfront-chips" aria-label="Topics" ref={row}>
      {chip("All")}
      {topics.map((t) => chip(t, slug(t)))}
    </nav>
  );
}

function Lead({ f }: { f: FrontStory }) {
  return (
    <article class={`front-story front-lead${seen(f) ? " seen" : ""}`}>
      {f.topic && <p class="front-kicker">{f.topic}</p>}
      <h2 class={`front-h${headlineSize(f.story.headline)}`}>
        <a class="front-link" href={hrefOf(f)}>
          {f.story.headline}
        </a>
      </h2>
      <p class="front-sum">{f.story.summary}</p>
      <Byline f={f} />
    </article>
  );
}

/** Stories one under another, the first `summaries` of them with a line or two on what they say. */
function List({
  stories,
  summaries,
  as,
}: {
  stories: FrontStory[];
  summaries: number;
  as?: "h2" | "h3";
}) {
  return (
    <div class="pfront-list">
      {stories.map((f, k) => (
        <Story
          key={`${f.issue.id}#${f.story.n}`}
          f={f}
          href={hrefOf(f)}
          as={as}
          summary={k < summaries}
        />
      ))}
    </div>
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
    <section class="pfront-section" aria-label={title}>
      <h2 class="front-section-title">{href ? <a href={href}>{title}</a> : title}</h2>
      <List stories={stories} summaries={1} />
    </section>
  );
}

/** The day in brief (#18): its first thread here, all of them a tap away. */
function Brief({ n }: { n: Narrative }) {
  const [first, ...others] = n.threads;
  if (!first) return null;
  return (
    <section class="pfront-section pfront-brief" aria-label="The day in brief">
      <h2 class="front-section-title">The day in brief</h2>
      <p>
        <strong>{first.title}</strong> {first.text}
      </p>
      <a class="btn line sm" href={todayHref("brief")}>
        {others.length ? `Read the brief: ${others.length} more` : "Read the brief"}
      </a>
    </section>
  );
}

function All({ page }: { page: FrontResponse }) {
  const [lead, ...others] = page.five;
  return (
    <>
      {lead && (
        <section class="pfront-five" aria-label="Today's five">
          <span class="ybox" aria-hidden="true" />
          <Lead f={lead} />
          <List stories={others} summaries={1} />
        </section>
      )}
      {page.narrative && <Brief n={page.narrative} />}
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
          href={learningHref()}
          stories={page.learning.slice(0, IN_SECTION)}
        />
      )}
    </>
  );
}

function Topic({ page, topic, name }: { page: FrontResponse; topic: string; name?: string }) {
  const { news, learning } = topicStories(page, topic);
  return (
    <div class="pfront-topic">
      <h2 class="sr-only">{name ?? "No such topic"}</h2>
      {news.length > 0 && <List stories={news} summaries={news.length} as="h3" />}
      {learning.length > 0 && <Section title="Learning" stories={learning} />}
      {!news.length && !learning.length && (
        <p class="empty-text">Nothing unread on this in the last few days.</p>
      )}
      {name && (
        <a class="btn line sm" href={browseHref({ ...DEFAULT_BROWSE, topics: [topic] })}>
          Every newsletter on {name}
        </a>
      )}
    </div>
  );
}

/** Keyed by topic, so each keeps its own place in the page. */
function View({ page, topic, name }: { page: FrontResponse; topic?: string; name?: string }) {
  useScrollMemory(true);
  if (topic) return <Topic page={page} topic={topic} name={name} />;
  if (page.five.length || page.sections.length || page.learning.length) return <All page={page} />;
  return (
    <Empty title="No new stories.">
      <p class="empty-text">
        Stories show here once a newsletter has been read and split into them.{" "}
        <a href={browseHref(DEFAULT_BROWSE)}>See the newsletters</a> or{" "}
        <a href={statusHref()}>check the mail</a>.
      </p>
    </Empty>
  );
}

/**
 * The iPhone's Today in the Stories design (#246): one page that scrolls. The topics as chips,
 * today's five in the yellow box with one lead, the day in brief, then a section per topic and
 * Learning. The same stories as the Mac's front page, in the same order.
 */
export function PhoneFront({ topic }: { topic?: string }) {
  const front = useFront();
  const { topics } = useLibrary();
  const page = front.status === "ok" ? front.data : undefined;
  const order = (topics.data?.topics ?? []).map((t) => t.name);
  const on = page ? topicsOn(page, order) : [];
  const name = topic && [...on, ...order].find((t) => slug(t) === topic);
  // The open topic keeps its chip even when its last story has gone.
  const row = name && !on.includes(name) ? [...on, name] : on;
  return (
    <section class="front pfront">
      <PullToRefresh />
      <header class="screen-head pfront-head">
        <h1 class="screen-title">Today</h1>
        <p class="pfront-date">{dateShort()}</p>
        <ContinuePill />
      </header>
      {row.length > 0 && <Chips topics={row} topic={topic} />}
      {front.status === "loading" && <Skeleton rows={5} />}
      {front.status === "error" && <Failed message={front.error} retry={front.reload} />}
      {page && <View key={topic ?? ""} page={page} topic={topic} name={name} />}
    </section>
  );
}
