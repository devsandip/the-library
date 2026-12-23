import type { ComponentChildren } from "preact";
import type { FrontStory } from "@library/core/types";
import { age, relativeTime } from "../format.js";
import { seen } from "../front.js";

/** "Platformer ★ · 2h · also in The Batch · Read": the newsletter is the byline (#245). */
export function Byline({
  f,
  long = false,
  also = true,
  read = true,
  children,
}: {
  f: FrontStory;
  /** "2h ago" for the lead; "2h" elsewhere. */
  long?: boolean;
  also?: boolean;
  /** Say when it has been read: not on Saved, where most have been. */
  read?: boolean;
  children?: ComponentChildren;
}) {
  const others = also ? (f.also ?? []).map((a) => a.publication) : [];
  return (
    <p class="front-by">
      <span class="front-pub">{f.issue.publication}</span>
      {f.issue.mustRead && (
        <>
          {" "}
          <span aria-label="Must Read">★</span>
        </>
      )}
      {" · "}
      {long ? relativeTime(f.issue.receivedAt) : age(f.issue.receivedAt)}
      {others.length > 0 && ` · also in ${others.slice(0, 2).join(", ")}`}
      {others.length > 2 && ` and ${others.length - 2} more`}
      {read && seen(f) && " · Read"}
      {children}
    </p>
  );
}

/** A story: its headline opens it, and so does a click anywhere on it. */
export function Story({
  f,
  href,
  as: Heading = "h3",
  summary = false,
  class: cls = "",
}: {
  f: FrontStory;
  href: string;
  as?: "h2" | "h3";
  summary?: boolean;
  class?: string;
}) {
  return (
    <article class={`front-story${cls ? ` ${cls}` : ""}${seen(f) ? " seen" : ""}`}>
      <Heading class="front-h">
        <a class="front-link" href={href} data-story>
          {f.story.headline}
        </a>
      </Heading>
      {summary && f.story.summary && <p class="front-sum">{f.story.summary}</p>}
      <Byline f={f} />
    </article>
  );
}

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

/** "Two more newsletters on this story". */
export const moreOnThis = (n: number) =>
  `${NUMBERS[n] ?? n} more ${n === 1 ? "newsletter" : "newsletters"} on this story`;

/** A long headline is set smaller, so the lead keeps to a few lines. */
export const headlineSize = (headline: string) =>
  headline.length > 110 ? " longest" : headline.length > 65 ? " longer" : "";
