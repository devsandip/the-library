import { useCallback, useEffect, useRef } from "preact/hooks";
import type { IssueListItem } from "@library/core/types";
import { useIssueActions, type IssueChange } from "./actions.js";
import { useApp } from "./context.js";
import { frontIssue } from "./front.js";
import { useAsync } from "./hooks.js";
import { useLibrary } from "./library.js";
import { useReadingPlace } from "./components/now-reading.js";
import { HIGHLIGHTS } from "./features.js";
import { useHighlighting, type Highlighting } from "./highlighting.js";

/**
 * One open issue, on either device. Opening it marks it read and makes it the Continue item
 * (rules 18 and 19); the place is kept as a share of the issue while it scrolls (#44) and put
 * back on the next visit. The actions change it here and tell the list beside it (`onChange`).
 * A visit that starts on one of its stories (`onStory`: from Learning, #81) reads that story, not
 * the issue, so the issue keeps its state. Its highlights are marked in the page (#167); `hl`
 * opens it at one of them instead of at its place. While highlights are switched off (`HIGHLIGHTS`)
 * nothing is marked or kept and `hl` is ignored.
 */
/** Highlighting switched off: nothing selected, kept, open or lost. */
const OFF: Highlighting = {
  selecting: false,
  keep: () => false,
  edit: () => undefined,
  note: () => undefined,
  remove: () => undefined,
  lost: [],
};

export function useOpenIssue(
  id: string,
  onChange?: (id: string, change: Partial<IssueListItem>) => void,
  onStory = false,
  hl?: string,
) {
  const { api } = useApp();
  const { counts, nowReading } = useLibrary();
  const issue = useAsync(() => api.getIssue(id), [id]);
  const opened = useRef<string | undefined>(undefined);
  const latest = useRef(onChange);
  latest.current = onChange;

  // A new issue starts at its top (its place, if any, is put back once the newsletter fits).
  useEffect(() => {
    scrollTo(0, 0);
  }, [id]);

  // Opening marks the issue read (and logs the open) once per visit.
  useEffect(() => {
    const data = issue.data;
    if (!data || opened.current === data.id) return;
    opened.current = data.id;
    // The open also points Continue at this issue (#44).
    void api.logOpen(data.id).then(nowReading.reload, () => undefined);
    if (onStory) return;
    if (data.state === "unread") {
      issue.set({ ...data, state: "read" });
      frontIssue(data.id, { state: "read" });
      latest.current?.(data.id, { state: "read" });
      void api.setState(data.id, "read").then(counts.reload, () => undefined);
    }
  }, [issue.data]);

  const { fit, jump, ...highlighting } = useHighlighting(issue, hl);
  const highlights = HIGHLIGHTS ? highlighting : OFF;
  const onPlace = useReadingPlace(
    id,
    issue.data?.position,
    (issueId, place, keepalive) => {
      // The Continue pill keeps up; a finished issue leaves it.
      nowReading.set((cur) => {
        const n = cur.nowReading;
        if (n?.issue.id !== issueId) return cur;
        return place >= 1
          ? {}
          : { nowReading: { ...n, position: place, at: new Date().toISOString() } };
      });
      const pointed = nowReading.data?.nowReading?.issue.id === issueId;
      void api.savePosition(issueId, place, keepalive).then(
        // A place saved in another issue moves Continue to it.
        () => !pointed && place < 1 && nowReading.reload(),
        () => undefined,
      );
    },
    HIGHLIGHTS ? jump : undefined,
  );
  // Marked first, so a highlight to open at is there to scroll to.
  const onFit = useCallback((frame: HTMLIFrameElement) => {
    if (HIGHLIGHTS) fit(frame);
    onPlace(frame);
  }, []);

  const patch = (issueId: string, change: IssueChange) => {
    if (issueId === id) issue.set((d) => ({ ...d, ...change }));
    frontIssue(issueId, change);
    latest.current?.(issueId, change);
  };
  const actions = useIssueActions({ patch });
  return { issue, onFit, actions, highlights };
}
