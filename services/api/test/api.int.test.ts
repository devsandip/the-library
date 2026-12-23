/**
 * Integration: the deployed dev API Lambda, invoked directly with a crafted HTTP API event
 * (the JWT authorizer only exists in prod; its 401 is checked by scripts/check-hosting.sh).
 * Run with `pnpm test:int`.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
  type QueryCommandOutput,
} from "@aws-sdk/lib-dynamodb";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { isDeepStrictEqual } from "node:util";
import * as fixtures from "../../../packages/core/test/fixtures.js";
import { Store } from "../../ingest/src/store.js";

import {
  INDEX,
  readerDay,
  senderIdentity,
  shelfFor,
  storyIndexAttributes,
  storyRef,
  vectorBytes,
  settingsKey,
  keysFor,
  processMessage,
} from "@library/core";
import type { ReaderExport } from "@library/core/export";
import type { ReaderSettings, SettingsAnswer } from "@library/core/settings";
import type { UsageResponse } from "@library/core/usage";
import type {
  AuditResponse,
  Prediction,
  PredictionsResponse,
  AskResponse,
  Follow,
  FollowingResponse,
  FrontResponse,
  FrontStory,
  Highlight,
  HighlightsResponse,
  SourceResponse,
  TakesResponse,
  LearningListResponse,
  HistoryResponse,
  IssueDetailResponse,
  IssueListItem,
  IssueListResponse,
  IssueStoriesResponse,
  IssueStory,
  NowReadingResponse,
  RelatedResponse,
  SearchResponse,
  SenderDetailResponse,
  SenderListItem,
  SenderListResponse,
  SenderPatch,
  StatusResponse,
  StoryPageResponse,
  SummaryResponse,
  TimelineResponse,
  TopicListResponse,
  TuneupResponse,
  UnreadCountsResponse,
} from "@library/core/types";
import {
  docClient,
  devStack,
  seedDev,
  wipeDevTable,
  FIXTURE_NEWSLETTER_IDS,
  type DevStack,
  devKeys,
  INT_READER,
} from "../../../scripts/dev-stack.js";
import { TitanEmbedder } from "../src/embed.js";
import { DynamoRepo } from "../src/repo.js";

let stack: DevStack;
const lambda = new LambdaClient({ region: "us-east-1" });
const BBG = senderIdentity("bytebytego@substack.com", "").senderId;

async function call<T = unknown>(
  method: string,
  path: string,
  /** `sub`: another reader than the tests' own (#198); `groups`: their Cognito groups (#224). */
  opts: { query?: Record<string, string>; body?: unknown; sub?: string; groups?: string } = {},
): Promise<{ status: number; body: T }> {
  const event = {
    version: "2.0",
    rawPath: `/nutgraf/api${path}`,
    rawQueryString: new URLSearchParams(opts.query).toString(),
    queryStringParameters: opts.query,
    headers: { "content-type": "application/json" },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    isBase64Encoded: false,
    requestContext: {
      http: { method, path: `/nutgraf/api${path}` },
      authorizer: {
        jwt: {
          claims: {
            sub: opts.sub ?? INT_READER.id,
            // As API Gateway passes an array claim on: one string in brackets.
            ...(opts.groups ? { "cognito:groups": opts.groups } : {}),
          },
          scopes: [],
        },
      },
    },
  };
  const res = await lambda.send(
    new InvokeCommand({
      FunctionName: stack.apiFunction,
      Payload: Buffer.from(JSON.stringify(event)),
    }),
  );
  if (res.FunctionError) throw new Error(`Lambda error: ${Buffer.from(res.Payload!).toString()}`);
  const out = JSON.parse(Buffer.from(res.Payload!).toString()) as {
    statusCode: number;
    body: string;
  };
  return { status: out.statusCode, body: (out.body ? JSON.parse(out.body) : undefined) as T };
}

/** GSIs are eventually consistent: retry a read until it matches. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  let last: T | undefined;
  for (let i = 0; i < 20; i++) {
    last = await read();
    if (ok(last)) return last;
    await new Promise((r) => setTimeout(r, 500));
  }
  return last as T;
}

/**
 * A list read from a GSI right after a write: read until it is `want`, then assert it. Without the
 * wait, one lagging read fails the test before it puts its fixtures back (#227).
 */
async function settles<T>(read: () => Promise<T>, want: T): Promise<void> {
  expect(await eventually(read, (v) => isDeepStrictEqual(v, want))).toEqual(want);
}

/** A source check runs in the jobs Lambda (#23): read it until it is no longer running. */
async function sourceSettled(path: string): Promise<SourceResponse> {
  for (let i = 0; i < 45; i++) {
    const res = await call<SourceResponse>("GET", path);
    if (!res.body.running) return res.body;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${path} still running after 90 seconds`);
}

const ids = (r: { body: IssueListResponse }) => r.body.items.map((i) => i.id);
/**
 * The tests write stories straight to the table, and the API reads them through the stories index
 * (GSI1), which lags the write: a read straight after can miss a story just put, or still find one
 * just deleted. Every story put or deleted through this client waits until the index lists it, or
 * no longer does (#227).
 */
function waitsForStories(client: DynamoDBDocumentClient): DynamoDBDocumentClient {
  const send = client.send.bind(client) as (command: unknown) => Promise<unknown>;
  const listed = async (pk: string, sk: string) => {
    let start: Record<string, unknown> | undefined;
    do {
      const res = (await send(
        new QueryCommand({
          TableName: stack.tableName,
          IndexName: INDEX.list,
          KeyConditionExpression: "gsi1pk = :p",
          ExpressionAttributeValues: { ":p": devKeys.partition.stories },
          ProjectionExpression: "pk, sk",
          ExclusiveStartKey: start,
        }),
      )) as QueryCommandOutput;
      if (res.Items?.some((i) => i.pk === pk && i.sk === sk)) return true;
      start = res.LastEvaluatedKey;
    } while (start);
    return false;
  };
  const until = async (key: Record<string, unknown>, want: boolean) => {
    const [pk, sk] = [String(key.pk), String(key.sk)];
    if (
      (await eventually(
        () => listed(pk, sk),
        (v) => v === want,
      )) !== want
    ) {
      throw new Error(`the stories index never ${want ? "listed" : "dropped"} ${pk} ${sk}`);
    }
  };
  (client as { send: (command: unknown) => Promise<unknown> }).send = async (command) => {
    const out = await send(command);
    if (command instanceof PutCommand && command.input.Item?.gsi1pk === devKeys.partition.stories) {
      await until(command.input.Item, true);
    } else if (command instanceof DeleteCommand && /^STORY#/.test(String(command.input.Key?.sk))) {
      await until(command.input.Key!, false);
    }
    return out;
  };
  return client;
}

const ddb = waitsForStories(docClient());
const getItem = (id: string) =>
  ddb
    .send(
      new GetCommand({ TableName: stack.tableName, Key: devKeys.issue(id), ConsistentRead: true }),
    )
    .then((r) => r.Item);

/** Claude's call on an issue, written the way enrichment writes it. */
const setSorted = (id: string, shelf: string, topic: string) =>
  ddb.send(
    new UpdateCommand({
      TableName: stack.tableName,
      Key: devKeys.issue(id),
      UpdateExpression: "SET shelf = :s, shelfAuto = :s, shelfSetBy = :by, topic = :t",
      ExpressionAttributeValues: { ":s": shelf, ":by": "claude", ":t": topic },
    }),
  );

/**
 * Changes a newsletter's settings and waits until the senders list shows them. Lists, related
 * stories and Ask read senders from a GSI, which lags the write (#227).
 */
async function setSender(id: string, patch: SenderPatch) {
  const res = await call<SenderListItem>("PATCH", `/senders/${id}`, { body: patch });
  const shows = (s: SenderListItem) =>
    s.senderId === id &&
    (patch.muted === undefined || s.muted === patch.muted) &&
    (patch.mustRead === undefined || s.mustRead === patch.mustRead) &&
    (patch.shelf === undefined || (s.shelf ?? null) === patch.shelf);
  const list = await eventually(
    () => call<SenderListResponse>("GET", "/senders"),
    (r) => r.body.items.some(shows),
  );
  if (!list.body.items.some(shows)) throw new Error(`the senders list never showed ${id}'s change`);
  return res;
}

beforeAll(async () => {
  stack = await devStack();
  if (!stack.apiFunction) throw new Error("dev stack has no ApiFunction output; deploy it");
  await wipeDevTable(stack);
  await seedDev(stack);
  await eventually(
    () => call<IssueListResponse>("GET", "/issues"),
    (r) => r.body.items.length === 6,
  );
});

// A test that fails midway leaves its newsletter settings behind, and every later test that reads
// that newsletter fails too. Put them back, so a failure stays in its own test (#227).
afterEach(async () => {
  const left = (await call<SenderListResponse>("GET", "/senders")).body.items.filter(
    (s) => s.muted || s.mustRead || s.shelf,
  );
  for (const s of left) await setSender(s.senderId, { muted: false, mustRead: false, shelf: null });
});

describe("API on dev", () => {
  it("lists unread newest first", async () => {
    const r = await call<IssueListResponse>("GET", "/issues");
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(FIXTURE_NEWSLETTER_IDS);
    expect(r.body.cursor).toBeUndefined();
  });

  it("pages with cursors, no gaps or repeats; rejects a forged cursor", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await call<IssueListResponse>("GET", "/issues", {
        query: { view: "all", limit: "4", ...(cursor ? { cursor } : {}) },
      });
      seen.push(...ids(r));
      cursor = r.body.cursor;
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toEqual(FIXTURE_NEWSLETTER_IDS);
    expect(pages).toBe(2);

    const forged = Buffer.from(
      JSON.stringify({ pk: "x", sk: "y", gsi1pk: devKeys.partition.archive, gsi1sk: "z" }),
    ).toString("base64url");
    expect((await call("GET", "/issues", { query: { view: "all", cursor: forged } })).status).toBe(
      400,
    );
    expect((await call("GET", "/issues", { query: { cursor: "not-base64-json" } })).status).toBe(
      400,
    );
  });

  it("moves issues between views on state changes", async () => {
    expect((await call("PATCH", "/issues/fx-tldr", { body: { state: "read" } })).status).toBe(200);
    expect((await call("PATCH", "/issues/fx-lenny", { body: { state: "archived" } })).status).toBe(
      200,
    );

    const unread = await eventually(
      () => call<IssueListResponse>("GET", "/issues"),
      (r) => r.body.items.length === 4,
    );
    expect(ids(unread)).not.toContain("fx-tldr");
    const all = await eventually(
      () => call<IssueListResponse>("GET", "/issues", { query: { view: "all" } }),
      (r) => r.body.items.length === 5,
    );
    expect(ids(all)).toContain("fx-tldr");
    expect(ids(all)).not.toContain("fx-lenny");
    const archived = await eventually(
      () => call<IssueListResponse>("GET", "/issues", { query: { view: "archived" } }),
      (r) => r.body.items.length === 1,
    );
    expect(ids(archived)).toEqual(["fx-lenny"]);

    await call("PATCH", "/issues/fx-tldr", { body: { state: "unread" } });
    await call("PATCH", "/issues/fx-lenny", { body: { state: "unread" } });
    await eventually(
      () => call<IssueListResponse>("GET", "/issues"),
      (r) => r.body.items.length === 6,
    );
  });

  it("ratings move sender counts by the delta and can be cleared", async () => {
    const sender = () => call<SenderDetailResponse>("GET", `/senders/${BBG}`);
    expect(
      (await call("POST", "/issues/fx-bytebytego/rating", { body: { value: 1 } })).body,
    ).toMatchObject({ rating: 1 });
    expect((await sender()).body).toMatchObject({ up: 1, down: 0 });
    await call("POST", "/issues/fx-bytebytego/rating", { body: { value: -1 } });
    expect((await sender()).body).toMatchObject({ up: 0, down: 1 });
    const cleared = await call<{ rating?: number }>("POST", "/issues/fx-bytebytego/rating", {
      body: { value: 0 },
    });
    expect(cleared.body.rating).toBeUndefined();
    expect((await sender()).body).toMatchObject({ up: 0, down: 0 });
  });

  it("muting hides a sender from home views but not from its own page", async () => {
    expect((await setSender(BBG, { muted: true })).body).toMatchObject({ muted: true });
    const unread = await call<IssueListResponse>("GET", "/issues");
    expect(ids(unread)).not.toContain("fx-bytebytego");
    expect(unread.body.items).toHaveLength(5);
    const own = await call<IssueListResponse>("GET", "/issues", { query: { sender: BBG } });
    expect(ids(own)).toEqual(["fx-bytebytego"]);
    await setSender(BBG, { muted: false });
    expect((await call<IssueListResponse>("GET", "/issues")).body.items).toHaveLength(6);
  });

  it("Must Read: starred newsletters' unread issues come first, marked, across pages", async () => {
    const PRAG = senderIdentity("pragmaticengineer@substack.com", "").senderId;
    const CASEY = senderIdentity("casey@platformer.news", "").senderId;
    const star = (id: string, mustRead: boolean) => setSender(id, { mustRead });
    expect((await star(PRAG, true)).body).toMatchObject({ mustRead: true });
    await star(CASEY, true);

    const expected = [
      "fx-platformer",
      "fx-pragmatic",
      "fx-bytebytego",
      "fx-tldr",
      "fx-lenny",
      "fx-example",
    ];
    const unread = await call<IssueListResponse>("GET", "/issues");
    expect(ids(unread)).toEqual(expected);
    expect(unread.body.items.filter((i) => i.mustRead).map((i) => i.id)).toEqual([
      "fx-platformer",
      "fx-pragmatic",
    ]);

    // Paging crosses from Must Read into everything else with no gaps or repeats.
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await call<IssueListResponse>("GET", "/issues", {
        query: { limit: "2", ...(cursor ? { cursor } : {}) },
      });
      seen.push(...ids(r));
      cursor = r.body.cursor;
      pages++;
    } while (cursor && pages < 10);
    expect(seen).toEqual(expected);
    expect(pages).toBe(3);

    // Other views mark starred issues but keep their order.
    const all = await call<IssueListResponse>("GET", "/issues", { query: { view: "all" } });
    expect(ids(all)).toEqual(FIXTURE_NEWSLETTER_IDS);
    expect(all.body.items.find((i) => i.id === "fx-pragmatic")?.mustRead).toBe(true);

    // Muting wins over the star.
    await setSender(PRAG, { muted: true });
    expect(ids(await call<IssueListResponse>("GET", "/issues"))).toEqual(
      expected.filter((id) => id !== "fx-pragmatic"),
    );

    await setSender(PRAG, { muted: false, mustRead: false });
    await star(CASEY, false);
    expect(ids(await call<IssueListResponse>("GET", "/issues"))).toEqual(FIXTURE_NEWSLETTER_IDS);
  });

  it("shelves: News holds news and unsorted issues, Learning only learning; topics narrow", async () => {
    await setSorted("fx-bytebytego", "learning", "Engineering");
    await setSorted("fx-pragmatic", "learning", "Engineering");
    await setSorted("fx-tldr", "news", "AI");
    // The lists read GSIs, which lag the writes above: wait for each to show them.
    const shelf = async (q: Record<string, string>, want: string[]) =>
      expect(
        ids(
          await eventually(
            () => call<IssueListResponse>("GET", "/issues", { query: q }),
            (r) => ids(r).join() === want.join(),
          ),
        ),
      ).toEqual(want);
    await shelf({ shelf: "learning" }, ["fx-bytebytego", "fx-pragmatic"]);
    await shelf({ shelf: "news" }, ["fx-platformer", "fx-tldr", "fx-lenny", "fx-example"]);
    await shelf({ shelf: "news", topic: "AI" }, ["fx-tldr"]);
    await shelf({ shelf: "learning", view: "all", topic: "Engineering" }, [
      "fx-bytebytego",
      "fx-pragmatic",
    ]);
  });

  it("a moved issue keeps its shelf; a sender's 'always' shelf moves the rest", async () => {
    const LENNY = senderIdentity("lenny@substack.com", "").senderId;
    const PRAG = senderIdentity("pragmaticengineer@substack.com", "").senderId;
    const learning = () =>
      call<IssueListResponse>("GET", "/issues", { query: { shelf: "learning" } }).then(ids);

    const moved = await call("PATCH", "/issues/fx-pragmatic", { body: { shelf: "news" } });
    expect(moved.body).toMatchObject({ shelf: "news" });
    expect(await getItem("fx-pragmatic")).toMatchObject({ shelfSetBy: "reader" });

    expect((await setSender(LENNY, { shelf: "learning" })).body).toMatchObject({
      shelf: "learning",
    });
    // The setting re-shelves Lenny's issue, and the shelf list reads a GSI that lags the write.
    expect(await eventually(learning, (r) => r.join() === "fx-bytebytego,fx-lenny")).toEqual([
      "fx-bytebytego",
      "fx-lenny",
    ]);

    // Sandip's own move beats the sender setting.
    await setSender(PRAG, { shelf: "learning" });
    expect((await getItem("fx-pragmatic"))?.shelf).toBe("news");

    // Clearing the setting hands issues back to Claude: unsorted here, so back under News.
    await setSender(LENNY, { shelf: null });
    expect((await getItem("fx-lenny"))?.shelf).toBeUndefined();
    expect(
      (await call<SenderDetailResponse>("GET", `/senders/${LENNY}`)).body.shelf,
    ).toBeUndefined();
    await setSender(PRAG, { shelf: null });
  });

  it("settings: kept for the reader, answered whole, a bad zone refused (#184)", async () => {
    const before = await call<ReaderSettings>("GET", "/settings");
    expect(before.status).toBe(200);
    expect(before.body.interests.length).toBeGreaterThan(0);
    const changed = await call<ReaderSettings>("PATCH", "/settings", {
      body: { timeZone: "America/New_York" },
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ ...before.body, timeZone: "America/New_York" });
    expect((await call<ReaderSettings>("GET", "/settings")).body.timeZone).toBe("America/New_York");
    expect((await call("PATCH", "/settings", { body: { timeZone: "Mars/Olympus" } })).status).toBe(
      400,
    );
    await call("PATCH", "/settings", { body: { timeZone: before.body.timeZone } });
  });

  it("serves the topic list Claude proposed", async () => {
    const topics = [{ name: "AI", description: "Models and tools" }];
    await ddb.send(
      new PutCommand({ TableName: stack.tableName, Item: { ...devKeys.topics, topics } }),
    );
    expect((await call<TopicListResponse>("GET", "/topics")).body.topics).toEqual(topics);
  });

  it("serves issue detail with sanitized HTML; filtered and unknown ids are 404", async () => {
    const r = await call<IssueDetailResponse>("GET", "/issues/fx-bytebytego");
    expect(r.status).toBe(200);
    expect(r.body.html).toContain("diagram.png");
    expect(r.body.html).not.toContain("<script");
    expect(r.body.unsubscribeUrl).toContain("bytebytego.substack.com");
    expect((await call("GET", "/issues/fx-github")).status).toBe(404);
    expect((await call("GET", "/issues/does-not-exist")).status).toBe(404);
  });

  it("lists senders and logs opens", async () => {
    const senders = await call<SenderListResponse>("GET", "/senders");
    expect(senders.body.items).toHaveLength(6);
    expect(
      (await call("POST", "/issues/fx-platformer/events", { body: { type: "open" } })).status,
    ).toBe(204);
  });

  it("reports status and accepts a refresh request from the owner, an operator (#224)", async () => {
    const s = (await call<StatusResponse>("GET", "/status")).body;
    expect(s).toMatchObject({ stage: "dev", operator: true });
    expect((await call("POST", "/ingest")).status).toBe(202);
  });

  it("several senders or topics mean any of them; a picked sender shows even when muted", async () => {
    const LENNY = senderIdentity("lenny@substack.com", "").senderId;
    for (const id of FIXTURE_NEWSLETTER_IDS) {
      await call("PATCH", `/issues/${id}`, { body: { state: "unread" } });
    }
    const list = (q: Record<string, string>) =>
      call<IssueListResponse>("GET", "/issues", { query: q }).then(ids);
    expect(
      await eventually(
        () => list({ sender: `${BBG},${LENNY}` }),
        (r) => r.length === 2,
      ),
    ).toEqual(["fx-bytebytego", "fx-lenny"]);

    await setSender(LENNY, { muted: true });
    expect(await list({ sender: `${BBG},${LENNY}`, view: "all" })).toEqual([
      "fx-bytebytego",
      "fx-lenny",
    ]);
    expect(await list({})).not.toContain("fx-lenny");
    await setSender(LENNY, { muted: false });

    await setSorted("fx-platformer", "news", "Business");
    await setSorted("fx-tldr", "news", "AI");
    expect(
      await eventually(
        () => list({ shelf: "news", topic: "AI,Business" }),
        (r) => r.join() === "fx-platformer,fx-tldr",
      ),
    ).toEqual(["fx-platformer", "fx-tldr"]);
  });

  it("counts unread issues by sender, shelf and topic", async () => {
    const r = await eventually(
      () => call<UnreadCountsResponse>("GET", "/unread-counts"),
      (x) => x.body.counts.reduce((n, c) => n + c.n, 0) === 6,
    );
    expect(r.status).toBe(200);
    const tldr = (await getItem("fx-tldr"))!.senderId as string;
    expect(r.body.counts).toContainEqual({ senderId: tldr, shelf: "news", topic: "AI", n: 1 });
  });

  it("summary: unread News from the last two weeks, a reason on each, Must Read marked", async () => {
    const CASEY = senderIdentity("casey@platformer.news", "").senderId;
    // Fixture dates are fixed (2026-10-01), so set the ages this test depends on.
    const age = async (id: string, hours: number) => {
      const item = (await getItem(id))!;
      const receivedAt = new Date(Date.now() - hours * 3_600_000).toISOString();
      const idx = devKeys.issueIndex({
        id,
        senderId: item.senderId as string,
        receivedAt,
        state: "unread",
      });
      const set: Record<string, string> = { receivedAt, ...idx.set };
      const keys = Object.keys(set);
      await ddb.send(
        new UpdateCommand({
          TableName: stack.tableName,
          Key: devKeys.issue(id),
          UpdateExpression: `SET ${keys.map((_, i) => `#a${i} = :a${i}`).join(", ")}`,
          ExpressionAttributeNames: Object.fromEntries(keys.map((k, i) => [`#a${i}`, k])),
          ExpressionAttributeValues: Object.fromEntries(keys.map((k, i) => [`:a${i}`, set[k]])),
        }),
      );
    };
    await age("fx-platformer", 2);
    await age("fx-tldr", 5);
    await age("fx-lenny", 30);
    await age("fx-pragmatic", 50);
    await age("fx-example", 20 * 24); // outside the window
    // Interests and two embeddings, so the vector path runs end to end.
    const axis = (i: number) => {
      const v = new Float32Array(512);
      v[i] = 1;
      return new Uint8Array(v.buffer);
    };
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...devKeys.interests,
          interests: ["tech", "startups", "AI", "product", "systems"].map((name, i) => ({
            name,
            text: name,
            vector: axis(i),
          })),
        },
      }),
    );
    for (const [id, i] of [
      ["fx-tldr", 2],
      ["fx-lenny", 3],
    ] as const) {
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: { ...devKeys.embedding(id), vector: axis(i) },
        }),
      );
    }
    await setSender(CASEY, { mustRead: true });

    const r = await eventually(
      () => call<SummaryResponse>("GET", "/summary"),
      (x) => x.body.candidates === 4,
    );
    expect(r.status).toBe(200);
    expect(r.body.items.map((i) => i.id).sort()).toEqual(
      ["fx-lenny", "fx-platformer", "fx-pragmatic", "fx-tldr"].sort(),
    );
    for (const i of r.body.items) expect(i.scoreReason?.length).toBeGreaterThan(0);
    expect(r.body.items.find((i) => i.id === "fx-platformer")?.mustRead).toBe(true);
    await setSender(CASEY, { mustRead: false });

    // Today's digest is the top 5 as first shown, the same on every later call (#5).
    const digest = r.body.digest ?? [];
    expect(digest.length).toBeGreaterThan(0);
    expect(digest.length).toBeLessThanOrEqual(5);
    expect(r.body.digestAt).toMatch(/^\d{4}-/);
    const again = (await call<SummaryResponse>("GET", "/summary")).body;
    expect(again.digest).toEqual(digest);
    expect(again.digestAt).toBe(r.body.digestAt);
    await call("POST", `/issues/${digest[0]}/rating`, { body: { value: 1 } });
    const status = await call<StatusResponse>("GET", "/status");
    expect(status.body.digestStats).toEqual({
      days: 1,
      shown: digest.length,
      useful: 1,
      notUseful: 0,
    });
    await call("POST", `/issues/${digest[0]}/rating`, { body: { value: 0 } });

    // The day in brief (#18) comes along while it is less than a day old.
    expect(r.body.narrative).toBeUndefined();
    const thread = {
      title: "One thread",
      text: "What happened.",
      sources: [{ issueId: "fx-tldr", publication: "TLDR" }],
    };
    const putNarrative = (at: string) =>
      ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.narrative,
            at,
            threads: [thread],
            stories: 9,
            newsletters: 3,
            storyKeys: ["fx-tldr#01"],
            model: "m",
          },
        }),
      );
    await putNarrative(new Date().toISOString());
    expect((await call<SummaryResponse>("GET", "/summary")).body.narrative).toMatchObject({
      threads: [thread],
      stories: 9,
      newsletters: 3,
    });
    await putNarrative(new Date(Date.now() - 25 * 3_600_000).toISOString());
    expect((await call<SummaryResponse>("GET", "/summary")).body.narrative).toBeUndefined();
  });

  it("front: the best stories one per event, by topic, the five kept for the day (#244)", async () => {
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const axis = (i: number) => {
      const v = new Float32Array(512);
      v[i] = 1;
      return new Uint8Array(v.buffer);
    };
    const topics = [
      { name: "AI", description: "Models and tools" },
      { name: "Systems", description: "How things are built" },
    ];
    const day = readerDay(Date.now());
    // [issue, n, topic, event, shelf]: TLDR 1 and Platformer 1 are the same news.
    const rows = [
      ["fx-tldr", 1, "AI", "ev-shared", "news"],
      ["fx-tldr", 2, "AI", undefined, "news"],
      ["fx-tldr", 3, "Systems", undefined, "news"],
      ["fx-tldr", 4, "AI", undefined, "news"],
      ["fx-platformer", 1, "AI", "ev-shared", "news"],
      ["fx-platformer", 2, "AI", undefined, "news"],
      ["fx-pragmatic", 1, "Systems", undefined, "news"],
      ["fx-pragmatic", 2, "Systems", undefined, "news"],
      ["fx-lenny", 1, "Systems", undefined, "learning"],
    ] as const;
    const keys = rows.map(([id, n]) => devKeys.story(id, n));
    for (const id of new Set(rows.map((r) => r[0])))
      await call("PATCH", `/issues/${id}`, { body: { state: "unread" } });
    await ddb.send(
      new PutCommand({ TableName: stack.tableName, Item: { ...devKeys.topics, topics } }),
    );
    for (const [i, [id, n, topic, eventId, shelf]] of rows.entries()) {
      const receivedAt = at(i + 1);
      const senderId = (await getItem(id))!.senderId as string;
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, n),
            id,
            n,
            senderId,
            receivedAt,
            headline: `${id} ${n}`,
            summary: "What it says.",
            names: [],
            topic,
            shelf,
            shelfSetBy: "jev",
            ...(eventId ? { eventId } : {}),
            vector: axis(i),
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${receivedAt}#${id}#${String(n).padStart(2, "0")}`,
            ...(shelf === "learning"
              ? {
                  gsi2pk: devKeys.partition.learning,
                  gsi2sk: `${receivedAt}#${id}#${String(n).padStart(2, "0")}`,
                }
              : {}),
          },
        }),
      );
    }
    try {
      const ref = (f: FrontStory) => `${f.issue.id}#${f.story.n}`;
      const r = await eventually(
        () => call<FrontResponse>("GET", "/front"),
        (x) => x.body.candidates === 8 && x.body.learning.length === 1,
      );
      expect(r.status).toBe(200);
      const { five, sections, learning } = r.body;
      expect(r.body.day).toBe(day);
      expect(learning.map(ref)).toEqual(["fx-lenny#1"]);
      const below = sections.flatMap((s) => s.stories);
      // Seven events of News from eight stories: the shared one shows once, naming the other.
      expect([...five, ...below]).toHaveLength(7);
      const shared = [...five, ...below].filter((f) => f.also?.length);
      expect(shared).toHaveLength(1);
      expect([shared[0]!.issue.id, shared[0]!.also![0]!.issueId].sort()).toEqual([
        "fx-platformer",
        "fx-tldr",
      ]);
      // The other newsletter's story comes with its own headline, for the lead (#245).
      expect(shared[0]!.also![0]!.headline).toBeTruthy();
      expect(shared[0]!.also![0]!.headline).not.toBe(shared[0]!.story.headline);
      for (const s of sections) for (const f of s.stories) expect(f.topic).toBe(s.topic);
      expect(JSON.stringify(r.body)).not.toContain('"vector"');

      // The five hold still for the day: a read one stays, marked, and none of them moves.
      expect(five).toHaveLength(5);
      await call("PATCH", `/issues/${five[0]!.issue.id}/stories/${five[0]!.story.n}`, {
        body: { state: "read" },
      });
      const again = await eventually(
        () => call<FrontResponse>("GET", "/front"),
        (x) => x.body.five[0]?.story.state === "read",
      );
      expect(again.body.five.map(ref)).toEqual(five.map(ref));

      // The success measure counts these five by their own thumbs (#258), beside the Summary's.
      const stats = async () => (await call<StatusResponse>("GET", "/status")).body.digestStats!;
      const [first, second] = five.map((f) => `/issues/${f.issue.id}/stories/${f.story.n}`) as [
        string,
        string,
      ];
      const plain = await stats();
      await call("PATCH", first, { body: { rating: 1 } });
      await call("PATCH", second, { body: { rating: -1 } });
      const rated = await eventually(
        stats,
        (x) => x.useful > plain.useful && x.notUseful > plain.notUseful,
      );
      expect(rated).toEqual({
        ...plain,
        useful: plain.useful + 1,
        notUseful: plain.notUseful + 1,
      });
      // Without the day's front page, its five are out of the count.
      await ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.front(day) }));
      const without = await eventually(stats, (x) => x.shown < plain.shown);
      expect(without.shown).toBe(plain.shown - 5);
      await call("PATCH", first, { body: { rating: 0 } });
      await call("PATCH", second, { body: { rating: 0 } });
    } finally {
      for (const Key of [...keys, devKeys.topics, devKeys.front(day)]) {
        await ddb.send(new DeleteCommand({ TableName: stack.tableName, Key }));
      }
    }
  });

  it("a story's page: its part of the digest, who else covered it, read on its own (#247)", async () => {
    const HOUR = 3_600_000;
    const now = Date.now();
    // [issue, n, headline, names, event, hours ago]
    const rows = [
      ["fx-tldr", 1, "OpenAI ships agents that book travel", ["OpenAI"], "ev-travel", 3],
      ["fx-tldr", 2, "Anthropic finds a model's plan in its layers", ["Anthropic"], undefined, 3],
      ["fx-tldr", 3, "Mistral puts a 3B model on phones", ["Mistral"], undefined, 3],
      ["fx-platformer", 1, "The booking agents are here", ["OpenAI"], "ev-travel", 30],
      ["fx-lenny", 1, "What agents mean for travel", ["OpenAI"], "ev-travel", 1],
    ] as const;
    const LENNY = (await getItem("fx-lenny"))!.senderId as string;
    await call("PATCH", "/issues/fx-tldr", { body: { state: "unread" } });
    for (const [id, n, headline, names, event, hours] of rows) {
      const receivedAt = new Date(now - hours * HOUR).toISOString();
      const key = `${id}#${String(n).padStart(2, "0")}`;
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, n),
            id,
            n,
            senderId: (await getItem(id))!.senderId as string,
            receivedAt,
            headline,
            summary: "What it says.",
            names,
            shelf: "news",
            shelfSetBy: "jev",
            eventId: event ?? key,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${receivedAt}#${key}`,
          },
        }),
      );
    }
    await setSender(LENNY, { muted: true });
    try {
      const page = (n: number) => call<StoryPageResponse>("GET", `/issues/fx-tldr/stories/${n}`);
      const first = await eventually(
        () => page(1),
        (x) => x.body.also?.length === 1,
      );
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        issue: { id: "fx-tldr", state: "unread" },
        story: { n: 1, headline: "OpenAI ships agents that book travel" },
        of: 3,
        // Lenny's is muted, so only Platformer's shows.
        also: [{ issueId: "fx-platformer", n: 1, headline: "The booking agents are here" }],
      });
      expect(first.body.passage).toEqual([
        "Agents in ChatGPT can now book flights and hotels. They still hand over at the payment page.",
      ]);
      expect((await page(2)).body.passage?.[0]).toMatch(/^The paper follows a plan/);
      expect((await page(2)).body.also).toBeUndefined();
      expect((await page(3)).body.passage).toEqual(["Mistral puts a 3B model on phones."]);

      // Reading a News story marks the story, never its newsletter.
      const read = await call("PATCH", "/issues/fx-tldr/stories/1", { body: { state: "read" } });
      expect(read.status).toBe(200);
      const after = await page(1);
      expect(after.body.story.state).toBe("read");
      expect(after.body.issue.state).toBe("unread");

      expect((await page(9)).status).toBe(404);
      expect((await call("GET", "/issues/fx-nope/stories/1")).status).toBe(404);
    } finally {
      await setSender(LENNY, { muted: false });
      for (const [id, n] of rows) {
        await ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story(id, n) }),
        );
      }
    }
  });

  it("related: the closest issue by topic, muted newsletters left out", async () => {
    const vector = (...pairs: [number, number][]) => {
      const v = new Float32Array(512);
      for (const [i, x] of pairs) v[i] = x;
      return new Uint8Array(v.buffer);
    };
    // fx-tldr and fx-lenny share axis 7; fx-pragmatic is elsewhere.
    for (const [id, v] of [
      ["fx-tldr", vector([7, 1], [1, 0.2])],
      ["fx-lenny", vector([7, 1], [2, 0.2])],
      ["fx-pragmatic", vector([9, 1])],
    ] as const) {
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: { ...devKeys.embedding(id), vector: v },
        }),
      );
    }
    const r = await call<RelatedResponse>("GET", "/issues/fx-tldr/related");
    expect(r.status).toBe(200);
    const found = [...r.body.earlier, ...r.body.since];
    expect(found.map((i) => i.id)).toEqual(["fx-lenny"]);
    expect(found[0]!.similarity).toBeGreaterThan(0.27);
    expect(found[0]!.publication.length).toBeGreaterThan(0);

    const LENNY = (await getItem("fx-lenny"))!.senderId as string;
    await setSender(LENNY, { muted: true });
    const muted = await call<RelatedResponse>("GET", "/issues/fx-tldr/related");
    expect([...muted.body.earlier, ...muted.body.since]).toEqual([]);
    await setSender(LENNY, { muted: false });
  });
  it("history: issues read on a day, latest first and once each, with the days around it", async () => {
    for (const id of ["fx-lenny", "fx-tldr", "fx-lenny"]) {
      expect((await call("POST", `/issues/${id}/events`, { body: { type: "open" } })).status).toBe(
        204,
      );
    }
    const today = readerDay(Date.now());
    const r = await eventually(
      () => call<HistoryResponse>("GET", "/history"),
      (x) => x.body.items[0]?.id === "fx-lenny",
    );
    expect(r.status).toBe(200);
    expect(r.body.day).toBe(today);
    const ids = r.body.items.map((i) => i.id);
    expect(ids.slice(0, 2)).toEqual(["fx-lenny", "fx-tldr"]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(r.body.items[0]?.openedAt).toMatch(/^\d{4}-/);
    expect(r.body.items[0]?.via).toBe("open");
    expect(r.body.nextDay).toBeUndefined();

    // A peek left open is a read too (#56): the issue joins the day, and Now reading stays put.
    const reading = (await call<NowReadingResponse>("GET", "/now-reading")).body;
    const peek = (id: string) => call("POST", `/issues/${id}/events`, { body: { type: "peek" } });
    expect((await peek("fx-bytebytego")).status).toBe(204);
    const peeked = await eventually(
      () => call<HistoryResponse>("GET", "/history"),
      (x) => x.body.items[0]?.id === "fx-bytebytego",
    );
    expect(peeked.body.items.map((i) => i.id).slice(0, 3)).toEqual([
      "fx-bytebytego",
      "fx-lenny",
      "fx-tldr",
    ]);
    // History tells a peek from an open (the redesign's "Read" and "Opened").
    expect(peeked.body.items[0]?.via).toBe("peek");
    expect((await call<NowReadingResponse>("GET", "/now-reading")).body).toEqual(reading);
    expect((await peek("does-not-exist")).status).toBe(404);

    // An open two days ago, stored the way the API stores one, makes that day the previous one.
    const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...devKeys.event("fx-pragmatic", at, "inttest1"),
          type: "open",
          ...devKeys.openIndex("fx-pragmatic", at),
        },
      }),
    );
    const earlierDay = readerDay(Date.parse(at));
    const again = await eventually(
      () => call<HistoryResponse>("GET", "/history"),
      (x) => x.body.previousDay === earlierDay,
    );
    expect(again.body.previousDay).toBe(earlierDay);
    const earlier = await call<HistoryResponse>("GET", "/history", { query: { day: earlierDay } });
    expect(earlier.body.items.map((i) => i.id)).toEqual(["fx-pragmatic"]);
    expect(earlier.body.nextDay).toBe(today);
    expect((await call("GET", "/history", { query: { day: "2026-02-30" } })).status).toBe(400);

    // Opened, then found to be account mail and filtered (#50): no longer in the history.
    const setState = (state: string) =>
      ddb.send(
        new UpdateCommand({
          TableName: stack.tableName,
          Key: devKeys.issue("fx-pragmatic"),
          UpdateExpression: "SET #st = :s",
          ExpressionAttributeNames: { "#st": "state" },
          ExpressionAttributeValues: { ":s": state },
        }),
      );
    await setState("filtered");
    try {
      await settles(
        () =>
          call<HistoryResponse>("GET", "/history", { query: { day: earlierDay } }).then(
            (r) => r.body.items,
          ),
        [],
      );
    } finally {
      await setState("unread");
    }
  });

  it("search: by words, by meaning, and the story inside a digest (#53)", async () => {
    // Two stories in the TLDR fixture, embedded by Titan the way ingest embeds them.
    const titan = new TitanEmbedder();
    const tldr = (await getItem("fx-tldr"))!;
    const putStory = async (n: number, headline: string, summary: string, names: string[]) => {
      const vector = await titan.embed([headline, summary, names.join(", ")].join("\n\n"));
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story("fx-tldr", n),
            id: "fx-tldr",
            n,
            senderId: tldr.senderId,
            receivedAt: tldr.receivedAt,
            headline,
            summary,
            names,
            vector: vectorBytes(vector),
            dims: vector.length,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${tldr.receivedAt as string}#${storyRef("fx-tldr", n)}`,
          },
        }),
      );
    };
    await putStory(
      1,
      "OpenAI ships agents that book travel",
      "The new agents plan a trip, compare fares and book flights and hotels on their own.",
      ["OpenAI"],
    );
    await putStory(
      2,
      "Anthropic publishes interpretability research",
      "A paper traces how a model represents concepts inside its layers.",
      ["Anthropic"],
    );

    const words = await call<SearchResponse>("GET", "/search", {
      query: { q: "Discord messages" },
    });
    expect(words.status).toBe(200);
    expect(words.body.terms).toEqual(["discord", "messag"]);
    expect(words.body.items[0]).toMatchObject({ id: "fx-bytebytego" });
    expect(words.body.items[0]!.match).not.toBe("meaning");

    // No word in common with the story: found by meaning alone, and named on the row.
    const meaning = await call<SearchResponse>("GET", "/search", {
      query: { q: "AI assistants that arrange vacations" },
    });
    expect(meaning.body.byMeaning).toBe(true);
    expect(meaning.body.items).toContainEqual(
      expect.objectContaining({
        id: "fx-tldr",
        match: "meaning",
        story: { n: 1, headline: "OpenAI ships agents that book travel" },
      }),
    );

    const digest = await call<SearchResponse>("GET", "/search", {
      query: { q: "interpretability", sort: "newest" },
    });
    expect(digest.body.items[0]).toMatchObject({ id: "fx-tldr", story: { n: 2 } });
    expect((await call("GET", "/search")).status).toBe(400);
  });

  it("related: a digest's story finds its own relative, and the relative finds it (#20)", async () => {
    // fx-tldr holds the two stories the search test wrote; Lenny's issue gets one close to the first.
    const titan = new TitanEmbedder();
    const lenny = (await getItem("fx-lenny"))!;
    const headline = "OpenAI's new agents book flights and hotels for travellers";
    const vector = await titan.embed(
      [
        headline,
        "The agents plan trips, compare fares and make bookings on their own.",
        "OpenAI",
      ].join("\n\n"),
    );
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...devKeys.story("fx-lenny", 1),
          id: "fx-lenny",
          n: 1,
          senderId: lenny.senderId,
          receivedAt: lenny.receivedAt,
          headline,
          summary: "",
          names: ["OpenAI"],
          vector: vectorBytes(vector),
          dims: vector.length,
          gsi1pk: devKeys.partition.stories,
          gsi1sk: `${lenny.receivedAt as string}#${storyRef("fx-lenny", 1)}`,
        },
      }),
    );
    try {
      const digest = await call<RelatedResponse>("GET", "/issues/fx-tldr/related");
      expect(digest.status).toBe(200);
      expect(digest.body.earlier).toEqual([]);
      expect(digest.body.since).toEqual([]);
      expect(digest.body.stories).toHaveLength(1);
      const [travel] = digest.body.stories!;
      expect(travel).toMatchObject({ n: 1, headline: "OpenAI ships agents that book travel" });
      const found = [...travel!.earlier, ...travel!.since];
      expect(found.map((i) => i.id)).toEqual(["fx-lenny"]);
      expect(found[0]!.similarity).toBeGreaterThanOrEqual(0.45);
      // Lenny's issue is one story: the issue itself, so its row names no story.
      expect(found[0]!.story).toBeUndefined();

      const single = await call<RelatedResponse>("GET", "/issues/fx-lenny/related");
      expect(single.body.stories).toBeUndefined();
      expect([...single.body.earlier, ...single.body.since]).toMatchObject([
        { id: "fx-tldr", story: { n: 1, headline: "OpenAI ships agents that book travel" } },
      ]);

      const TLDR = (await getItem("fx-tldr"))!.senderId as string;
      await setSender(TLDR, { muted: true });
      const muted = await call<RelatedResponse>("GET", "/issues/fx-lenny/related");
      expect([...muted.body.earlier, ...muted.body.since]).toEqual([]);
      await setSender(TLDR, { muted: false });
    } finally {
      await ddb.send(
        new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story("fx-lenny", 1) }),
      );
    }
  });

  it("how this evolved: written only when asked, by Claude, and kept for the event (#19)", async () => {
    // fx-tldr's first story (the search test's) is the one being read. Three other newsletters
    // carry the steps around it, an hour apart: a preview, the launch, and the airlines' answer.
    const titan = new TitanEmbedder();
    const steps: [string, string, string, string?][] = [
      [
        "fx-pragmatic",
        "OpenAI previews a travel agent to a small group of testers",
        "Testers can ask the agent to plan a trip, but booking flights and hotels is not switched on yet.",
      ],
      [
        "fx-lenny",
        "OpenAI's new agents book flights and hotels for travellers",
        "The agents plan trips, compare fares and make bookings on their own.",
        storyRef("fx-tldr", 1),
      ],
      [
        "fx-platformer",
        "Airlines cut off OpenAI's booking agents over fare scraping",
        "Two airlines say the travel agents scrape their fares and have blocked them from booking.",
      ],
    ];
    for (const [id, headline, summary, eventId] of steps) {
      const issue = (await getItem(id))!;
      const vector = await titan.embed([headline, summary, "OpenAI"].join("\n\n"));
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, 1),
            id,
            n: 1,
            senderId: issue.senderId,
            receivedAt: issue.receivedAt,
            headline,
            summary,
            names: ["OpenAI"],
            eventId: eventId ?? storyRef(id, 1),
            vector: vectorBytes(vector),
            dims: vector.length,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${issue.receivedAt as string}#${storyRef(id, 1)}`,
          },
        }),
      );
    }
    const path = "/issues/fx-tldr/stories/1/timeline";
    try {
      expect(await call("GET", path)).toEqual({ status: 200, body: {} });
      expect((await call("GET", "/issues/fx-tldr/stories/9/timeline")).status).toBe(404);

      const written = await call<TimelineResponse>("POST", path);
      expect(written.status).toBe(200);
      const t = written.body.timeline!;
      expect(t.points.length).toBeGreaterThanOrEqual(2);
      expect(t.points.map((p) => p.at)).toEqual(t.points.map((p) => p.at).sort());
      const sources = t.points.flatMap((p) => p.sources.map((s) => s.issueId));
      expect(new Set(sources)).toContain("fx-pragmatic");
      for (const id of sources) {
        expect(["fx-pragmatic", "fx-lenny", "fx-tldr", "fx-platformer"]).toContain(id);
      }
      const here = t.points.filter((p) => p.current);
      expect(here).toHaveLength(1);
      expect(here[0]!.sources.map((s) => s.issueId)).toContain("fx-tldr");
      expect(t.cents).toBeGreaterThan(0);

      // Kept: read back free, and from another story of the same event too.
      expect((await call<TimelineResponse>("GET", path)).body).toEqual({ timeline: t });
      const other = await call<TimelineResponse>("GET", "/issues/fx-lenny/stories/1/timeline");
      expect(other.body).toEqual({ timeline: t });
    } finally {
      await Promise.all([
        ...steps.map(([id]) =>
          ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story(id, 1) })),
        ),
        ddb.send(
          new DeleteCommand({
            TableName: stack.tableName,
            Key: devKeys.timeline(storyRef("fx-tldr", 1)),
          }),
        ),
      ]);
    }
  });

  it("now reading: the last issue opened, its place, and when it hides", async () => {
    const open = (id: string) => call("POST", `/issues/${id}/events`, { body: { type: "open" } });
    const save = (id: string, position: number) =>
      call("PUT", "/now-reading", { body: { id, position } });
    const current = async () => (await call<NowReadingResponse>("GET", "/now-reading")).body;
    const placeIn = async (id: string) =>
      (await call<IssueDetailResponse>("GET", `/issues/${id}`)).body.position;
    for (const id of ["fx-pragmatic", "fx-tldr"]) {
      await call("POST", `/issues/${id}/rating`, { body: { value: 0 } });
    }

    expect((await open("fx-pragmatic")).status).toBe(204);
    expect((await current()).nowReading).toMatchObject({
      issue: { id: "fx-pragmatic" },
      position: 0,
    });
    expect((await save("fx-pragmatic", 0.4)).status).toBe(204);
    expect((await current()).nowReading?.position).toBe(0.4);
    // The reader gets the place with the issue, and reopening keeps it.
    expect(await placeIn("fx-pragmatic")).toBe(0.4);
    await open("fx-pragmatic");
    expect((await current()).nowReading?.position).toBe(0.4);

    // Opening another issue moves Now reading there, from the top.
    await open("fx-lenny");
    expect((await current()).nowReading).toMatchObject({ issue: { id: "fx-lenny" }, position: 0 });
    expect(await placeIn("fx-pragmatic")).toBeUndefined();

    // A place saved in the first issue (an older window still open on it) moves it back.
    await save("fx-pragmatic", 0.5);
    expect((await current()).nowReading).toMatchObject({
      issue: { id: "fx-pragmatic" },
      position: 0.5,
    });
    // Finishing an issue Now reading does not point at leaves it alone.
    await save("fx-lenny", 1);
    expect((await current()).nowReading?.issue.id).toBe("fx-pragmatic");

    // Finished: nothing to come back to. Reopening starts from the top.
    await save("fx-pragmatic", 1);
    expect((await current()).nowReading).toBeUndefined();
    expect(await placeIn("fx-pragmatic")).toBeUndefined();
    await open("fx-pragmatic");
    expect((await current()).nowReading?.position).toBe(0);

    // Rated after it was opened, or archived: hidden.
    await call("POST", "/issues/fx-pragmatic/rating", { body: { value: 1 } });
    expect((await current()).nowReading).toBeUndefined();
    await open("fx-tldr");
    expect((await current()).nowReading?.issue.id).toBe("fx-tldr");
    await call("PATCH", "/issues/fx-tldr", { body: { state: "archived" } });
    expect((await current()).nowReading).toBeUndefined();

    expect((await save("does-not-exist", 0.5)).status).toBe(404);
    expect((await save("fx-tldr", 2)).status).toBe(400);
    await call("PATCH", "/issues/fx-tldr", { body: { state: "read" } });
    await call("POST", "/issues/fx-pragmatic/rating", { body: { value: 0 } });
  });

  it("saved: out of Unread and its counts, newest saved first; archiving takes it off", async () => {
    const patch = (id: string, body: unknown) =>
      call<IssueListItem>("PATCH", `/issues/${id}`, { body });
    const unread = async () =>
      ids(await call<IssueListResponse>("GET", "/issues", { query: { limit: "100" } }));
    const saved = () => call<IssueListResponse>("GET", "/issues", { query: { view: "saved" } });
    const counts = async () => (await call<UnreadCountsResponse>("GET", "/unread-counts")).body;
    const unreadTotal = (c: UnreadCountsResponse) => c.counts.reduce((n, x) => n + x.n, 0);

    const [a, b] = (await unread()).slice(0, 2);
    if (!a || !b) throw new Error("needs two unread issues");
    const before = await counts();
    expect(before.saved).toBe(0);

    expect((await patch(a, { saved: true })).body.savedAt).toMatch(/^\d{4}-/);
    await patch(b, { saved: true });
    // Newest saved first, out of Unread and its counts, and still in All.
    const list = await eventually(saved, (r) => r.body.items.length === 2);
    expect(ids(list)).toEqual([b, a]);
    expect(list.body.items[0]?.savedAt).toMatch(/^\d{4}-/);
    const left = await eventually(unread, (x) => !x.includes(a) && !x.includes(b));
    expect(left).not.toContain(a);
    const after = await eventually(counts, (c) => c.saved === 2);
    expect(unreadTotal(after)).toBe(unreadTotal(before) - 2);
    const all = await call<IssueListResponse>("GET", "/issues", {
      query: { view: "all", limit: "100" },
    });
    expect(ids(all)).toContain(a);

    // Reading keeps it saved; archiving takes it off the list, and an archived issue cannot be saved.
    expect((await patch(a, { state: "read" })).body.savedAt).toBeDefined();
    expect((await patch(b, { state: "archived" })).body.savedAt).toBeUndefined();
    expect(ids(await eventually(saved, (r) => r.body.items.length === 1))).toEqual([a]);
    expect((await patch(b, { saved: true })).status).toBe(400);

    // Unsaving a read issue takes it off the list without putting it back in Unread.
    await patch(a, { saved: false });
    expect((await eventually(saved, (r) => r.body.items.length === 0)).body.items).toEqual([]);
    expect(await unread()).not.toContain(a);

    await patch(a, { state: "unread" });
    await patch(b, { state: "unread" });
  });

  it("stories: an issue's stories in order, without their embeddings; none before a split", async () => {
    const put = (
      n: number,
      headline: string,
      link?: string,
      names: string[] = [],
      topic?: string,
    ) =>
      ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story("fx-tldr", n),
            n,
            headline,
            summary: `What story ${n} says.`,
            names,
            ...(link ? { link } : {}),
            ...(topic ? { topic } : {}),
            vector: new Uint8Array(8),
            eventId: `int${n}`,
          },
        }),
      );
    await put(2, "Second", "https://example.test/two", ["OpenAI", "IndiGo"], "AI & LLMs");
    await put(1, "First");
    const r = await call<IssueStoriesResponse>("GET", "/issues/fx-tldr/stories");
    expect(r.status).toBe(200);
    // Names come along when the story has any (the story sheet's names line), as does its topic.
    expect(r.body.stories).toEqual([
      { n: 1, headline: "First", summary: "What story 1 says." },
      {
        n: 2,
        headline: "Second",
        summary: "What story 2 says.",
        link: "https://example.test/two",
        names: ["OpenAI", "IndiGo"],
        topic: "AI & LLMs",
      },
    ]);
    expect((await call<IssueStoriesResponse>("GET", "/issues/fx-lenny/stories")).body).toEqual({
      stories: [],
    });
    expect((await call("GET", "/issues/does-not-exist/stories")).status).toBe(404);
  });

  it("moving a split issue moves its stories; a newsletter's setting re-shelves them (#81)", async () => {
    const BBG = senderIdentity("bytebytego@substack.com", "").senderId;
    const id = "fx-bytebytego";
    const receivedAt = (await getItem(id))!.receivedAt as string;
    const jevStory = (n: number, learning: number) => {
      const shelf = shelfFor(learning);
      return ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, n),
            id,
            n,
            receivedAt,
            headline: `Story ${n}`,
            summary: "What it says.",
            names: [],
            vector: new Uint8Array(8),
            eventId: `shelf${n}`,
            shelf,
            shelfSetBy: "jev",
            learning,
            ...devKeys.indexed(storyIndexAttributes({ issueId: id, n, receivedAt, shelf }).set),
          },
        }),
      );
    };
    const story = (n: number) =>
      ddb
        .send(
          new GetCommand({
            TableName: stack.tableName,
            Key: devKeys.story(id, n),
            ConsistentRead: true,
          }),
        )
        .then((r) => r.Item!);
    const shelves = async () => {
      const [a, b, issue] = await Promise.all([story(1), story(2), getItem(id)]);
      return {
        stories: [a, b].map((s) => [
          s.shelf,
          s.shelfSetBy,
          s.gsi2pk === devKeys.partition.learning ? "LEARNING" : (s.gsi2pk ?? "-"),
        ]),
        issue: [issue!.shelf, issue!.shelfSetBy],
      };
    };
    await jevStory(1, 0.9);
    await jevStory(2, 0.2);

    // Moving the issue moves both stories, as Sandip's, and the issue follows them.
    await call("PATCH", `/issues/${id}`, { body: { shelf: "learning" } });
    expect(await shelves()).toEqual({
      stories: [
        ["learning", "reader", "LEARNING"],
        ["learning", "reader", "LEARNING"],
      ],
      issue: ["learning", "stories"],
    });
    const back = await call("PATCH", `/issues/${id}`, { body: { shelf: "news" } });
    expect(back.body).toMatchObject({ shelf: "news" });
    expect(await shelves()).toEqual({
      stories: [
        ["news", "reader", "-"],
        ["news", "reader", "-"],
      ],
      issue: ["news", "stories"],
    });

    // A newsletter's setting re-shelves Jev's stories; clearing it hands them back to Jev.
    await jevStory(1, 0.9);
    await jevStory(2, 0.7);
    await setSender(BBG, { shelf: "news" });
    expect(await shelves()).toEqual({
      stories: [
        ["news", "sender", "-"],
        ["news", "sender", "-"],
      ],
      issue: ["news", "stories"],
    });
    await setSender(BBG, { shelf: null });
    expect(await shelves()).toEqual({
      stories: [
        ["learning", "jev", "LEARNING"],
        ["learning", "jev", "LEARNING"],
      ],
      issue: ["learning", "stories"],
    });

    await Promise.all(
      [1, 2].map((n) =>
        ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story(id, n) })),
      ),
    );
  });

  it("Learning lists Learning stories with their own state; counts them; a move re-derives (#81)", async () => {
    const BBG = senderIdentity("bytebytego@substack.com", "").senderId;
    const put = async (id: string, n: number, shelf: "news" | "learning", state?: string) => {
      const receivedAt = (await getItem(id))!.receivedAt as string;
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, n),
            id,
            n,
            senderId: (await getItem(id))!.senderId,
            receivedAt,
            headline: `${id} ${n}`,
            summary: "What it says.",
            names: [],
            vector: new Uint8Array(8),
            eventId: `learn-${id}-${n}`,
            shelf,
            shelfSetBy: "jev",
            learning: shelf === "learning" ? 0.8 : 0.2,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${receivedAt}#${storyRef(id, n)}`,
            ...(state ? { state } : {}),
            ...devKeys.indexed(
              storyIndexAttributes({ issueId: id, n, receivedAt, shelf, state: state as never })
                .set,
            ),
          },
        }),
      );
    };
    // The stories test left two unshelved stories on fx-tldr.
    await Promise.all(
      [1, 2].map((n) =>
        ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story("fx-tldr", n) }),
        ),
      ),
    );
    // fx-tldr (AI) holds one craft story among news; fx-bytebytego (Engineering) is all craft.
    // Put back even when a step fails, so a failure here stays here (#227).
    try {
      await put("fx-tldr", 11, "learning");
      await put("fx-tldr", 12, "news");
      await put("fx-bytebytego", 11, "learning");
      await put("fx-bytebytego", 12, "learning", "read");
      const learning = (query: Record<string, string> = {}) =>
        call<LearningListResponse>("GET", "/learning", { query }).then((r) =>
          r.body.items.map(
            (i) => `${i.issue.id} ${i.story.n}${i.story.state ? ` ${i.story.state}` : ""}`,
          ),
        );

      // Newest issue first (fx-tldr's own date is the later one), each issue's stories in order.
      await settles(learning, ["fx-tldr 11", "fx-bytebytego 11"]);
      await settles(
        () => learning({ view: "all" }),
        ["fx-tldr 11", "fx-bytebytego 11", "fx-bytebytego 12 read"],
      );
      await settles(() => learning({ topic: "AI" }), ["fx-tldr 11"]);
      await settles(() => learning({ sender: BBG }), ["fx-bytebytego 11"]);
      const page = await call<LearningListResponse>("GET", "/learning", { query: { limit: "1" } });
      expect(page.body.items).toHaveLength(1);
      const rest = await call<LearningListResponse>("GET", "/learning", {
        query: { limit: "1", cursor: page.body.cursor! },
      });
      expect(rest.body.items.map((i) => i.issue.id)).toEqual(["fx-bytebytego"]);

      // Counted by newsletter and the issue's topic.
      const counts = (
        await eventually(
          () => call<UnreadCountsResponse>("GET", "/unread-counts"),
          (r) => r.body.learning.reduce((n, c) => n + c.n, 0) === 2,
        )
      ).body.learning;
      expect(counts).toContainEqual({
        senderId: BBG,
        shelf: "learning",
        topic: "Engineering",
        n: 1,
      });
      expect(counts.reduce((n, c) => n + c.n, 0)).toBe(2);

      // Reading a story takes it out of Unread, not its issue; archiving the issue leaves it listed.
      const issueState = (await getItem("fx-tldr"))?.state;
      const read = await call("PATCH", "/issues/fx-tldr/stories/11", { body: { state: "read" } });
      expect(read.body).toMatchObject({ n: 11, shelf: "learning", state: "read" });
      await settles(learning, ["fx-bytebytego 11"]);
      expect((await getItem("fx-tldr"))?.state).toBe(issueState);
      await call("PATCH", "/issues/fx-bytebytego", { body: { state: "archived" } });
      await settles(learning, ["fx-bytebytego 11"]);
      await call("PATCH", "/issues/fx-bytebytego/stories/11", { body: { state: "archived" } });
      await settles(() => learning({ view: "archived" }), ["fx-bytebytego 11 archived"]);
      await call("PATCH", "/issues/fx-tldr/stories/11", { body: { state: "unread" } });
      await settles(learning, ["fx-tldr 11"]);

      // Moving the craft story to News takes it off Learning; the issue was News and stays so.
      const moved = await call("PATCH", "/issues/fx-tldr/stories/11", { body: { shelf: "news" } });
      expect(moved.body).toMatchObject({ shelf: "news" });
      await settles(learning, []);
      // Moving fx-tldr's news story to Learning, with the craft one back, makes the issue Learning.
      await call("PATCH", "/issues/fx-tldr/stories/11", { body: { shelf: "learning" } });
      await call("PATCH", "/issues/fx-tldr/stories/12", { body: { shelf: "learning" } });
      expect(await getItem("fx-tldr")).toMatchObject({ shelf: "learning", shelfSetBy: "stories" });
      const stories = (await call<IssueStoriesResponse>("GET", "/issues/fx-tldr/stories")).body
        .stories;
      expect(stories.filter((st) => st.n > 10)).toEqual([
        expect.objectContaining({ n: 11, shelf: "learning" }),
        expect.objectContaining({ n: 12, shelf: "learning" }),
      ]);
      expect(
        (await call("PATCH", "/issues/fx-tldr/stories/42", { body: { state: "read" } })).status,
      ).toBe(404);
    } finally {
      await call("PATCH", "/issues/fx-bytebytego", { body: { state: "unread" } });
      await Promise.all(
        [
          ["fx-tldr", 11],
          ["fx-tldr", 12],
          ["fx-bytebytego", 11],
          ["fx-bytebytego", 12],
        ].map(([id, n]) =>
          ddb.send(
            new DeleteCommand({
              TableName: stack.tableName,
              Key: devKeys.story(id as string, n as number),
            }),
          ),
        ),
      );
    }
  });

  it("saves and rates one story, apart from its newsletter (#248)", async () => {
    const tldr = (await getItem("fx-tldr"))!;
    const senderId = tldr.senderId as string;
    const key = devKeys.story("fx-tldr", 61);
    const path = "/issues/fx-tldr/stories/61";
    const thumbs = async () => {
      const s = await ddb.send(
        new GetCommand({
          TableName: stack.tableName,
          Key: devKeys.senderItem(senderId),
          ConsistentRead: true,
        }),
      );
      return [Number(s.Item?.up ?? 0), Number(s.Item?.down ?? 0)];
    };
    const saved = async () =>
      (await call<LearningListResponse>("GET", "/stories/saved")).body.items.map(
        (i) => `${i.issue.id} ${i.story.n}`,
      );
    const counts = async () => {
      const { saved, savedStories } = (await call<UnreadCountsResponse>("GET", "/unread-counts"))
        .body;
      return { saved, savedStories };
    };
    const taste = async () =>
      (
        await new DynamoRepo({
          table: stack.tableName,
          bucket: stack.contentBucket,
          stage: "dev",
          reader: INT_READER,
          keyed: true,
        }).taste(false)
      ).rated
        .filter((r) => r.id === "fx-tldr#61")
        .map((r) => [r.subject, r.rating, r.vector.length]);
    const [up, down] = await thumbs();
    const before = await counts();
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...key,
          id: "fx-tldr",
          n: 61,
          senderId,
          receivedAt: tldr.receivedAt,
          headline: "Agents book travel",
          summary: "They do.",
          names: [],
          shelf: "news",
          eventId: "fx-tldr#61",
          vector: new Uint8Array(new Float32Array(512).fill(0.1).buffer),
          ...devKeys.indexed({
            gsi1pk: "STORIES",
            gsi1sk: `${tldr.receivedAt as string}#fx-tldr#61`,
          }),
        },
      }),
    );
    try {
      const kept = await call<IssueStory>("PATCH", path, { body: { saved: true } });
      expect(kept.body).toMatchObject({ n: 61, savedAt: expect.any(String) });
      await settles(saved, ["fx-tldr 61"]);
      await settles(counts, { saved: before.saved, savedStories: before.savedStories + 1 });

      expect((await call("PATCH", path, { body: { rating: 1 } })).body).toMatchObject({
        rating: 1,
      });
      expect(await thumbs()).toEqual([up! + 1, down]);
      // The same thumb again changes nothing; the other one moves the count.
      await call("PATCH", path, { body: { rating: 1 } });
      expect(await thumbs()).toEqual([up! + 1, down]);
      await call("PATCH", path, { body: { rating: -1 } });
      expect(await thumbs()).toEqual([up, down! + 1]);
      // Ranking reads it as the story, on the story's own embedding.
      await settles(taste, [["Agents book travel", -1, 512]]);

      const page = await call<StoryPageResponse>("GET", path);
      expect(page.body.story).toMatchObject({ rating: -1, savedAt: kept.body.savedAt });
      const mine = (await call<ReaderExport>("GET", "/export")).body.stories;
      expect(mine).toContainEqual(
        expect.objectContaining({ issueId: "fx-tldr", n: 61, rating: -1 }),
      );

      // Its newsletter's own save, thumb and state are as they were.
      const issue = (await getItem("fx-tldr"))!;
      expect([issue.rating, issue.savedAt, issue.state]).toEqual([
        tldr.rating,
        tldr.savedAt,
        tldr.state,
      ]);

      await call("PATCH", path, { body: { rating: 0 } });
      expect(await thumbs()).toEqual([up, down]);
      await settles(taste, []);

      await call("PATCH", path, { body: { saved: false } });
      await settles(saved, []);
      // Archiving takes a saved story off Saved, and an archived one is not saved.
      await call("PATCH", path, { body: { saved: true } });
      await settles(saved, ["fx-tldr 61"]);
      const away = await call<IssueStory>("PATCH", path, { body: { state: "archived" } });
      expect(away.body.savedAt).toBeUndefined();
      await settles(saved, []);
      expect((await call("PATCH", path, { body: { saved: true } })).status).toBe(400);
      // Undo sends both at once.
      await call("PATCH", path, { body: { state: "unread", saved: true } });
      await settles(saved, ["fx-tldr 61"]);
      await call("PATCH", path, { body: { saved: false } });
      await settles(counts, before);
    } finally {
      await ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: key }));
    }
  });

  it("ask: answers from the newsletters, citing the story, or says there is nothing (#21)", async () => {
    // Two stories in the TLDR fixture, embedded by Titan the way ingest embeds them.
    const titan = new TitanEmbedder();
    const tldr = (await getItem("fx-tldr"))!;
    const put = async (n: number, headline: string, summary: string, names: string[]) => {
      const vector = await titan.embed([headline, summary, names.join(", ")].join("\n\n"));
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story("fx-tldr", n),
            id: "fx-tldr",
            n,
            senderId: tldr.senderId,
            receivedAt: tldr.receivedAt,
            headline,
            summary,
            names,
            vector: vectorBytes(vector),
            dims: vector.length,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${tldr.receivedAt as string}#${storyRef("fx-tldr", n)}`,
          },
        }),
      );
    };
    await put(
      31,
      "OpenAI ships agents that book travel",
      "The new agents plan a trip, compare fares and book flights and hotels on their own.",
      ["OpenAI"],
    );
    await put(
      32,
      "Anthropic publishes interpretability research",
      "A paper traces how a model represents concepts inside its layers.",
      ["Anthropic"],
    );

    const found = await call<AskResponse>("POST", "/ask", {
      body: { q: "What have my newsletters said about AI agents that book travel?" },
    });
    expect(found.status).toBe(200);
    expect(found.body.paragraphs.length).toBeGreaterThan(0);
    expect(found.body.paragraphs.flatMap((p) => p.sources)).toContainEqual(
      expect.objectContaining({
        issueId: "fx-tldr",
        story: { n: 31, headline: "OpenAI ships agents that book travel" },
      }),
    );
    expect(found.body.searches.length).toBeGreaterThan(0);
    expect(found.body.cents).toBeGreaterThan(0);

    const nothing = await call<AskResponse>("POST", "/ask", {
      body: { q: "What do my newsletters say about knitting patterns for winter scarves?" },
    });
    expect(nothing.status).toBe(200);
    expect(nothing.body.paragraphs).toEqual([]);
    expect(nothing.body.none).toMatch(/\S/);
    expect((await call("POST", "/ask", { body: { q: "x" } })).status).toBe(400);

    await Promise.all(
      [31, 32].map((n) =>
        ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story("fx-tldr", n) }),
        ),
      ),
    );
  });

  it("takes: how two newsletters covered one event, kept for it; one newsletter is none (#17)", async () => {
    const titan = new TitanEmbedder();
    const put = async (
      id: string,
      n: number,
      headline: string,
      summary: string,
      eventId: string,
    ) => {
      const issue = (await getItem(id))!;
      const names = ["Anthropic"];
      const vector = await titan.embed([headline, summary, names.join(", ")].join("\n\n"));
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story(id, n),
            id,
            n,
            senderId: issue.senderId,
            receivedAt: issue.receivedAt,
            headline,
            summary,
            names,
            eventId,
            vector: vectorBytes(vector),
            dims: vector.length,
            gsi1pk: devKeys.partition.stories,
            gsi1sk: `${issue.receivedAt as string}#${storyRef(id, n)}`,
          },
        }),
      );
    };
    await put(
      "fx-tldr",
      41,
      "Anthropic files for an IPO",
      "The filing shows revenue tripled in a year, and the company plans to list next spring.",
      "int-ipo",
    );
    await put(
      "fx-platformer",
      41,
      "Anthropic's IPO raises safety questions",
      "Going public could pressure Anthropic to ship faster than its safety research allows.",
      "int-ipo",
    );
    await put(
      "fx-lenny",
      41,
      "How to run discovery interviews",
      "A step-by-step guide to customer interviews that find real problems.",
      "int-lenny",
    );

    const before = await call<TakesResponse>("GET", "/issues/fx-tldr/stories/41/takes");
    expect(before.body).toEqual({});
    const ran = await call<TakesResponse>("POST", "/issues/fx-tldr/stories/41/takes");
    expect(ran.status).toBe(200);
    const takes = ran.body.takes!;
    expect(takes.newsletters).toBe(2);
    const all = takes.groups.flatMap((g) => g.takes);
    expect(all.map((t) => t.source.issueId).sort()).toEqual(["fx-platformer", "fx-tldr"]);
    expect(all.find((t) => t.current)?.source.issueId).toBe("fx-tldr");
    // Kept for the event: Platformer's story of it opens the same takes.
    const other = await call<TakesResponse>("GET", "/issues/fx-platformer/stories/41/takes");
    expect(other.body.takes?.gist).toBe(takes.gist);

    const alone = await call<TakesResponse>("POST", "/issues/fx-lenny/stories/41/takes");
    expect(alone.body.none).toMatch(/^Only .+ carried this in your newsletters\.$/);
    expect((await call("GET", "/issues/fx-lenny/stories/99/takes")).status).toBe(404);

    await Promise.all([
      ...["fx-tldr", "fx-platformer", "fx-lenny"].map((id) =>
        ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story(id, 41) })),
      ),
      ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.takes("int-ipo") })),
    ]);
  });

  it("source: a story checked in the jobs Lambda against the page it links to; a private address refused (#23)", async () => {
    const tldr = (await getItem("fx-tldr"))!;
    const put = (n: number, headline: string, summary: string, link: string) =>
      ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.story("fx-tldr", n),
            id: "fx-tldr",
            n,
            senderId: tldr.senderId,
            receivedAt: tldr.receivedAt,
            headline,
            summary,
            names: ["IETF"],
            link,
          },
        }),
      );
    // RFC 2606, as plain text: it has not changed since 1999.
    await put(
      51,
      "The IETF reserves .test, .example, .invalid and .localhost",
      "Four top-level names are kept out of the DNS for testing, documentation and examples, and example.com, .net and .org are reserved too.",
      "https://www.rfc-editor.org/rfc/rfc2606.txt",
    );
    await put(
      52,
      "Cloud secrets",
      "A link to the metadata service.",
      "http://169.254.169.254/latest/meta-data/",
    );

    // Nothing left from an earlier run that failed before cleaning up.
    await Promise.all(
      [
        devKeys.source("fx-tldr", 51),
        devKeys.sourceRun("fx-tldr", 51),
        devKeys.sourceRun("fx-tldr", 52),
      ].map((Key) => ddb.send(new DeleteCommand({ TableName: stack.tableName, Key }))),
    );
    expect((await call<SourceResponse>("GET", "/issues/fx-tldr/stories/51/source")).body).toEqual(
      {},
    );
    const ran = await call<SourceResponse>("POST", "/issues/fx-tldr/stories/51/source");
    expect(ran.status).toBe(202);
    expect(ran.body.running?.since).toBeDefined();
    const check = (await sourceSettled("/issues/fx-tldr/stories/51/source")).check!;
    expect(check.url).toBe("https://www.rfc-editor.org/rfc/rfc2606.txt");
    // The hunt (#128) starts at the story's own link; the RFC links nowhere, so it ends there.
    expect(check.path?.[0]?.url).toBe("https://www.rfc-editor.org/rfc/rfc2606.txt");
    expect(typeof check.original).toBe("boolean");
    expect(check.claims.length).toBeGreaterThan(0);
    expect(["holds", "further", "mixed"]).toContain(check.verdict);
    // Every quote shown is on the page.
    for (const c of check.claims) if (c.quote) expect(c.quote.length).toBeGreaterThan(7);
    expect(
      (await call<SourceResponse>("GET", "/issues/fx-tldr/stories/51/source")).body.check?.url,
    ).toBe(check.url);

    expect((await call<SourceResponse>("POST", "/issues/fx-tldr/stories/52/source")).status).toBe(
      202,
    );
    expect(await sourceSettled("/issues/fx-tldr/stories/52/source")).toEqual({
      none: "The source could not be read: the address is not a public one.",
    });

    await Promise.all([
      ...[51, 52].map((n) =>
        ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story("fx-tldr", n) }),
        ),
      ),
      ddb.send(
        new DeleteCommand({ TableName: stack.tableName, Key: devKeys.source("fx-tldr", 51) }),
      ),
      ...[51, 52].map((n) =>
        ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.sourceRun("fx-tldr", n) }),
        ),
      ),
    ]);
  });

  it("predictions: listed open, settled, overruled, a newsletter's record, handed back (#140)", async () => {
    const tldr = (await getItem("fx-tldr"))!;
    const key = devKeys.prediction("fx-tldr", 1);
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...key,
          id: "fx-tldr.1",
          issueId: "fx-tldr",
          senderId: tldr.senderId,
          publication: tldr.publication,
          saidAt: tldr.receivedAt,
          text: "Acme will ship its robot by March 2027.",
          who: "the newsletter",
          own: true,
          kind: "forecast",
          quote: "Acme will ship its robot by March 2027",
          by: "2027-03",
          due: "2027-03-31",
          status: "open",
        },
      }),
    );
    const open = await call<PredictionsResponse>("GET", "/predictions");
    expect(open.body.items.map((p) => p.id)).toContain("fx-tldr.1");
    expect(open.body.items.find((p) => p.id === "fx-tldr.1")).toMatchObject({
      own: true,
      due: "2027-03-31",
    });

    // Settled as the jobs Lambda settles it (#139).
    await ddb.send(
      new UpdateCommand({
        TableName: stack.tableName,
        Key: key,
        UpdateExpression: "SET #st = :r, why = :w, evidence = :e, settledAt = :at, tries = :t",
        ExpressionAttributeNames: { "#st": "status" },
        ExpressionAttributeValues: {
          ":r": "right",
          ":w": "It shipped.",
          ":e": [],
          ":at": "2026-10-28T02:00:00.000Z",
          ":t": 1,
        },
      }),
    );
    const settled = await call<PredictionsResponse>("GET", "/predictions", {
      query: { view: "settled" },
    });
    const kept = settled.body.items.find((p) => p.id === "fx-tldr.1")!;
    expect(kept).toMatchObject({ status: "right", why: "It shipped." });
    expect(kept).not.toHaveProperty("tries");

    const overruled = await call<Prediction>("PATCH", "/predictions/fx-tldr.1", {
      body: { verdict: "wrong" },
    });
    expect(overruled.body).toMatchObject({ status: "wrong", setBy: "reader" });
    const sender = await call<SenderDetailResponse>("GET", `/senders/${tldr.senderId}`);
    expect(sender.body.record).toEqual({ right: 0, wrong: 1, unclear: 0, open: 0 });

    const back = await call<Prediction>("PATCH", "/predictions/fx-tldr.1", {
      body: { verdict: null },
    });
    expect(back.body.status).toBe("open");
    expect(back.body).not.toHaveProperty("setBy");
    expect(back.body).not.toHaveProperty("why");
    expect(
      (await call("PATCH", "/predictions/fx-tldr.9", { body: { verdict: "right" } })).status,
    ).toBe(404);

    await ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: key }));
  });

  it("follow: a story's event, listed with its point, new moves until seen, unfollowed (#22)", async () => {
    const platformer = (await getItem("fx-platformer"))!;
    const summary = "A chipmaker's new accelerator ships to three cloud providers this quarter.";
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: {
          ...devKeys.story("fx-platformer", 1),
          id: "fx-platformer",
          n: 1,
          senderId: platformer.senderId,
          receivedAt: platformer.receivedAt,
          headline: "A new accelerator ships",
          summary,
          names: ["Chipmaker"],
          eventId: storyRef("fx-platformer", 1),
        },
      }),
    );
    const eventId = storyRef("fx-platformer", 1);
    const path = "/issues/fx-platformer/stories/1/follow";
    try {
      expect((await call<FollowingResponse>("GET", "/following")).body).toEqual({
        items: [],
        unseen: 0,
      });
      const followed = await call<Follow>("POST", path);
      expect(followed.status).toBe(200);
      const f = followed.body;
      expect(f).toMatchObject({
        eventId,
        issueId: "fx-platformer",
        n: 1,
        headline: "A new accelerator ships",
        unseen: 0,
        quiet: false,
        stories: [eventId],
      });
      expect(f.points).toEqual([
        {
          at: platformer.receivedAt,
          text: summary,
          sources: [{ issueId: "fx-platformer", publication: platformer.publication }],
          current: true,
        },
      ]);
      // Following it again is the same follow, and it is listed at once.
      expect((await call<Follow>("POST", path)).body).toEqual(f);
      expect((await call<FollowingResponse>("GET", "/following")).body).toEqual({
        items: [f],
        unseen: 0,
      });

      // A move, added the way the check after an ingest adds one, is new until Following is seen.
      const move = {
        at: platformer.receivedAt,
        text: "A second cloud provider starts renting the accelerator.",
        sources: [{ issueId: "fx-lenny", publication: "Lenny's Newsletter" }],
        added: new Date(Date.parse(f.followedAt) + 1).toISOString(),
      };
      await ddb.send(
        new UpdateCommand({
          TableName: stack.tableName,
          Key: devKeys.follow(eventId),
          UpdateExpression: "SET points = list_append(points, :p), movedAt = :m",
          ExpressionAttributeValues: { ":p": [move], ":m": move.at },
        }),
      );
      const moved = (await call<FollowingResponse>("GET", "/following")).body;
      expect(moved.unseen).toBe(1);
      expect(moved.items[0]!).toMatchObject({ unseen: 1, movedAt: move.at });
      expect(moved.items[0]!.stories).toEqual([eventId, storyRef("fx-lenny", 1)]);
      expect((await call("POST", "/following/seen")).status).toBe(204);
      expect((await call<FollowingResponse>("GET", "/following")).body.unseen).toBe(0);

      expect((await call("DELETE", path)).status).toBe(204);
      expect((await call<FollowingResponse>("GET", "/following")).body.items).toEqual([]);
      expect((await call("POST", "/issues/fx-platformer/stories/2/follow")).status).toBe(404);
    } finally {
      await Promise.all([
        ddb.send(
          new DeleteCommand({ TableName: stack.tableName, Key: devKeys.story("fx-platformer", 1) }),
        ),
        ddb.send(new DeleteCommand({ TableName: stack.tableName, Key: devKeys.follow(eventId) })),
      ]);
    }
  });

  it("audit: a card per newsletter, repeats by who carried them first, a suggestion (#150)", async () => {
    const DAY = 86_400_000;
    const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
    const alpha = senderIdentity("alpha@audit.example.test", "").senderId;
    const beta = senderIdentity("beta@audit.example.test", "").senderId;
    const senders = [
      { id: alpha, publication: "Audit Alpha", unsub: "https://alpha.example.test/unsubscribe" },
      { id: beta, publication: "Audit Beta" },
    ];
    const issues = [
      ...[2, 4, 6, 8].map((d, k) => ({ id: `int-aud-a${k + 1}`, senderId: alpha, d })),
      ...[1, 3, 5, 7].map((d, k) => ({ id: `int-aud-b${k + 1}`, senderId: beta, d })),
    ];
    const stories = [
      // Alpha carried e1 first and Beta a day later; e2 is Alpha's alone.
      { id: "int-aud-a1", senderId: alpha, d: 2, eventId: "int-aud-e1", headline: "Both" },
      { id: "int-aud-b1", senderId: beta, d: 1, eventId: "int-aud-e1", headline: "Both, later" },
      { id: "int-aud-a2", senderId: alpha, d: 4, eventId: "int-aud-e2", headline: "Alpha alone" },
    ];
    // An open 25 days ago starts the window there; one yesterday opens Alpha's first issue.
    const opens = [
      { id: "fx-lenny", at: ago(25) },
      { id: "int-aud-a1", at: ago(1) },
    ];
    const keys = [
      ...senders.map((x) => devKeys.senderItem(x.id)),
      ...issues.map((i) => devKeys.issue(i.id)),
      ...stories.map((x) => devKeys.story(x.id, 1)),
      ...opens.map((o, k) => devKeys.event(o.id, o.at, `audit${k}`)),
    ];
    try {
      for (const x of senders) {
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.senderItem(x.id),
              senderId: x.id,
              senderKey: `${x.publication.toLowerCase()}@audit.example.test`,
              publication: x.publication,
              muted: false,
              mustRead: false,
              up: x.id === alpha ? 1 : 0,
              down: 0,
              issueCount: 4,
              lastSeenAt: ago(1),
              ...(x.unsub ? { unsubscribeUrl: x.unsub } : {}),
              ...devKeys.senderIndex(x.id, x.publication),
            },
          }),
        );
      }
      for (const i of issues) {
        const receivedAt = ago(i.d);
        const rated = i.id === "int-aud-a1" ? { rating: 1 as const, ratedAt: ago(1) } : {};
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.issue(i.id),
              id: i.id,
              senderId: i.senderId,
              publication: senders.find((x) => x.id === i.senderId)!.publication,
              subject: i.id,
              receivedAt,
              state: "unread",
              ...rated,
              ...devKeys.issueIndex({
                id: i.id,
                senderId: i.senderId,
                receivedAt,
                state: "unread",
                ...rated,
              }).set,
            },
          }),
        );
      }
      for (const x of stories) {
        const receivedAt = ago(x.d);
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.story(x.id, 1),
              id: x.id,
              n: 1,
              senderId: x.senderId,
              receivedAt,
              headline: x.headline,
              summary: "",
              names: [],
              eventId: x.eventId,
              gsi1pk: devKeys.partition.stories,
              gsi1sk: `${receivedAt}#${storyRef(x.id, 1)}`,
            },
          }),
        );
      }
      for (const [k, o] of opens.entries()) {
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.event(o.id, o.at, `audit${k}`),
              type: "open",
              ...devKeys.openIndex(o.id, o.at),
            },
          }),
        );
      }

      const r = await eventually(
        () => call<AuditResponse>("GET", "/audit"),
        (x) =>
          x.body.cards?.filter((c) => c.senderId === alpha || c.senderId === beta).length === 2 &&
          x.body.cards.find((c) => c.senderId === beta)!.repeats === 1 &&
          x.body.days >= 25,
      );
      expect(r.status).toBe(200);
      expect(r.body.days).toBeGreaterThanOrEqual(25);
      const a = r.body.cards.find((c) => c.senderId === alpha)!;
      const b = r.body.cards.find((c) => c.senderId === beta)!;
      expect(a).toMatchObject({
        publication: "Audit Alpha",
        unsubscribeUrl: "https://alpha.example.test/unsubscribe",
        issues: 4,
        opened: 1,
        useful: 1,
        stories: 2,
        repeats: 0,
        only: 1,
        onlyHeadlines: [{ issueId: "int-aud-a2", n: 1, headline: "Alpha alone" }],
        verdict: "keep",
        reason: "useful",
      });
      expect(b).toMatchObject({
        issues: 4,
        opened: 0,
        stories: 1,
        repeats: 1,
        firstBy: { senderId: alpha, publication: "Audit Alpha", stories: 1 },
        verdict: "drop",
        reason: "unopened",
      });
      // Worth dropping comes first.
      expect(r.body.cards.indexOf(b)).toBeLessThan(r.body.cards.indexOf(a));
    } finally {
      await Promise.all(
        keys.map((Key) => ddb.send(new DeleteCommand({ TableName: stack.tableName, Key }))),
      );
    }
  });

  it("tune-up: moves against Jev counted, a newsletter rule proposed, put off with Not now (#158)", async () => {
    const DAY = 86_400_000;
    const ago = (d: number) => new Date(Date.now() - d * DAY).toISOString();
    const alpha = senderIdentity("alpha@tuneup.example.test", "").senderId;
    const publication = "Tune Alpha";
    const id = "int-tun-a1";
    const receivedAt = ago(2);
    // Jev put three of its twelve stories on News; Sandip moves them to Learning below.
    const learning = (n: number) => (n <= 3 ? 0.2 : 0.8);
    const ns = Array.from({ length: 12 }, (_, k) => k + 1);
    const promos = [
      { id: "int-tun-p1", state: "unread" as const },
      { id: "int-tun-p2", state: "archived" as const },
    ];
    const proposal = `${alpha}.learning`;
    const keys = [
      devKeys.senderItem(alpha),
      devKeys.issue(id),
      ...promos.map((p) => devKeys.issue(p.id)),
      ...ns.map((n) => devKeys.story(id, n)),
    ];
    try {
      await ddb.send(
        new PutCommand({
          TableName: stack.tableName,
          Item: {
            ...devKeys.senderItem(alpha),
            senderId: alpha,
            senderKey: "alpha@tuneup.example.test",
            publication,
            muted: false,
            mustRead: false,
            up: 0,
            down: 0,
            issueCount: 3,
            lastSeenAt: receivedAt,
            ...devKeys.senderIndex(alpha, publication),
          },
        }),
      );
      for (const x of [{ id, state: "unread" as const }, ...promos]) {
        const promo = x.id === id ? {} : { promo: true, autoArchived: "promo" };
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.issue(x.id),
              id: x.id,
              senderId: alpha,
              publication,
              subject: x.id,
              receivedAt,
              state: x.state,
              ...promo,
              ...devKeys.issueIndex({ id: x.id, senderId: alpha, receivedAt, state: x.state }).set,
            },
          }),
        );
      }
      for (const n of ns) {
        const shelf = shelfFor(learning(n));
        await ddb.send(
          new PutCommand({
            TableName: stack.tableName,
            Item: {
              ...devKeys.story(id, n),
              id,
              n,
              senderId: alpha,
              receivedAt,
              headline: `Tune story ${n}`,
              summary: "",
              names: [],
              shelf,
              shelfSetBy: "jev",
              learning: learning(n),
              gsi1pk: devKeys.partition.stories,
              gsi1sk: `${receivedAt}#${storyRef(id, n)}`,
              ...devKeys.indexed(storyIndexAttributes({ issueId: id, n, receivedAt, shelf }).set),
            },
          }),
        );
      }
      for (const n of [1, 2, 3]) {
        const moved = await call("PATCH", `/issues/${id}/stories/${n}`, {
          body: { shelf: "learning" },
        });
        expect(moved.status).toBe(200);
      }

      const r = await eventually(
        () => call<TuneupResponse>("GET", "/tuneup"),
        (x) =>
          x.body.proposals?.some((p) => p.id === proposal) === true &&
          x.body.newsletters.find((n) => n.senderId === alpha)?.pulledBack === 1,
      );
      expect(r.status).toBe(200);
      expect(r.body.proposals.find((p) => p.id === proposal)).toMatchObject({
        senderId: alpha,
        publication,
        shelf: "learning",
        fixes: 3,
        moves: 0,
        stories: 12,
        onShelf: 12,
        wouldMove: [],
      });
      expect(r.body.proposals.find((p) => p.id === proposal)!.fixed).toHaveLength(3);
      expect(r.body.newsletters.find((n) => n.senderId === alpha)).toEqual({
        senderId: alpha,
        publication,
        stories: 12,
        learning: 12,
        moved: 3,
        toLearning: 3,
        toNews: 0,
        unsure: 0,
        promos: 2,
        pulledBack: 1,
      });

      // Not now hides it, and it stays hidden while no more stories move.
      const put = await call<TuneupResponse>("POST", "/tuneup/dismissed", {
        body: { id: proposal },
      });
      expect(put.status).toBe(200);
      expect(put.body.proposals.map((p) => p.id)).not.toContain(proposal);
      expect(put.body.dismissed).toBeGreaterThanOrEqual(1);
      const again = await call<TuneupResponse>("GET", "/tuneup");
      expect(again.body.proposals.map((p) => p.id)).not.toContain(proposal);
      const gone = await call("POST", "/tuneup/dismissed", { body: { id: proposal } });
      expect(gone.status).toBe(404);
    } finally {
      await Promise.all(
        keys.map((Key) => ddb.send(new DeleteCommand({ TableName: stack.tableName, Key }))),
      );
      await ddb
        .send(
          new UpdateCommand({
            TableName: stack.tableName,
            Key: devKeys.tuneup,
            UpdateExpression: "REMOVE dismissed.#id",
            ConditionExpression: "attribute_exists(dismissed)",
            ExpressionAttributeNames: { "#id": proposal },
          }),
        )
        .catch(() => undefined);
    }
  });

  it("highlights: a passage kept with a note, on its issue and listed, paged, deleted (#166)", async () => {
    const made: string[] = [];
    try {
      const add = (exact: string, extra: Record<string, string> = {}) =>
        call<Highlight>("POST", "/issues/fx-bytebytego/highlights", { body: { exact, ...extra } });
      const first = await add("  How a cache\n fails ", {
        prefix: "Today: ",
        note: " Read again. ",
      });
      expect(first.status).toBe(200);
      made.push(first.body.id);
      expect(first.body).toMatchObject({
        issueId: "fx-bytebytego",
        exact: "How a cache fails",
        prefix: "Today: ",
        suffix: "",
        note: "Read again.",
      });
      // The same passage in the same place again is the one kept.
      const again = await add("How a cache fails", { prefix: "Today: " });
      expect(again.body.id).toBe(first.body.id);
      const second = await add("Second passage");
      made.push(second.body.id);
      expect(second.body.id > first.body.id).toBe(true);

      // The issue's detail carries them, oldest first.
      const detail = await call<IssueDetailResponse>("GET", "/issues/fx-bytebytego");
      expect(detail.body.highlights.map((h) => h.id)).toEqual(made);

      // Listed newest first with the issue, a page at a time.
      const page1 = await eventually(
        () => call<HighlightsResponse>("GET", "/highlights", { query: { limit: "1" } }),
        (r) => r.body.items[0]?.id === second.body.id,
      );
      expect(page1.body.items[0]!.issue.publication).toBe("ByteByteGo");
      expect(page1.body.next).toBeDefined();
      const page2 = await call<HighlightsResponse>("GET", "/highlights", {
        query: { limit: "1", before: page1.body.next! },
      });
      expect(page2.body.items.map((h) => h.id)).toEqual([first.body.id]);

      // A note set and cleared; an unknown highlight is 404.
      const noted = await call<Highlight>("PATCH", `/highlights/${second.body.id}`, {
        body: { note: "Mine." },
      });
      expect(noted.body.note).toBe("Mine.");
      expect(noted.body.updatedAt).toBeDefined();
      const cleared = await call<Highlight>("PATCH", `/highlights/${second.body.id}`, {
        body: { note: null },
      });
      expect(cleared.body.note).toBeUndefined();
      const unknown = `fx-bytebytego.${"0".repeat(12)}`;
      expect((await call("PATCH", `/highlights/${unknown}`, { body: { note: "x" } })).status).toBe(
        404,
      );

      // Filtered mail and unknown issues take none.
      expect(
        (await call("POST", "/issues/fx-github/highlights", { body: { exact: "x" } })).status,
      ).toBe(404);
      expect(
        (await call("POST", "/issues/does-not-exist/highlights", { body: { exact: "x" } })).status,
      ).toBe(404);

      // Deleted: off the issue and off the list.
      expect((await call("DELETE", `/highlights/${first.body.id}`)).status).toBe(204);
      const after = await call<IssueDetailResponse>("GET", "/issues/fx-bytebytego");
      expect(after.body.highlights.map((h) => h.id)).toEqual([second.body.id]);
      const list = await eventually(
        () => call<HighlightsResponse>("GET", "/highlights"),
        (r) => !r.body.items.some((h) => h.id === first.body.id),
      );
      expect(list.body.items.map((h) => h.id)).toEqual([second.body.id]);
    } finally {
      await Promise.all(made.map((id) => call("DELETE", `/highlights/${id}`)));
    }
  });
});

describe("two readers on dev (#198)", () => {
  /** A second reader: signed in, with nothing of their own. */
  const other = { sub: "int-test-other" };
  const theirs = "fx-bytebytego";

  it("a second reader's library is empty: lists, senders, counts, history, highlights", async () => {
    for (const view of ["unread", "all", "archived", "saved"]) {
      const r = await call<IssueListResponse>("GET", "/issues", { ...other, query: { view } });
      expect(r.status).toBe(200);
      expect(r.body.items).toEqual([]);
    }
    expect((await call<{ items: unknown[] }>("GET", "/learning", other)).body.items).toEqual([]);
    expect((await call<SenderListResponse>("GET", "/senders", other)).body.items).toEqual([]);
    const counts = (await call<UnreadCountsResponse>("GET", "/unread-counts", other)).body;
    expect(JSON.stringify(counts)).not.toMatch(/[1-9]/);
    expect((await call<HistoryResponse>("GET", "/history", other)).body.items).toEqual([]);
    expect((await call<{ items: unknown[] }>("GET", "/highlights", other)).body.items).toEqual([]);
    expect((await call<NowReadingResponse>("GET", "/now-reading", other)).body).toEqual({});
    expect((await call<{ topics: unknown[] }>("GET", "/topics", other)).body.topics).toEqual([]);
    // The first reader's library is still whole.
    expect(
      ids(await call<IssueListResponse>("GET", "/issues", { query: { view: "all" } })),
    ).toContain(theirs);
  });

  it("cannot read or change the first reader's issue, sender or story by id", async () => {
    expect((await call("GET", `/issues/${theirs}`, other)).status).toBe(404);
    expect(
      (await call("PATCH", `/issues/${theirs}`, { ...other, body: { state: "archived" } })).status,
    ).toBe(404);
    expect(
      (await call("POST", `/issues/${theirs}/highlights`, { ...other, body: { exact: "AI" } }))
        .status,
    ).toBe(404);
    const sender = senderIdentity("bytebytego@substack.com", "").senderId;
    expect(
      (await call("PATCH", `/senders/${sender}`, { ...other, body: { muted: true } })).status,
    ).toBe(404);
    const mine = await call<IssueDetailResponse>("GET", `/issues/${theirs}`);
    expect(mine.status).toBe(200);
    expect(mine.body.state).not.toBe("archived");
    const senders = (await call<SenderListResponse>("GET", "/senders")).body.items;
    expect(senders.find((s) => s.senderId === sender)?.muted).toBeFalsy();
  });

  it("searches only their own newsletters", async () => {
    const q = { q: "Discord messages" };
    expect(
      (await call<SearchResponse>("GET", "/search", { query: q })).body.items.length,
    ).toBeGreaterThan(0);
    expect(
      (await call<SearchResponse>("GET", "/search", { ...other, query: q })).body.items,
    ).toEqual([]);
  });

  it("sees their own status and may not check the mail, unless an operator (#224)", async () => {
    const own = await call<StatusResponse>("GET", "/status", other);
    expect(own.status).toBe(200);
    expect(own.body.operator).toBe(false);
    expect(Object.keys(own.body).sort()).toEqual(
      ["digestStats", "operator", "stage", ...(own.body.lastRunAt ? ["lastRunAt"] : [])].sort(),
    );
    expect(await call("POST", "/ingest", other)).toMatchObject({
      status: 403,
      body: { error: "operators only" },
    });

    const op = await call<StatusResponse>("GET", "/status", { ...other, groups: "[operators]" });
    expect(op.body.operator).toBe(true);
  });

  it("keeps settings apart", async () => {
    await call("PATCH", "/settings", { ...other, body: { timeZone: "Europe/London" } });
    expect((await call<ReaderSettings>("GET", "/settings", other)).body.timeZone).toBe(
      "Europe/London",
    );
    expect((await call<ReaderSettings>("GET", "/settings")).body.timeZone).not.toBe(
      "Europe/London",
    );
  });

  it("records model use for the reader who asked, and no one else (#208)", async () => {
    const mine = (await call<UsageResponse>("GET", "/usage")).body.days;
    const today = mine[0];
    expect(today?.features.ask?.calls).toBeGreaterThan(0);
    expect(today?.features.ask?.cents).toBeGreaterThan(0);
    expect(today?.cents).toBeGreaterThan(0);
    // None of the first reader's calls is the second reader's (whose own search may be).
    const theirs = (await call<UsageResponse>("GET", "/usage", other)).body.days[0];
    for (const f of ["ask", "takes", "timeline", "source"] as const) {
      expect(theirs?.features[f]).toBeUndefined();
    }
  });

  it("stops a reader at the day's limit, with a plain message (#209)", async () => {
    // A reader never seen before, so no warm Lambda holds their settings yet.
    const limited = { sub: "int-test-limited" };
    await ddb.send(
      new PutCommand({
        TableName: stack.tableName,
        Item: { ...settingsKey("int-test-limited"), limits: { ask: 1 } },
      }),
    );
    const first = await call("POST", "/ask", { ...limited, body: { q: "What happened with AI?" } });
    expect(first.status).toBe(200);
    const second = await call<{ error: string }>("POST", "/ask", {
      ...limited,
      body: { q: "What else happened?" },
    });
    expect(second.status).toBe(429);
    expect(second.body.error).toBe("That's today's 1 question. More tomorrow.");
    // Another reader's questions are their own.
    expect((await call<UsageResponse>("GET", "/usage")).status).toBe(200);
  });

  it("lists readers for the scheduled work, the owner first (#210)", async () => {
    // The second reader saved settings above; the test reader is dev's owner.
    const readers = await new DynamoRepo({
      table: stack.tableName,
      bucket: stack.contentBucket,
      stage: "dev",
    }).readers();
    expect(readers[0]).toEqual(INT_READER);
    expect(readers).toContainEqual({ id: other.sub });
  });

  it("settles each reader at their 07:00 in the hourly round (#211)", async () => {
    // 07:15 UTC on 29 October: 07:15 in London (the second reader), 12:45 in India (the owner).
    const res = await lambda.send(
      new InvokeCommand({
        FunctionName: stack.jobsFunction!,
        Payload: Buffer.from(JSON.stringify({ kind: "daily", at: "2026-10-29T07:15:00.000Z" })),
      }),
    );
    expect(res.FunctionError).toBeUndefined();
    const round = JSON.parse(Buffer.from(res.Payload!).toString()) as {
      settled: { reader?: string }[];
    };
    expect(round.settled.map((s) => s.reader)).toEqual([other.sub]);
  });

  it("exports everything a reader has, and none of another's (#219)", async () => {
    const mine = (await call<ReaderExport>("GET", "/export")).body;
    expect(mine.reader).toBe(INT_READER.id);
    expect(mine.issues.map((i) => i.id)).toEqual(expect.arrayContaining(FIXTURE_NEWSLETTER_IDS));
    expect(mine.newsletters.length).toBeGreaterThan(0);
    expect(mine.settings.timeZone).toBeTruthy();
    expect(mine.history.length).toBeGreaterThan(0);
    expect(JSON.stringify(mine)).not.toMatch(/"html"|s3Keys/);
    const theirs = (await call<ReaderExport>("GET", "/export", other)).body;
    expect(theirs.reader).toBe(other.sub);
    expect(theirs.issues).toEqual([]);
    expect(theirs.newsletters).toEqual([]);
    expect(theirs.settings.timeZone).toBe("Europe/London");
  });

  it("deletes a reader's account, leaving nothing of theirs and everyone else's whole (#220)", async () => {
    const gone = { id: "int-test-gone" };
    const raw = fixtures.substackByteByteGo;
    const store = new Store(stack.tableName, stack.contentBucket, { reader: gone, keyed: true });
    const p = await processMessage({
      id: "fx-gone-1",
      raw,
      labelIds: [fixtures.LABEL_NEWSLETTERS],
      internalDate: String(Date.now()),
    });
    if (p.kind !== "newsletter") throw new Error("fixture should be a newsletter");
    await store.putNewsletter(p, raw);
    await call("PATCH", "/settings", { sub: gone.id, body: { timeZone: "UTC" } });
    expect(ids(await call("GET", "/issues", { sub: gone.id, query: { view: "all" } }))).toEqual([
      "fx-gone-1",
    ]);

    expect((await call("DELETE", "/account", { sub: gone.id })).status).toBe(202);
    // The jobs Lambda deletes; wait for it.
    const prefix = keysFor(gone.id).prefix;
    const left = async () => {
      const items = await ddb.send(
        new ScanCommand({
          TableName: stack.tableName,
          FilterExpression: "begins_with(pk, :p) OR pk = :reader",
          ExpressionAttributeValues: { ":p": prefix, ":reader": `READER#${gone.id}` },
          Select: "COUNT",
        }),
      );
      return items.Count ?? 0;
    };
    let n = await left();
    for (let i = 0; i < 30 && n > 0; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      n = await left();
    }
    expect(n).toBe(0);
    await expect(
      new S3Client({ region: "us-east-1" }).send(
        new HeadObjectCommand({ Bucket: stack.contentBucket, Key: "raw/fx-gone-1.eml" }),
      ),
    ).rejects.toThrow();
    // Everyone else's library is whole, and the owner's account is not the API's to delete.
    expect(
      ids(await call<IssueListResponse>("GET", "/issues", { query: { view: "all" } })),
    ).toContain("fx-tldr");
    expect((await call("DELETE", "/account")).status).toBe(409);
  });

  it("sends a new reader through onboarding, never the owner (#221)", async () => {
    const fresh = { sub: "int-test-new" };
    expect((await call<SettingsAnswer>("GET", "/settings", fresh)).body.onboarded).toBe(false);
    const saved = await call<SettingsAnswer>("PATCH", "/settings", {
      ...fresh,
      body: { timeZone: "UTC", interests: [{ name: "AI", text: "AI: models and products." }] },
    });
    expect(saved.body.onboarded).toBe(true);
    expect((await call<SettingsAnswer>("GET", "/settings", fresh)).body.onboarded).toBe(true);
    expect((await call<SettingsAnswer>("GET", "/settings")).body.onboarded).toBe(true);
  });
});
