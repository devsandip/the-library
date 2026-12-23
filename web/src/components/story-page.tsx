import type { ComponentChildren } from "preact";
import type { AlsoStory, FrontStory, RelatedItem } from "@library/core/types";
import type { Async } from "../hooks.js";
import { age, relativeTime } from "../format.js";
import { newsletterHref, slug, storyHref } from "../paths.js";
import type { StoryView } from "../story-page.js";
import { headlineSize } from "./front-story.js";
import { TimelinePanel } from "./timeline.js";

/** The head of a story's page (#247): its topic, headline, newsletter and what it says. */
export function StoryHead({ view }: { view: StoryView }) {
  const { issue, story } = view;
  const topic = story.topic ?? issue.topic;
  const shelf = story.shelf ?? issue.shelf;
  return (
    <header class="sp-head">
      {(topic || shelf === "learning") && (
        <p class="front-kicker">
          {[shelf === "learning" ? "Learning" : undefined, topic].filter(Boolean).join(" · ")}
        </p>
      )}
      <h1 class={`sp-h${headlineSize(story.headline)}`}>{story.headline}</h1>
      <p class="front-by">
        <a class="front-pub" href={newsletterHref(slug(issue.publication))}>
          {issue.publication}
        </a>
        {issue.mustRead && (
          <>
            {" "}
            <span aria-label="Must Read">★</span>
          </>
        )}
        {" · "}
        {relativeTime(issue.receivedAt)}
        {story.state === "archived" && " · Archived"}
        {view.reason && <span class="sp-why">{view.reason}</span>}
      </p>
      {story.summary && <p class="sp-sum">{story.summary}</p>}
    </header>
  );
}

/** The newsletter's own words about the story, or that they could not be picked out. */
export function Passage({ rest, error }: { rest: StoryView["rest"]; error?: ComponentChildren }) {
  return (
    <section class="sp-passage" aria-label="From the newsletter" aria-busy={!rest && !error}>
      <h2>From the newsletter</h2>
      {rest?.passage ? (
        rest.passage.map((p, k) => <p key={k}>{p}</p>)
      ) : rest ? (
        <p class="sp-none">
          This story's part of the newsletter could not be picked out. The full newsletter has it.
        </p>
      ) : (
        (error ?? (
          <span class="sp-lines" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        ))
      )}
    </section>
  );
}

function Line({
  href,
  headline,
  publication,
  at,
}: {
  href: string;
  headline: string;
  publication: string;
  at: string;
}) {
  return (
    <li>
      <a href={href}>
        {headline}
        <span class="front-by">
          <span class="front-pub">{publication}</span> · {age(at)}
        </span>
      </a>
    </li>
  );
}

/** Who else covered it, how it evolved, and what is related: the Mac's rail, the phone's end. */
export function MoreOnIt({
  view,
  n,
  related,
}: {
  view: StoryView;
  n: number;
  related: Async<RelatedItem[]>;
}) {
  const { id } = view.issue;
  const also: AlsoStory[] = view.also;
  return (
    <>
      {also.length > 0 && (
        <section class="sp-more">
          <h2>Also covered by</h2>
          <ul>
            {also.map((a) => (
              <Line
                key={a.issueId}
                href={storyHref(a.issueId, a.n)}
                headline={a.headline}
                publication={a.publication}
                at={a.receivedAt}
              />
            ))}
          </ul>
        </section>
      )}
      <section class="sp-more" aria-label="How this evolved">
        <TimelinePanel id={id} n={n} href={(rid, rn) => storyHref(rid, rn ?? 1)} />
      </section>
      {related.status === "ok" && related.data.length > 0 && (
        <section class="sp-more">
          <h2>Related stories</h2>
          <ul>
            {related.data.map((i) => (
              <Line
                key={`${i.id}#${i.story?.n ?? 1}`}
                href={storyHref(i.id, i.story?.n ?? 1)}
                headline={i.story?.headline ?? i.subject}
                publication={i.publication}
                at={i.receivedAt}
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The next story not read yet, at the foot of the page. */
export function NextStory({ next, onOpen }: { next: FrontStory; onOpen: (e: MouseEvent) => void }) {
  return (
    <footer class="sp-next">
      <a href={storyHref(next.issue.id, next.story.n)} onClick={onOpen}>
        <span class="front-by">Next story</span>
        <span class="sp-next-h">{next.story.headline}</span>
        <span class="front-by">
          <span class="front-pub">{next.issue.publication}</span>
          {next.issue.mustRead && " ★"} · {age(next.issue.receivedAt)}
        </span>
      </a>
    </footer>
  );
}
