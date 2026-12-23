import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { DEFAULT_SETTINGS } from "@library/core/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DynamoRepo } from "../src/repo.js";

/** One stored settings item, read and written by every Lambda; other reads find nothing. */
beforeEach(() => {
  let stored: Record<string, unknown> | undefined;
  vi.spyOn(DynamoDBDocumentClient.prototype, "send").mockImplementation(async (cmd: unknown) => {
    const { Key, Item } = (cmd as { input: Record<string, Record<string, unknown>> }).input;
    if (Item?.sk === "SETTINGS") stored = Item;
    return (Key?.sk === "SETTINGS" ? { Item: stored } : {}) as never;
  });
});
afterEach(() => vi.restoreAllMocks());

/** A warm Lambda's repository for the same reader. */
const lambda = () =>
  new DynamoRepo({ table: "t", bucket: "b", stage: "test", reader: { id: "r1" }, keyed: true });

describe("settings saved by another warm Lambda (#261)", () => {
  it("are kept when this one saves something else", async () => {
    const [one, two] = [lambda(), lambda()];
    await two.settings();
    await one.saveSettings({ timeZone: "Europe/London" });
    const saved = await two.saveSettings({ about: "Reads for work." });
    expect(saved).toMatchObject({ timeZone: "Europe/London", about: "Reads for work." });
  });

  it("are what the export and the Settings page show", async () => {
    const [one, two] = [lambda(), lambda()];
    await two.settings();
    await one.saveSettings({ timeZone: "Europe/London" });
    // The rest of the API may go by what it read for up to a minute.
    expect((await two.settings()).timeZone).toBe(DEFAULT_SETTINGS.timeZone);
    expect((await two.exportData()).settings.timeZone).toBe("Europe/London");
    expect((await two.settings(true)).timeZone).toBe("Europe/London");
    // And a fresh read is what it goes by from then on.
    expect((await two.settings()).timeZone).toBe("Europe/London");
  });
});
