import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { useLocation } from "preact-iso";
import { SearchIcon } from "../components/icons.js";
import { ContinueItem } from "../components/now-reading.js";
import { useToast } from "../components/toast.js";
import { dateLong } from "../format.js";
import { askHref, frontHref, queueHref, searchHref } from "../paths.js";
import { useCommands } from "./commands.js";
import { Palette } from "./palette.js";

export type StoriesTab = "stories" | "learning" | "saved" | "newsletters";

/** The Stories design's four places on the Mac (#245), on keys 1 to 4. */
export const STORIES_TABS: { id: StoriesTab; label: string; href: string }[] = [
  { id: "stories", label: "Stories", href: frontHref() },
  { id: "learning", label: "Learning", href: queueHref("learning") },
  { id: "saved", label: "Saved", href: queueHref("saved") },
  { id: "newsletters", label: "Newsletters", href: queueHref("news") },
];

/** The folded page and the wordmark: home, in either design. */
export function Logo({ href, label }: { href: string; label: string }) {
  return (
    <a class="logo" href={href} aria-label={`Nutgraf: ${label}`}>
      <span class="logo-tile" aria-hidden="true">
        <span class="logo-fold" />n
      </span>
      <span class="logo-name">nutgraf</span>
    </a>
  );
}

/** The Stories design's top bar, the same on its front page and over the console's panes. */
export function StoriesTop({ on, onSearch }: { on?: StoriesTab; onSearch: () => void }) {
  return (
    <header class="console-top stories-top">
      <Logo href={frontHref()} label="Stories" />
      <span class="stories-date">{dateLong()}</span>
      <span class="spacer" />
      <button type="button" class="stories-search" onClick={onSearch} aria-label="Search or go to">
        <SearchIcon size={16} />
        <span class="keycap">⌘K</span>
      </button>
      <nav class="stories-nav" aria-label="Main">
        {STORIES_TABS.map((t, k) => (
          <a
            key={t.id}
            class={on === t.id ? "on" : ""}
            href={t.href}
            aria-current={on === t.id ? "page" : undefined}
            title={`${t.label} (${k + 1})`}
          >
            {t.label}
          </a>
        ))}
      </nav>
    </header>
  );
}

type Keys = Record<string, () => void>;
let pageKeys: Keys = {};

/** The open page's own keys (#247), ahead of the frame's while it is on screen. */
export function usePageKeys(keys: Keys) {
  useEffect(() => {
    pageKeys = keys;
    return () => {
      if (pageKeys === keys) pageKeys = {};
    };
  });
}

/** Keys typed into a field are the field's. */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && Boolean(t.closest("input, textarea, select, [contenteditable]"));

/** J and K on a page of stories: the next or previous headline takes the focus, so ↩ opens it. */
function stepStory(by: number): boolean {
  const all = [...document.querySelectorAll<HTMLElement>("[data-story]")];
  if (!all.length) return false;
  const at = all.indexOf(document.activeElement as HTMLElement);
  const next = at === -1 ? (by > 0 ? 0 : all.length - 1) : at + by;
  all[next]?.focus();
  all[next]?.scrollIntoView({ block: "nearest" });
  return true;
}

/**
 * The Mac in the Stories design (#245): the top bar, a page that scrolls, and the status line. The
 * front page and Library's pages open in it; Learning, Saved and Newsletters keep the console's
 * panes, under the same top bar.
 */
export function StoriesFrame({
  on,
  hints = [],
  children,
}: {
  on?: StoriesTab;
  /** What the page's own keys do, for the status line. */
  hints?: string[];
  children: ComponentChildren;
}) {
  const { route } = useLocation();
  const toast = useToast();
  const [palette, setPalette] = useState(false);
  const commands = useCommands(true);
  const state = useRef({ palette, toast });
  state.current = { palette, toast };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = state.current;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
        return;
      }
      if (st.palette || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      const handled = (() => {
        const own = pageKeys[e.key];
        // ↩ on a link or a button is that control's.
        if (own && !(e.key === "Enter" && e.target !== document.body)) {
          own();
          return true;
        }
        switch (e.key) {
          case "j":
            return stepStory(1);
          case "k":
            return stepStory(-1);
          case "/":
            setPalette(true);
            return true;
          case "1":
          case "2":
          case "3":
          case "4":
            route(STORIES_TABS[Number(e.key) - 1]!.href);
            return true;
          case "u":
            if (!st.toast.undo()) st.toast.say("Nothing to undo");
            return true;
        }
        return false;
      })();
      if (handled) e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div class="console stories">
      <StoriesTop on={on} onSearch={() => setPalette(true)} />
      <main class="console-page">{children}</main>
      <footer class="status-line label">
        {toast.current ? (
          <span class="status-msg">
            {toast.current.text}
            {toast.current.action && (
              <button type="button" class="status-action" onClick={toast.current.action.run}>
                {toast.current.action.label}
              </button>
            )}
          </span>
        ) : (
          <span class="keys">
            {hints.map((h) => (
              <span key={h}>{h}</span>
            ))}
            <span>1–4 go to</span>
            <span>/ search</span>
          </span>
        )}
        <span class="spacer" />
        <ContinueItem />
      </footer>
      <Palette
        open={palette}
        onClose={() => setPalette(false)}
        commands={commands}
        search={(q) => searchHref(q)}
        ask={(q) => askHref(q)}
      />
    </div>
  );
}
