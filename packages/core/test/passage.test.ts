import { describe, expect, it } from "vitest";
import { htmlToCleanText } from "../src/extract.js";
import { storyPassage, type PassageStory } from "../src/passage.js";

/** A digest the way TLDR sends one: a contents line, sections, headed items, an ad, small items. */
const digest = htmlToCleanText(`
  <p><a href="https://x.test/online">View online</a> | <a href="https://x.test/ads">Advertise with us</a></p>
  <h1>TLDR AI 2026-12-23</h1>
  <p>Today: OpenAI agents book travel, Mistral goes small, an eval startup raises $60M.</p>
  <h2>Headlines &amp; Launches</h2>
  <p><a href="https://x.test/1"><strong>OpenAI opens booking agents to all paid users (4 minute read)</strong></a></p>
  <p>Agents in ChatGPT can now book flights and hotels with Marriott and IndiGo. They still hand over
     at the payment page. OpenAI says a checkout of its own comes next year.</p>
  <p><a href="https://x.test/ad"><strong>Ship faster with Acme Cloud (Sponsor)</strong></a></p>
  <p>Acme runs your agents and models at half the price. Start free today.</p>
  <p><a href="https://x.test/2"><strong>Mistral releases a 3B model that runs on phones (3 minute read)</strong></a></p>
  <p>The new model fits in 2 GB of memory and beats last year's 7B models on reasoning tests.</p>
  <p>Its weights are open, under a licence that allows commercial use.</p>
  <h2>Quick links</h2>
  <p>Evals firm Braintrust raised $60 million as labs buy testing tools.</p>
  <p>Nvidia's next chip slips a quarter.</p>
  <p><a href="https://x.test/unsub">Unsubscribe</a></p>`);

const stories: PassageStory[] = [
  {
    n: 1,
    headline: "OpenAI opens booking agents to all paid users",
    summary: "ChatGPT agents book flights and hotels but stop at payment.",
    names: ["OpenAI", "Marriott", "IndiGo"],
  },
  {
    n: 2,
    headline: "Mistral releases a 3B model that runs on phones",
    summary: "It fits in 2 GB and beats last year's 7B models.",
    names: ["Mistral"],
  },
  {
    n: 3,
    headline: "An eval startup raises $60M as labs buy in",
    summary: "Braintrust raised $60 million for testing tools.",
    names: ["Braintrust"],
  },
];

describe("storyPassage in a digest", () => {
  it("is what stands under the story's heading, and stops at the next one", () => {
    const p = storyPassage(digest, stories, 1)!;
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^Agents in ChatGPT can now book flights/);
    expect(p[0]).toMatch(/comes next year\.$/);
  });

  it("keeps a story's second paragraph and leaves the ad above it out", () => {
    const p = storyPassage(digest, stories, 2)!;
    expect(p).toEqual([
      "The new model fits in 2 GB of memory and beats last year's 7B models on reasoning tests.",
      "Its weights are open, under a licence that allows commercial use.",
    ]);
  });

  it("finds an item with no heading of its own, without its neighbour", () => {
    expect(storyPassage(digest, stories, 3)).toEqual([
      "Evals firm Braintrust raised $60 million as labs buy testing tools.",
    ]);
  });

  it("goes past a source or a byline to the story itself", () => {
    const text = [
      "OpenAI opens booking agents to all paid users",
      "TechCrunch",
      "By Casey Newton",
      "Agents in ChatGPT can now book flights and hotels.",
      "Checkout comes next year.",
      "Mistral releases a 3B model that runs on phones",
      "The Verge",
      "Read more",
      "Evals firm Braintrust raised $60 million as labs buy testing tools.",
    ].join("\n\n");
    expect(storyPassage(text, stories, 1)).toEqual([
      "Agents in ChatGPT can now book flights and hotels.",
      "Checkout comes next year.",
    ]);
    // Only a link under this one: the next story's words are not its own.
    expect(storyPassage(text, stories, 2)).toBeUndefined();
  });

  it("never takes the contents line, which names every story", () => {
    for (const s of stories) {
      expect(storyPassage(digest, stories, s.n)!.join(" ")).not.toContain("Today:");
    }
  });

  it("gives nothing rather than another story's words", () => {
    const lost = { n: 4, headline: "Zepto files its draft prospectus", names: ["Zepto"] };
    expect(storyPassage(digest, [...stories, lost], 4)).toBeUndefined();
    expect(storyPassage("", stories, 1)).toBeUndefined();
    expect(storyPassage(digest, stories, 9)).toBeUndefined();
  });

  it("tells apart items that are lines of one digest with no headings at all", () => {
    const text = [
      "Apple lets its on-device model call apps, starting with Mail and Notes.",
      "Google brings deep research to Workspace, with sources in the margin.",
      "Stripe adds stablecoin payouts in 40 countries.",
    ].join("\n\n");
    const lines: PassageStory[] = [
      { n: 1, headline: "Apple lets its on-device model call apps", names: ["Apple"] },
      { n: 2, headline: "Google brings deep research to Workspace", names: ["Google"] },
      { n: 3, headline: "Stripe adds stablecoin payouts", names: ["Stripe"] },
    ];
    expect(storyPassage(text, lines, 2)).toEqual([
      "Google brings deep research to Workspace, with sources in the margin.",
    ]);
  });
});

describe("storyPassage in an essay", () => {
  const long = "The agents could plan a trip in minutes. ".repeat(12).trim();
  const essay = [
    "Forwarded this email? Subscribe here for more",
    "The agents are here, and they're bad at checkout",
    "Casey Newton",
    "For a week I let three booking agents plan my holiday, and two of them never reached the till.",
    long,
    long,
    long,
  ].join("\n\n");
  const one: PassageStory[] = [{ n: 1, headline: "Booking agents fail at checkout" }];

  it("shows how it opens, past the mail's own lines and the byline", () => {
    const p = storyPassage(essay, one, 1)!;
    expect(p[0]).toMatch(/^For a week I let three booking agents/);
    expect(p.length).toBeGreaterThan(1);
    expect(p.join("").length).toBeLessThanOrEqual(1100);
  });

  it("cuts one very long paragraph at the end of a sentence", () => {
    const p = storyPassage("It went on and on about the same thing. ".repeat(80), one, 1)!;
    expect(p).toHaveLength(1);
    expect(p[0]!.length).toBeLessThanOrEqual(1100);
    expect(p[0]).toMatch(/thing\.$/);
  });

  it("has nothing to show for an issue with no prose", () => {
    expect(storyPassage("Deepdive.\n\nOpen in app", one, 1)).toBeUndefined();
  });
});
