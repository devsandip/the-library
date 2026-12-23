import { useEffect, useState } from "preact/hooks";

/**
 * Which design this device shows (#245): Stories, a front page of stories picked out of every
 * newsletter, or Newsletters, the queue and the deck from before it. Both are complete, and
 * Settings switches between them. The choice lives in this browser, like the theme.
 */
export type Design = "stories" | "newsletters";

/**
 * What a device shows until its reader chooses. This line alone sets the app's design: put it
 * back to "newsletters" and the queue and the deck are everyone's again.
 */
export const DEFAULT_DESIGN: Design = "stories";

const KEY = "library.design";
const CHANGED = "library-design";

export function readDesign(): Design {
  try {
    const v = localStorage.getItem(KEY);
    return v === "stories" || v === "newsletters" ? v : DEFAULT_DESIGN;
  } catch {
    return DEFAULT_DESIGN;
  }
}

/** The choice is kept even when it is the default, so a new default never moves a reader. */
export function saveDesign(design: Design) {
  try {
    localStorage.setItem(KEY, design);
  } catch {
    // Blocked storage: the choice cannot be kept, and the design stays as it is.
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** This device's design, kept up to date. */
export function useDesign(): Design {
  const [design, setDesign] = useState(readDesign);
  useEffect(() => {
    const update = () => setDesign(readDesign());
    window.addEventListener(CHANGED, update);
    return () => window.removeEventListener(CHANGED, update);
  }, []);
  return design;
}
