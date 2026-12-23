import { useEffect, useRef } from "preact/hooks";
import type {
  IssueStory,
  LearningItem,
  LearningListResponse,
  Rating,
  Shelf,
  StoryPatch,
  StoryState,
} from "@library/core/types";
import type { IssueChange } from "./actions.js";
import { useApp } from "./context.js";
import { patchStory } from "./data.js";
import { useLibrary } from "./library.js";
import { useList } from "./list.js";
import { useToast } from "./components/toast.js";

/** A row of Learning (#81): a story and its issue, under one id for the list. */
export interface LearningRow extends LearningItem {
  id: string;
}

export const learningRowId = (issueId: string, n: number) => `${issueId}#${n}`;

const toRow = (i: LearningItem): LearningRow => ({
  ...i,
  id: learningRowId(i.issue.id, i.story.n),
});

/** What a story's own controls change. Unread is the absence of a state, as the API sends it. */
export interface StoryChange {
  state?: StoryState;
  shelf?: Shelf;
  /** Its thumb (#248); undefined clears it. */
  rating?: Rating;
  /** Saved at (#248); undefined takes it off Saved. */
  savedAt?: string;
}

/** The story as it reads after a change: unread drops the state, and what is cleared is gone. */
export function changed(story: IssueStory, c: StoryChange): IssueStory {
  const { state: _s, rating: _r, savedAt: _a, ...rest } = story;
  const state = "state" in c ? c.state : story.state;
  const rating = "rating" in c ? c.rating : story.rating;
  const savedAt = "savedAt" in c ? c.savedAt : story.savedAt;
  return {
    ...rest,
    ...(state && state !== "unread" ? { state } : {}),
    ...(c.shelf ? { shelf: c.shelf } : {}),
    ...(rating ? { rating } : {}),
    ...(savedAt ? { savedAt } : {}),
  };
}

/** The change as the API takes it. Archiving takes a story off Saved there, so that goes unsaid. */
export const patchOf = (c: StoryChange): StoryPatch => ({
  ...(c.state ? { state: c.state } : {}),
  ...(c.shelf ? { shelf: c.shelf } : {}),
  ...("savedAt" in c && c.state !== "archived" ? { saved: c.savedAt !== undefined } : {}),
  ...("rating" in c ? { rating: c.rating ?? 0 } : {}),
});

/** What puts a story back as it was before a change. */
export const undoOfStory = (story: IssueStory, c: StoryChange): StoryChange => ({
  ...("state" in c ? { state: story.state ?? "unread" } : {}),
  ...("shelf" in c ? { shelf: story.shelf ?? "news" } : {}),
  ...("savedAt" in c ? { savedAt: story.savedAt } : {}),
  ...("rating" in c ? { rating: story.rating } : {}),
});

/** A change to a Learning row: to its story, or to its issue (a thumb, Save) from the reader. */
export type LearningChange = StoryChange & { issue?: IssueChange };

const patchRows = (rows: LearningRow[], id: string, c: LearningChange) =>
  rows.map((r) =>
    r.id === id
      ? { ...r, story: changed(r.story, c), issue: c.issue ? { ...r.issue, ...c.issue } : r.issue }
      : r,
  );

/** Learning's list (#81), with its rows held in place like the issue lists. */
export function useLearningList(
  key: string,
  load: (cursor?: string) => Promise<LearningListResponse>,
) {
  return useList<LearningRow, LearningChange>(
    key ? `learning:${key}` : "",
    (cursor) => load(cursor).then((r) => ({ items: r.items.map(toRow), cursor: r.cursor })),
    patchRows,
  );
}

/** Single stories saved for later (#248), newest saved first, on both devices' Saved. */
export function useSavedStories() {
  const { api } = useApp();
  const { counts } = useLibrary();
  const list = useLearningList("saved-stories", (cursor) => api.savedStories(cursor));
  // The counts are read again once a save, or its Undo, has landed: the list follows them.
  const n = counts.data?.savedStories;
  const was = useRef(n);
  useEffect(() => {
    if (n !== undefined && was.current !== undefined && n !== was.current) list.reload();
    was.current = n ?? was.current;
  }, [n]);
  return list;
}

/**
 * What can be done to a story itself (#81), from Learning, the story sheet and the Mac's keys.
 * Each change shows at once, goes to the API, comes back if the API refuses it, and archive and
 * move offer Undo. In the Stories design a story is saved and rated on its own too (#248); the
 * issue's own thumb and Save are apart from it.
 */
export interface StoryActions {
  /** An unread story was viewed: it is read, and its issue is not. Quiet. */
  read: (issueId: string, story: IssueStory) => void;
  /** Archive, or bring it back to its shelf as read. */
  archive: (issueId: string, story: IssueStory) => void;
  /** Move to the other shelf: Sandip's call, which Jev never undoes. */
  move: (issueId: string, story: IssueStory) => void;
  /** Thumbs up or down (#248): was it useful? The same thumb again clears it. */
  rate: (issueId: string, story: IssueStory, value: Rating) => void;
  /** Save for later, or take it off Saved (#248). An archived story is not saved. */
  save: (issueId: string, story: IssueStory) => void;
}

export function useStoryActions(
  onChange?: (issueId: string, n: number, change: StoryChange) => void,
): StoryActions {
  const { api } = useApp();
  const { counts } = useLibrary();
  const toast = useToast();
  const latest = useRef(onChange);
  latest.current = onChange;

  const show = (issueId: string, n: number, c: StoryChange) => {
    patchStory(issueId, n, {
      ...(c.shelf ? { shelf: c.shelf } : {}),
      ...("state" in c ? { state: c.state === "unread" ? undefined : c.state } : {}),
      ...("rating" in c ? { rating: c.rating } : {}),
      ...("savedAt" in c ? { savedAt: c.savedAt } : {}),
    });
    latest.current?.(issueId, n, c);
  };

  /** Apply a change; with `text`, say so, and with `undoable`, offer Undo. */
  const apply = (
    issueId: string,
    story: IssueStory,
    c: StoryChange,
    text?: string,
    undoable = true,
  ) => {
    const back = undoOfStory(story, c);
    show(issueId, story.n, c);
    const send = (x: StoryChange) =>
      api.setStory(issueId, story.n, patchOf(x)).then(() => {
        // A thumb changes no count.
        if ("state" in x || "shelf" in x || "savedAt" in x) counts.reload();
      });
    const sent = send(c).then(
      () => true,
      (err: Error) => {
        show(issueId, story.n, back);
        toast.say(`Not saved: ${err.message}`);
        return false;
      },
    );
    if (!text) return;
    if (!undoable) return toast.say(text);
    toast.say(text, {
      label: "Undo",
      run: () => {
        show(issueId, story.n, back);
        void sent.then(async (ok) => {
          if (!ok) return;
          try {
            await send(back);
          } catch (err) {
            show(issueId, story.n, c);
            toast.say(`Undo failed: ${(err as Error).message}`);
          }
        });
      },
    });
  };

  return {
    read: (issueId, story) => {
      if (story.state === undefined) apply(issueId, story, { state: "read" });
    },
    archive: (issueId, story) => {
      const archiving = story.state !== "archived";
      apply(
        issueId,
        story,
        archiving
          ? { state: "archived", ...(story.savedAt ? { savedAt: undefined } : {}) }
          : { state: "read" },
        archiving
          ? "Story archived"
          : `Back in ${story.shelf === "learning" ? "Learning" : "News"}`,
      );
    },
    move: (issueId, story) => {
      const to: Shelf = story.shelf === "learning" ? "news" : "learning";
      apply(issueId, story, { shelf: to }, `Story moved to ${to === "news" ? "News" : "Learning"}`);
    },
    rate: (issueId, story, value) => {
      const clear = story.rating === value;
      const text = clear ? "Thumb cleared" : value === 1 ? "Useful" : "Not useful";
      apply(issueId, story, { rating: clear ? undefined : value }, text, false);
    },
    save: (issueId, story) => {
      if (story.state === "archived") return toast.say("Archived stories cannot be saved");
      const saving = story.savedAt === undefined;
      apply(
        issueId,
        story,
        { savedAt: saving ? new Date().toISOString() : undefined },
        saving ? "Saved for later" : "Taken off Saved",
      );
    },
  };
}

/**
 * Viewing a Learning story marks it read (#81), once per story while the view is open. Its issue
 * keeps its own state.
 */
export function useStoryRead(
  issueId: string | undefined,
  story: IssueStory | undefined,
  actions: StoryActions,
) {
  const done = useRef(new Set<string>());
  useEffect(() => {
    if (!issueId || story?.shelf !== "learning" || story.state !== undefined) return;
    const id = learningRowId(issueId, story.n);
    if (done.current.has(id)) return;
    done.current.add(id);
    actions.read(issueId, story);
  }, [issueId, story?.n, story?.shelf]);
}
