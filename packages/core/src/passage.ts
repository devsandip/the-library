/**
 * The part of a newsletter that tells one story (#247), in its own words, for the story's page.
 * Worked out from the issue's clean text and its stories, with no model call.
 *
 * In a digest each paragraph is weighed against every story of the issue, a word counting for
 * more the fewer paragraphs hold it. The story starts at its best paragraph and runs to the next
 * heading or the next story. An issue with one story shows how it opens. When nothing matches
 * well there is no passage: none is better than another story's.
 */

/** A story as the passage is looked for: how the story index told it. */
export interface PassageStory {
  n: number;
  headline: string;
  summary?: string;
  names?: string[];
}

/** About this much is shown; the newsletter itself is a tap away. */
const PASSAGE_CHARS = 1100;
/** A line this short with no full stop reads as a heading. */
const HEADING_CHARS = 140;
/** A line this short under a story's heading is its source or byline. */
const BYLINE_CHARS = 40;
/** The first paragraph of an issue worth showing is at least this long. */
const OPENING_CHARS = 60;

/** Lines about the mail rather than the news. */
const MAIL_LINE =
  /\b(unsubscribe|manage (your )?(subscriptions?|preferences)|update your (profile|preferences)|view (this |it )?(email |post )?(online|in (your |a )?browser)|read (online|in app|on substack|in (your |a )?browser)|open in (the )?app|forward(ed)? this|was this (email )?forwarded|subscribe (here|now|for)|sign up (here|for)|advertise (with|in)|refer (a friend|your friends)|share this (email|post|newsletter)|listen (now|to this)|privacy policy|all rights reserved)\b/i;

const COMMON = new Set(
  (
    "about after again also and any are because been before being but can could did does for from " +
    "had has have her here his how into its just like more most new not now off one only other our " +
    "out over own said say says she should since some such than that the their them then there " +
    "these they this those through too two under until use used using very was way were what when " +
    "where which while who why will with would year years you your minute read sponsor"
  ).split(" "),
);

/** The words that carry a sentence, without a plural's s, so "models" finds "model". */
const words = (text: string): string[] =>
  (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter((w) => !COMMON.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(?<!s)s$/, "") : w));

/** A short line that introduces what follows: no sentence ends in it, and it is no list item. */
const isHeading = (p: string) =>
  p.length <= HEADING_CHARS && !p.includes("\n") && !/[.,;:"”…]$/.test(p) && !/^[*•-]\s/.test(p);

/** The text's paragraphs, without links on their own, rules, and lines about the mail. */
function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter((line) => /\p{L}/u.test(line) && !/^<?https?:\/\/\S+>?$/i.test(line))
        .join("\n"),
    )
    .filter((p) => p && !(p.length <= 300 && MAIL_LINE.test(p)));
}

/** Paragraphs from `start` while `next` allows, up to the length shown; a long one is cut. */
function run(paras: string[], start: number, next: (k: number) => boolean): string[] {
  const out: string[] = [];
  let left = PASSAGE_CHARS;
  for (let k = start; k < paras.length; k++) {
    const p = paras[k]!;
    if (out.length && (p.length > left || !next(k))) break;
    out.push(p.length > PASSAGE_CHARS ? cut(p) : p);
    left -= p.length;
  }
  return out;
}

/** The start of a long paragraph, to the end of a sentence where there is one. */
function cut(p: string): string {
  const head = p.slice(0, PASSAGE_CHARS);
  const end = Math.max(...[". ", "! ", "? ", ".\n"].map((stop) => head.lastIndexOf(stop)));
  if (end > PASSAGE_CHARS / 2) return head.slice(0, end + 1);
  return `${head.slice(0, head.lastIndexOf(" ")).replace(/[\s,;:]+$/, "")}…`;
}

/** The paragraphs of `text` that tell story `n`; undefined when they cannot be told apart. */
export function storyPassage(
  text: string,
  stories: PassageStory[],
  n: number,
): string[] | undefined {
  const at = stories.findIndex((s) => s.n === n);
  const paras = paragraphs(text);
  if (at === -1 || !paras.length) return undefined;

  if (stories.length === 1) {
    const start = paras.findIndex((p) => p.length >= OPENING_CHARS && !isHeading(p));
    return start === -1 ? undefined : run(paras, start, (k) => !isHeading(paras[k]!));
  }

  const inPara = paras.map((p) => new Set(words(p)));
  const spread = new Map<string, number>();
  for (const set of inPara) for (const w of set) spread.set(w, (spread.get(w) ?? 0) + 1);
  const rarity = (w: string) => Math.log(1 + paras.length / (spread.get(w) ?? paras.length));

  const told = stories.map((s) => {
    const key = new Set(words(`${s.headline} ${(s.names ?? []).join(" ")}`));
    const weight = new Map<string, number>();
    for (const w of words(s.summary ?? "")) weight.set(w, rarity(w));
    for (const w of key) weight.set(w, 2 * rarity(w));
    return { key, weight };
  });
  /** How much each paragraph tells each story. */
  const score = told.map(({ weight }) =>
    inPara.map((set) => [...set].reduce((sum, w) => sum + (weight.get(w) ?? 0), 0)),
  );
  // A paragraph that also tells another story counts for less, so a contents list never wins.
  const best = score.map((mine, i) => {
    let top = 0;
    let topScore = -Infinity;
    mine.forEach((s, k) => {
      const others = Math.max(0, ...score.map((row, j) => (j === i ? 0 : row[k]!)));
      if (s - others / 2 > topScore) [top, topScore] = [k, s - others / 2];
    });
    return top;
  });

  const mine = score[at]!;
  const anchor = best[at]!;
  const { key } = told[at]!;
  /** Whether paragraph k shares enough of the headline's words and names to be the story's. */
  const tells = (k: number) =>
    key.size > 0 && [...key].filter((w) => inPara[k]!.has(w)).length >= Math.min(2, key.size);
  if (!tells(anchor)) return undefined;

  /** Whether another story, not this one, is told by paragraph k. */
  const taken = (k: number) =>
    score.some(
      (row, j) => j !== at && (best[j] === k || row[k]! > Math.max(mine[k]!, row[best[j]!]! / 2)),
    );

  // Back over paragraphs of the same story, to its heading.
  let start = anchor;
  while (
    start > 0 &&
    !isHeading(paras[start]!) &&
    !isHeading(paras[start - 1]!) &&
    !taken(start - 1) &&
    mine[start - 1]! >= mine[anchor]! / 4
  ) {
    start--;
  }
  if (isHeading(paras[start]!)) {
    // The page has its own headline, so the passage is what stands under the newsletter's.
    let under = start + 1;
    // Past a source or a byline ("TechCrunch", "By Casey Newton").
    while (
      under < start + 3 &&
      (paras[under]?.length ?? HEADING_CHARS) <= BYLINE_CHARS &&
      isHeading(paras[under]!) &&
      !taken(under)
    )
      under++;
    if (under >= paras.length || isHeading(paras[under]!) || taken(under)) return undefined;
    start = under;
  }
  // The story's own heading, not a section's such as "Quick links".
  const headed = start > 0 && isHeading(paras[start - 1]!) && (tells(start - 1) || start > anchor);
  // On to the next heading or story. With no heading above it, only what still speaks of it.
  return run(paras, start, (k) => !isHeading(paras[k]!) && !taken(k) && (headed || mine[k]! > 0));
}
