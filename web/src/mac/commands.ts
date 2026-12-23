import { dropCount, useAudit } from "../audit.js";
import { HIGHLIGHTS } from "../features.js";
import { useFollowing } from "../following.js";
import { highlightCount, useHighlights } from "../highlights.js";
import { useLibrary } from "../library.js";
import {
  askHref,
  auditHref,
  followingHref,
  frontHref,
  highlightsHref,
  historyHref,
  newslettersHref,
  predictionsHref,
  queueHref,
  settingsHref,
  statusHref,
  tuneupHref,
} from "../paths.js";
import { health } from "../phone/library-home.js";
import { usePredictions } from "../predictions.js";
import { useTuneup, waitingCount } from "../tuneup.js";
import type { Command } from "./palette.js";

/**
 * The places ⌘K goes to, each with what waits there. The two designs share all of them but the
 * first few: in Stories (#245) the front page comes first and the queue of newsletters last.
 */
export function useCommands(stories: boolean): Command[] {
  const h = health(useLibrary().status.data);
  const followed = useFollowing().state;
  const unseen = followed.status === "ok" ? followed.data.unseen : 0;
  const kept = highlightCount(useHighlights("never").state);
  const predicted = usePredictions("open", false).state;
  const due = predicted.status === "ok" ? predicted.data.due : 0;
  const drop = dropCount(useAudit("never").state);
  const waiting = waitingCount(useTuneup("never").state);

  return [
    ...(stories
      ? [
          { label: "Stories", hint: "1", href: frontHref() },
          { label: "Learning", hint: "2", href: queueHref("learning") },
          { label: "Saved", hint: "3", href: queueHref("saved") },
          { label: "News by newsletter", hint: "4", href: queueHref("news") },
        ]
      : [
          { label: "News", hint: "1", href: queueHref("news") },
          { label: "Learning", hint: "2", href: queueHref("learning") },
          { label: "Saved", hint: "3", href: queueHref("saved") },
          { label: "The day in brief", hint: "News", href: queueHref("news") },
        ]),
    { label: "Ask Nutgraf", hint: "An answer from your newsletters", href: askHref() },
    {
      label: "Following",
      hint: unseen ? `${unseen} new` : "Stories you follow",
      href: followingHref(),
    },
    ...(HIGHLIGHTS
      ? [
          {
            label: "Highlights",
            hint: kept ? `${kept} kept` : "Passages you kept",
            href: highlightsHref(),
          },
        ]
      : []),
    { label: "Predictions", hint: due ? `${due} due` : "Who called it", href: predictionsHref() },
    { label: "History", hint: "What you read", href: historyHref() },
    { label: "Newsletters", hint: "Stars and mutes", href: newslettersHref() },
    {
      label: "Subscription audit",
      hint: drop ? `${drop} worth dropping` : "Keep or drop",
      href: auditHref(),
    },
    {
      label: "Tune-up",
      hint: waiting
        ? `${waiting} ${waiting === 1 ? "rule" : "rules"} to look at`
        : "Rules from your moves",
      href: tuneupHref(),
    },
    { label: "Status", hint: h.at ? `${h.word} · ${h.at}` : h.word, href: statusHref() },
    { label: "Settings", hint: stories ? "Theme and design" : "Theme", href: settingsHref() },
  ];
}
