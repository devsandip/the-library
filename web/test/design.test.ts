import { afterEach, describe, expect, it, vi } from "vitest";
import { readDesign, saveDesign } from "../src/design.js";

const storage = (kept: Record<string, string> = {}) => ({
  getItem: (k: string) => kept[k] ?? null,
  setItem: (k: string, v: string) => void (kept[k] = v),
});

afterEach(() => vi.unstubAllGlobals());

describe("the design (#245, #249)", () => {
  it("is Stories until the reader chooses, and when storage is blocked", () => {
    vi.stubGlobal("localStorage", storage());
    expect(readDesign()).toBe("stories");
    vi.stubGlobal("localStorage", storage({ "library.design": "cards" }));
    expect(readDesign()).toBe("stories");
    vi.stubGlobal("localStorage", undefined);
    expect(readDesign()).toBe("stories");
  });

  it("goes back to Newsletters by choice, and stays there", () => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("localStorage", storage());
    saveDesign("newsletters");
    expect(readDesign()).toBe("newsletters");
    saveDesign("stories");
    expect(readDesign()).toBe("stories");
  });
});
