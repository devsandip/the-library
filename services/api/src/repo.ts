import { randomUUID } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  DeleteCommand,
  type BatchGetCommandOutput,
  type QueryCommandInput,
  type QueryCommandOutput,
  type TransactWriteCommandInput,
  BatchWriteCommand,
  ScanCommand,
  type ScanCommandOutput,
} from "@aws-sdk/lib-dynamodb";
import { DeleteObjectsCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  CANDIDATE_DAYS,
  DIGEST_DAYS,
  DIGEST_SIZE,
  INDEX,
  OWNER_KEY,
  settingsKey,
  interestsKey,
  issueShelf,
  pickTop,
  rank,
  readerDay,
  readerDayBounds,
  recentDays,
  relatedIssues,
  retryOnConflict,
  s3Keys,
  storyIndexAttributes,
  keysFor,
  type Keys,
  storyRef,
  storyShelf,
  savedStoryIndex,
  ratedStoryIndex,
  type AuditData,
  type TuneupData,
  trackRecord,
  toVector,
  EMBED_MODEL,
  EMBED_DIMENSIONS,
  type InterestVector,
  type RatedIssue,
  type RelatedMatch,
  type StoredFollow,
  byReader,
  READER_MOVE,
  addDays,
  readerIndexAttributes,
  READERS_PARTITION,
} from "@library/core";
import type {
  DigestStats,
  FollowPoint,
  Highlight,
  HistoryItem,
  HistoryResponse,
  IssueDetailResponse,
  IssueListItem,
  IssueListResponse,
  IssueState,
  IssueStoriesResponse,
  IssueStory,
  LearningItem,
  LearningListResponse,
  Narrative,
  NowReadingResponse,
  Rating,
  ReaderState,
  RelatedItem,
  RelatedResponse,
  SenderDetailResponse,
  SenderListItem,
  SenderPatch,
  Shelf,
  ShelfSetBy,
  SourceCheck,
  SourceHop,
  StatusResponse,
  StoryPatch,
  StoryShelfSetBy,
  StoryState,
  SummaryResponse,
  Takes,
  Timeline,
  Topic,
  UnreadCount,
  UnreadCountsResponse,
  View,
} from "@library/core/types";
import { readerOf, type Reader } from "@library/core/reader";
import { EXPORT_ABOUT, type ReaderExport } from "@library/core/export";
import { DEFAULT_SETTINGS, type ReaderSettings } from "@library/core/settings";
import {
  DAILY_LIMITS,
  dayUsageOf,
  useAttribute,
  usesAttribute,
  type Feature,
  type Limited,
  type Use,
  type UsageResponse,
} from "@library/core/usage";
import { badRequest, conflict, notFound } from "./errors.js";
import type { ListOptions, RepoPort } from "./port.js";
import type { AuditStore } from "./audit.js";
import type { TuneupStore } from "./tuneup.js";
import type { EmbeddedInterest, SettingsStore } from "./settings.js";
import type { CorpusIssue, CorpusSource, CorpusStory } from "./corpus.js";
import type { OwnStory, RelatedSource } from "./related.js";
import type { FollowStore } from "./following.js";
import type { FrontSource, StoredStory } from "./front.js";
import type { HighlightStore } from "./highlights.js";
import type { SearchSource } from "./search.js";
import type { PredictionStore, Verdict } from "./predictions.js";
import type { Settlement, SettleStore, StoredPrediction } from "./settle.js";
import type { SourceRunItem, SourceStore, SourceStory, StoredSource } from "./source.js";
import type { StoredTakes, TakesStore } from "./takes.js";
import type { StoredTimeline, TimelineStore, TimelineStory } from "./timeline.js";

type Item = Record<string, unknown>;

/** The attributes `toListItem` reads, for batch reads. */
const LIST_ATTRIBUTES = [
  "id",
  "senderId",
  "publication",
  "subject",
  "snippet",
  "receivedAt",
  "readMinutes",
  "state",
  "rating",
  "viewOnlineUrl",
  "summary",
  "shelf",
  "topic",
  "promo",
  "autoArchived",
  "savedAt",
];

export function toListItem(i: Item): IssueListItem {
  return {
    id: i.id as string,
    senderId: i.senderId as string,
    publication: i.publication as string,
    subject: i.subject as string,
    snippet: (i.snippet as string | undefined) ?? "",
    receivedAt: i.receivedAt as string,
    readMinutes: (i.readMinutes as number | undefined) ?? 1,
    state: i.state as ReaderState,
    rating: i.rating as Rating | undefined,
    viewOnlineUrl: i.viewOnlineUrl as string | undefined,
    summary: i.summary as string | undefined,
    shelf: i.shelf as Shelf | undefined,
    topic: i.topic as string | undefined,
    promo: i.promo as boolean | undefined,
    autoArchived: i.autoArchived as IssueListItem["autoArchived"],
    savedAt: i.savedAt as string | undefined,
    scoreReason: i.scoreReason as string | undefined,
  };
}

export function toSender(s: Item): SenderListItem {
  return {
    senderId: s.senderId as string,
    senderKey: s.senderKey as string,
    publication: s.publication as string,
    muted: Boolean(s.muted),
    mustRead: Boolean(s.mustRead),
    shelf: s.shelf as Shelf | undefined,
    up: (s.up as number | undefined) ?? 0,
    down: (s.down as number | undefined) ?? 0,
    issueCount: (s.issueCount as number | undefined) ?? 0,
    lastSeenAt: s.lastSeenAt as string,
    unsubscribeUrl: s.unsubscribeUrl as string | undefined,
  };
}

/** A stored story as the web shows it: no embedding, and unread left implicit (#81). */
function toStory(s: Item): IssueStory {
  const names = Array.isArray(s.names) ? (s.names as string[]) : [];
  const state = s.state as StoryState | undefined;
  return {
    n: s.n as number,
    headline: s.headline as string,
    summary: s.summary as string,
    ...(typeof s.link === "string" ? { link: s.link } : {}),
    ...(names.length ? { names } : {}),
    ...(s.shelf ? { shelf: s.shelf as Shelf } : {}),
    ...(typeof s.topic === "string" ? { topic: s.topic } : {}),
    ...(state && state !== "unread" ? { state } : {}),
    ...(s.rating === 1 || s.rating === -1 ? { rating: s.rating as Rating } : {}),
    ...(typeof s.savedAt === "string" ? { savedAt: s.savedAt } : {}),
  };
}

/**
 * The index lists an issue's stories last first (newest issue first, then by `nn` descending):
 * put each run of one issue's stories back in the order they appear in it.
 */
function inReadingOrder(items: LearningItem[]): LearningItem[] {
  const out: LearningItem[] = [];
  for (let i = 0; i < items.length;) {
    let j = i;
    while (j < items.length && items[j]!.issue.id === items[i]!.issue.id) j++;
    out.push(...items.slice(i, j).sort((a, b) => a.story.n - b.story.n));
    i = j;
  }
  return out;
}

/** What Learning reads of a story (#81): never its embedding. */
const STORY_ATTRIBUTES = [
  "id",
  "n",
  "headline",
  "summary",
  "link",
  "names",
  "shelf",
  "topic",
  "state",
  "rating",
  "savedAt",
];
/** What the front page (#244) reads of a story: what it shows, and what it is ranked by. */
const FRONT_ATTRIBUTES = [...STORY_ATTRIBUTES, "senderId", "receivedAt", "eventId", "vector"];

function toStoredStory(s: Item): StoredStory {
  return {
    issueId: s.id as string,
    senderId: s.senderId as string,
    receivedAt: s.receivedAt as string,
    story: toStory(s),
    ...(s.eventId ? { eventId: s.eventId as string } : {}),
    ...(s.vector ? { vector: toVector(s.vector as Uint8Array) } : {}),
  };
}

/** A stored highlight (#166) as the API answers it. */
function toHighlight(i: Item): Highlight {
  return {
    id: i.id as string,
    issueId: i.issueId as string,
    exact: i.exact as string,
    prefix: (i.prefix as string | undefined) ?? "",
    suffix: (i.suffix as string | undefined) ?? "",
    ...(typeof i.note === "string" ? { note: i.note } : {}),
    createdAt: i.createdAt as string,
    ...(typeof i.updatedAt === "string" ? { updatedAt: i.updatedAt } : {}),
  };
}

/** A stored prediction (#24) as the API reads it. */
function toPrediction(i: Record<string, unknown>): StoredPrediction {
  return {
    id: i.id as string,
    issueId: i.issueId as string,
    ...(typeof i.n === "number" ? { n: i.n } : {}),
    senderId: i.senderId as string,
    publication: i.publication as string,
    saidAt: i.saidAt as string,
    text: i.text as string,
    who: i.who as string,
    own: i.own === true,
    ...(i.kind === "forecast" || i.kind === "promise" ? { kind: i.kind } : {}),
    quote: i.quote as string,
    by: i.by as string,
    due: i.due as string,
    status: i.status as StoredPrediction["status"],
    ...(typeof i.settledAt === "string" ? { settledAt: i.settledAt } : {}),
    ...(typeof i.why === "string" ? { why: i.why } : {}),
    ...(Array.isArray(i.evidence) ? { evidence: i.evidence as StoredPrediction["evidence"] } : {}),
    ...(byReader(i.setBy) ? { setBy: READER_MOVE } : {}),
    ...(typeof i.tries === "number" ? { tries: i.tries } : {}),
    ...(typeof i.nextTry === "string" ? { nextTry: i.nextTry } : {}),
  };
}

function isConditionFailure(err: unknown): boolean {
  const e = err as { name?: string; CancellationReasons?: { Code?: string }[] };
  return (
    e.name === "ConditionalCheckFailedException" ||
    (e.name === "TransactionCanceledException" &&
      (e.CancellationReasons ?? []).some((r) => r.Code === "ConditionalCheckFailed"))
  );
}

/** SET/REMOVE expression with every attribute name aliased (state, rating... are reserved). */
function updateExpression(set: Record<string, unknown>, remove: string[]) {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets = Object.entries(set).map(([k, v], i) => {
    names[`#s${i}`] = k;
    values[`:s${i}`] = v;
    return `#s${i} = :s${i}`;
  });
  const removes = remove.map((k, i) => {
    names[`#r${i}`] = k;
    return `#r${i}`;
  });
  const expr = [
    sets.length ? `SET ${sets.join(", ")}` : "",
    removes.length ? `REMOVE ${removes.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { expr, names, values };
}

type Filter = { expr: string; names: Record<string, string>; values: Record<string, unknown> };

interface IndexQuery {
  index: string;
  pkAttr: string;
  skAttr: string;
  pkValue: string;
  filter?: Filter;
  /** Read only these attributes (with the keys, for the cursor). */
  attributes?: string[];
}

/** AND filters together; each one uses its own placeholder prefix. */
function andFilters(...filters: (Filter | undefined)[]): Filter | undefined {
  const fs = filters.filter((f): f is Filter => f !== undefined);
  if (fs.length <= 1) return fs[0];
  return {
    expr: fs.map((f) => `(${f.expr})`).join(" AND "),
    names: Object.assign({}, ...fs.map((f) => f.names)) as Record<string, string>,
    values: Object.assign({}, ...fs.map((f) => f.values)) as Record<string, unknown>,
  };
}

/** News also holds issues Claude has not sorted yet. */
function shelfFilter(shelf: Shelf): Filter {
  return shelf === "news"
    ? {
        expr: "attribute_not_exists(#sh) OR #sh = :sh",
        names: { "#sh": "shelf" },
        values: { ":sh": "news" },
      }
    : { expr: "#sh = :sh", names: { "#sh": "shelf" }, values: { ":sh": "learning" } };
}

/** The states each view shows when it reads a sender's index. Saved has its own partition. */
const VIEW_STATES: Record<Exclude<View, "saved">, IssueState[]> = {
  unread: ["unread"],
  all: ["unread", "read"],
  archived: ["archived"],
};

function inFilter(attr: string, prefix: string, values: string[], negate = false) {
  const names = { [`#${prefix}`]: attr };
  const vals = Object.fromEntries(values.map((v, i) => [`:${prefix}${i}`, v]));
  const list = Object.keys(vals).join(", ");
  const expr = negate ? `NOT (#${prefix} IN (${list}))` : `#${prefix} IN (${list})`;
  return { expr, names, values: vals };
}

/** How long a warm Lambda trusts the settings it read: another Lambda may have saved since. */
const SETTINGS_TTL_MS = 60_000;

/** A settings item read back over today's values, so a field added later has its default. */
function settingsOf(item: Record<string, unknown> | undefined): ReaderSettings {
  if (!item) return DEFAULT_SETTINGS;
  return {
    timeZone: typeof item.timeZone === "string" ? item.timeZone : DEFAULT_SETTINGS.timeZone,
    interests: Array.isArray(item.interests)
      ? (item.interests as ReaderSettings["interests"])
      : DEFAULT_SETTINGS.interests,
    about: typeof item.about === "string" ? item.about : DEFAULT_SETTINGS.about,
    learning: typeof item.learning === "string" ? item.learning : DEFAULT_SETTINGS.learning,
    ...(item.limits && typeof item.limits === "object"
      ? { limits: item.limits as Record<string, number> }
      : {}),
  };
}

/** Unread cursors: which stream (1 Must Read, 2 everything else), plus that stream's cursor. */
function encodePhase(phase: 1 | 2, cursor?: string): string {
  return Buffer.from(JSON.stringify(cursor ? { p: phase, c: cursor } : { p: phase })).toString(
    "base64url",
  );
}

function decodePhase(cursor: string | undefined): { phase: 1 | 2; cursor?: string } {
  if (cursor === undefined) return { phase: 1 };
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw badRequest("bad cursor");
  }
  const o = v as { p?: unknown; c?: unknown } | null;
  if (
    typeof o !== "object" ||
    o === null ||
    (o.p !== 1 && o.p !== 2) ||
    (o.c !== undefined && typeof o.c !== "string")
  ) {
    throw badRequest("bad cursor");
  }
  return { phase: o.p, cursor: o.c as string | undefined };
}

export class DynamoRepo
  implements
    RepoPort,
    SettingsStore,
    CorpusSource,
    SearchSource,
    RelatedSource,
    TimelineStore,
    TakesStore,
    SourceStore,
    FollowStore,
    HighlightStore,
    SettleStore,
    PredictionStore,
    AuditStore,
    TuneupStore,
    FrontSource
{
  private readonly ddb: DynamoDBDocumentClient;
  private readonly s3: S3Client;
  private readonly table: string;
  private readonly bucket: string;
  private readonly stage: string;
  /**
   * Whose library this is (#179). Every read and write will be scoped to it once the keys carry
   * the reader (milestone 13); until then all readers share the one library.
   */
  readonly reader?: Reader;
  /**
   * Every key this repository reads and writes (milestone 13): the reader's when `keyed`
   * (`READER_KEYS` on), today's otherwise.
   */
  private readonly k: Keys;
  /** Issue embeddings already read (they do not change); see `embeddings`. */
  private readonly vectorCache = new Map<string, Float32Array>();

  constructor(opts: {
    table: string;
    bucket: string;
    stage: string;
    reader?: Reader;
    /** Use the reader's keys (`READER_KEYS`); today's keys otherwise. */
    keyed?: boolean;
    ddb?: DynamoDBClient;
    s3?: S3Client;
  }) {
    this.reader = opts.reader;
    this.k = keysFor(opts.keyed ? opts.reader?.id : undefined);
    this.table = opts.table;
    this.bucket = opts.bucket;
    this.stage = opts.stage;
    this.ddb = DynamoDBDocumentClient.from(opts.ddb ?? new DynamoDBClient({}), {
      marshallOptions: { removeUndefinedValues: true },
    });
    this.s3 = opts.s3 ?? new S3Client({});
  }

  /** The owner (`CONFIG/OWNER`, #180): whom the scheduled jobs serve; undefined until named. */
  async owner(): Promise<Reader | undefined> {
    const res = await this.ddb.send(new GetCommand({ TableName: this.table, Key: OWNER_KEY }));
    return readerOf(res.Item?.readerId);
  }

  /** Settings read in the last minute; a save here updates them at once. */
  private settingsRead?: { at: number; value: Promise<ReaderSettings> };

  /**
   * The reader's settings. Another warm Lambda may have saved since this one read them, so
   * `fresh` reads what is stored: to show them, to save over them and to export them (#261).
   */
  async settings(fresh = false): Promise<ReaderSettings> {
    const reader = this.reader;
    if (!reader) return DEFAULT_SETTINGS;
    if (fresh || !this.settingsRead || Date.now() - this.settingsRead.at > SETTINGS_TTL_MS) {
      const value = this.ddb
        .send(
          new GetCommand({
            TableName: this.table,
            Key: settingsKey(reader.id),
            ConsistentRead: fresh,
          }),
        )
        .then((res) => settingsOf(res.Item));
      value.catch(() => (this.settingsRead = undefined));
      this.settingsRead = { at: Date.now(), value };
    }
    return this.settingsRead.value;
  }

  async saveSettings(patch: Partial<ReaderSettings>): Promise<ReaderSettings> {
    if (!this.reader) throw badRequest("no reader");
    const next = { ...(await this.settings(true)), ...patch };
    await this.ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          ...settingsKey(this.reader.id),
          ...readerIndexAttributes(this.reader.id),
          ...next,
          updatedAt: new Date().toISOString(),
        },
      }),
    );
    this.settingsRead = { at: Date.now(), value: Promise.resolve(next) };
    return next;
  }

  /**
   * Every reader, for the scheduled work and the operator (#210): the owner first, then every
   * reader with settings. A deployment-wide read, whatever this repository's own reader.
   */
  async readers(): Promise<Reader[]> {
    const owner = await this.owner();
    const listed = await this.queryAll({
      IndexName: INDEX.list,
      KeyConditionExpression: "gsi1pk = :p",
      ExpressionAttributeValues: { ":p": READERS_PARTITION },
      ProjectionExpression: "gsi1sk",
    });
    const ids = listed.map((i) => i.gsi1sk as string).filter((id) => id !== owner?.id);
    return [...(owner ? [owner] : []), ...ids.flatMap((id) => readerOf(id) ?? [])];
  }

  /** A story's index attributes on this repository's keys. */
  private storyIndex(story: Parameters<typeof storyIndexAttributes>[0]) {
    const { set, remove } = storyIndexAttributes(story);
    return { set: this.k.indexed(set), remove };
  }

  // ---------- issues ----------

  private unreadQuery(filter?: Filter): IndexQuery {
    return {
      index: INDEX.unread,
      pkAttr: "gsi2pk",
      skAttr: "gsi2sk",
      pkValue: this.k.partition.unread,
      filter,
    };
  }

  /**
   * One view as one index stream. Muted senders are hidden everywhere but Archived and Saved,
   * unless they are picked: one sender reads its own index, several filter the view's index.
   */
  private viewQuery(view: View, muted: string[], senderIds?: string[], extra?: Filter): IndexQuery {
    if (view === "saved") {
      // Saved for later (#43): its own partition, newest saved first. Saving was a choice, so it
      // hides no one, like Archived.
      return {
        index: INDEX.unread,
        pkAttr: "gsi2pk",
        skAttr: "gsi2sk",
        pkValue: this.k.partition.saved,
        filter: andFilters(
          senderIds?.length ? inFilter("senderId", "sid", senderIds) : undefined,
          extra,
        ),
      };
    }
    if (senderIds?.length === 1) {
      return {
        index: INDEX.bySender,
        pkAttr: "gsi3pk",
        skAttr: "gsi3sk",
        pkValue: this.k.senderPartition(senderIds[0]!),
        filter: andFilters(inFilter("state", "st", VIEW_STATES[view]), extra),
      };
    }
    const q: IndexQuery =
      view === "unread"
        ? this.unreadQuery()
        : {
            index: INDEX.list,
            pkAttr: "gsi1pk",
            skAttr: "gsi1sk",
            pkValue: view === "archived" ? this.k.partition.archive : this.k.partition.inbox,
          };
    // Archived is an explicit view: show everything archived. DynamoDB allows 100 values in IN;
    // muting more than 100 senders is not a real scenario.
    const who = senderIds?.length
      ? inFilter("senderId", "sid", senderIds)
      : view !== "archived" && muted.length
        ? inFilter("senderId", "m", muted.slice(0, 100), true)
        : undefined;
    return { ...q, filter: andFilters(who, extra) };
  }

  private decodeCursor(cursor: string | undefined, q: IndexQuery): Item | undefined {
    if (cursor === undefined) return undefined;
    let key: unknown;
    try {
      key = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    } catch {
      throw badRequest("bad cursor");
    }
    const k = key as Record<string, unknown>;
    const attrs = ["pk", "sk", q.pkAttr, q.skAttr];
    const valid =
      typeof k === "object" &&
      k !== null &&
      Object.keys(k).length === 4 &&
      attrs.every((a) => typeof k[a] === "string") &&
      k[q.pkAttr] === q.pkValue &&
      this.k.owns(k.pk as string);
    if (!valid) throw badRequest("bad cursor");
    return k;
  }

  private encodeCursor(item: Item, q: IndexQuery): string {
    const key = {
      pk: item.pk,
      sk: item.sk,
      [q.pkAttr]: item[q.pkAttr],
      [q.skAttr]: item[q.skAttr],
    };
    return Buffer.from(JSON.stringify(key)).toString("base64url");
  }

  /**
   * Issues for a view, newest first. In Unread without a sender filter, Must Read newsletters
   * come first. Several senders or topics mean any of them.
   */
  async listIssues(view: View, opts: ListOptions): Promise<IssueListResponse> {
    const senders = await this.listSenders();
    const muted = senders.filter((s) => s.muted).map((s) => s.senderId);
    const starred = new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));
    const extra = andFilters(
      opts.shelf ? shelfFilter(opts.shelf) : undefined,
      opts.topics?.length ? inFilter("topic", "tp", opts.topics) : undefined,
    );
    const picked = opts.senderIds?.length ? opts.senderIds : undefined;
    const page =
      view === "unread" && !picked
        ? await this.listUnread(
            [...starred].filter((id) => !muted.includes(id)),
            muted,
            opts,
            extra,
          )
        : await this.readStream(
            this.viewQuery(view, muted, picked, extra),
            opts.limit,
            opts.cursor,
          );
    return {
      ...page,
      items: page.items.map((i) => (starred.has(i.senderId) ? { ...i, mustRead: true } : i)),
    };
  }

  /**
   * Unread as two streams over the UNREAD index, one after the other: Must Read newsletters, then
   * everything else. The cursor names the stream it continues and wraps that stream's cursor.
   */
  private async listUnread(
    must: string[],
    muted: string[],
    opts: ListOptions,
    extra?: Filter,
  ): Promise<IssueListResponse> {
    const first = must.length
      ? this.unreadQuery(andFilters(inFilter("senderId", "mr", must), extra))
      : undefined;
    const hide = [...must, ...muted];
    const rest = this.unreadQuery(
      andFilters(hide.length ? inFilter("senderId", "x", hide, true) : undefined, extra),
    );
    const at = decodePhase(opts.cursor);

    if (at.phase === 1 && first) {
      const page = await this.readStream(first, opts.limit, at.cursor);
      if (page.cursor) return { items: page.items, cursor: encodePhase(1, page.cursor) };
      // Must Read is exhausted: fill the page from everything else (peek one if it is full).
      const room = opts.limit - page.items.length;
      const next = await this.readStream(rest, Math.max(room, 1), undefined);
      if (room === 0) {
        return { items: page.items, cursor: next.items.length ? encodePhase(2) : undefined };
      }
      return {
        items: [...page.items, ...next.items],
        cursor: next.cursor ? encodePhase(2, next.cursor) : undefined,
      };
    }
    const page = await this.readStream(rest, opts.limit, at.phase === 2 ? at.cursor : undefined);
    return { items: page.items, cursor: page.cursor ? encodePhase(2, page.cursor) : undefined };
  }

  /**
   * One index stream, newest first. Filters (muted senders, states) apply after DynamoDB's Limit,
   * so keep reading until the page is full. The next cursor is the last returned item's key, so
   * trimming never skips anything.
   */
  private async readStream(
    q: IndexQuery,
    limit: number,
    cursor: string | undefined,
  ): Promise<IssueListResponse> {
    const page = await this.readRaw(q, limit, cursor);
    return { items: page.items.map(toListItem), cursor: page.cursor };
  }

  /** `readStream` before the items become rows: issues, or stories (#81). */
  private async readRaw(
    q: IndexQuery,
    limit: number,
    cursor: string | undefined,
  ): Promise<{ items: Item[]; cursor?: string }> {
    const keys = ["pk", "sk", q.pkAttr, q.skAttr];
    const projection = q.attributes
      ? Object.fromEntries([...keys, ...q.attributes].map((a, i) => [`#p${i}`, a]))
      : undefined;
    let start = this.decodeCursor(cursor, q);
    const items: Item[] = [];
    let exhausted = false;

    for (let round = 0; round < 10 && items.length <= limit; round++) {
      const need = limit + 1 - items.length;
      const res: QueryCommandOutput = await this.query({
        IndexName: q.index,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: { "#pk": q.pkAttr, ...q.filter?.names, ...projection },
        ExpressionAttributeValues: { ":pk": q.pkValue, ...q.filter?.values },
        FilterExpression: q.filter?.expr,
        ProjectionExpression: projection ? Object.keys(projection).join(", ") : undefined,
        ScanIndexForward: false,
        Limit: q.filter ? Math.max(need, 50) : need,
        ExclusiveStartKey: start,
      });
      items.push(...(res.Items ?? []));
      if (!res.LastEvaluatedKey) {
        exhausted = true;
        break;
      }
      start = res.LastEvaluatedKey;
    }

    if (items.length > limit) {
      const page = items.slice(0, limit);
      return { items: page, cursor: this.encodeCursor(page[page.length - 1]!, q) };
    }
    // Short page: either the index is exhausted, or the round cap hit; then resume where reading stopped.
    const next =
      exhausted || !start ? undefined : Buffer.from(JSON.stringify(start)).toString("base64url");
    return { items, cursor: next };
  }

  private async mustGetIssue(id: string): Promise<Item> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.issue(id) }),
    );
    if (!res.Item || res.Item.state === "filtered") throw notFound("issue not found");
    return res.Item;
  }

  private async readObject(key: string): Promise<string | undefined> {
    try {
      const res = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      return await res.Body?.transformToString("utf-8");
    } catch (err) {
      if ((err as { name?: string }).name === "NoSuchKey") return undefined;
      throw err;
    }
  }

  async getIssue(id: string): Promise<IssueDetailResponse> {
    const [item, place, highlights] = await Promise.all([
      this.mustGetIssue(id),
      this.nowReadingItem(),
      this.issueHighlights(id),
    ]);
    const keys = s3Keys(id);
    // Sanitized HTML expires after a year; the clean text is kept forever.
    let html = await this.readObject(keys.html);
    if (html === undefined) {
      const text =
        (await this.readObject(keys.text)) ?? "This issue's content is no longer stored.";
      const escaped = text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      html = `<pre style="white-space:pre-wrap;font-family:inherit">${escaped}</pre>`;
    }
    const position = place?.issueId === id ? (place.position as number) : 0;
    return {
      ...toListItem(item),
      fromAddr: item.fromAddr as string,
      unsubscribeUrl: item.unsubscribeUrl as string | undefined,
      html,
      // The reader goes back to the place in the issue Now reading points at (#44).
      ...(position > 0 && position < 1 ? { position } : {}),
      highlights,
    };
  }

  private async transact(items: NonNullable<TransactWriteCommandInput["TransactItems"]>) {
    try {
      // An ingest run may be bumping the same sender's counters right now: retry that clash.
      await retryOnConflict(() =>
        this.ddb.send(new TransactWriteCommand({ TransactItems: items })),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw conflict();
      throw err;
    }
  }

  private event(id: string, at: string, data: Item) {
    return {
      Put: {
        TableName: this.table,
        Item: { ...this.k.event(id, at, randomUUID().slice(0, 8)), ...data },
      },
    };
  }

  async setState(id: string, state: ReaderState): Promise<IssueListItem> {
    const item = await this.mustGetIssue(id);
    if (item.state === state) return toListItem(item);
    const now = new Date().toISOString();
    // Archiving a saved issue takes it off the Saved list too (#43): done with it.
    const unsave = state === "archived" && item.savedAt !== undefined;
    const savedAt = unsave ? undefined : (item.savedAt as string | undefined);
    const idx = this.k.issueIndex({
      id,
      senderId: item.senderId as string,
      receivedAt: item.receivedAt as string,
      state,
      rating: item.rating as Rating | undefined,
      ratedAt: item.ratedAt as string | undefined,
      savedAt,
    });
    const u = updateExpression({ state, stateChangedAt: now, ...idx.set }, [
      ...idx.remove,
      ...(unsave ? ["savedAt"] : []),
    ]);
    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: this.k.issue(id),
          UpdateExpression: u.expr,
          ConditionExpression: "#cur = :cur",
          ExpressionAttributeNames: { ...u.names, "#cur": "state" },
          ExpressionAttributeValues: { ...u.values, ":cur": item.state },
        },
      },
      this.event(id, now, { type: "state", value: state, prev: item.state }),
      ...(unsave ? [this.event(id, now, { type: "saved", value: false, prev: true })] : []),
    ]);
    return toListItem({ ...item, state, savedAt });
  }

  /**
   * Save an issue for later, or take it off the Saved list (#43). Saved issues leave Unread
   * whatever their state, and the archive rules skip them. An archived issue cannot be saved:
   * archiving is the end of the Saved list.
   */
  async setSaved(id: string, saved: boolean): Promise<IssueListItem> {
    const item = await this.mustGetIssue(id);
    if ((item.savedAt !== undefined) === saved) return toListItem(item);
    if (saved && item.state === "archived") throw badRequest("archived issues cannot be saved");
    const now = new Date().toISOString();
    const savedAt = saved ? now : undefined;
    const idx = this.k.issueIndex({
      id,
      senderId: item.senderId as string,
      receivedAt: item.receivedAt as string,
      state: item.state as IssueState,
      rating: item.rating as Rating | undefined,
      ratedAt: item.ratedAt as string | undefined,
      savedAt,
    });
    const u = updateExpression({ ...idx.set, ...(saved ? { savedAt: now } : {}) }, [
      ...idx.remove,
      ...(saved ? [] : ["savedAt"]),
    ]);
    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: this.k.issue(id),
          UpdateExpression: u.expr,
          // The indexes follow the state read above; another device may have changed either.
          ConditionExpression: `${saved ? "attribute_not_exists" : "attribute_exists"}(#sv) AND #st = :st`,
          ExpressionAttributeNames: { ...u.names, "#sv": "savedAt", "#st": "state" },
          ExpressionAttributeValues: { ...u.values, ":st": item.state },
        },
      },
      this.event(id, now, { type: "saved", value: saved, prev: !saved }),
    ]);
    return toListItem({ ...item, savedAt });
  }

  /**
   * Sandip moves an issue. Its stories move with it (#81), each as his own move, and the issue's
   * shelf follows them; an issue with no stories is moved itself.
   */
  async setShelf(id: string, shelf: Shelf): Promise<IssueListItem> {
    const [item, stories] = await Promise.all([this.mustGetIssue(id), this.storyShelves(id)]);
    const now = new Date().toISOString();
    const event = this.event(id, now, {
      type: "shelf",
      value: shelf,
      prev: (item.shelf as string) ?? null,
    });
    if (!stories.length) {
      if (item.shelf === shelf && byReader(item.shelfSetBy)) return toListItem(item);
      await this.transact([
        {
          Update: {
            TableName: this.table,
            Key: this.k.issue(id),
            UpdateExpression: "SET #sh = :sh, #by = :by",
            ConditionExpression: "attribute_exists(pk)",
            ExpressionAttributeNames: { "#sh": "shelf", "#by": "shelfSetBy" },
            ExpressionAttributeValues: { ":sh": shelf, ":by": READER_MOVE },
          },
        },
        event,
      ]);
      return toListItem({ ...item, shelf, shelfSetBy: READER_MOVE });
    }
    const moving = stories.filter((s) => s.shelf !== shelf || !byReader(s.shelfSetBy));
    if (!moving.length && item.shelf === shelf) return toListItem(item);
    for (const s of moving) await this.putStoryShelf(id, s, shelf, READER_MOVE);
    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: this.k.issue(id),
          UpdateExpression: "SET #sh = :sh, #by = :by",
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeNames: { "#sh": "shelf", "#by": "shelfSetBy" },
          ExpressionAttributeValues: { ":sh": shelf, ":by": "stories" },
        },
      },
      event,
    ]);
    return toListItem({ ...item, shelf, shelfSetBy: "stories" });
  }

  // ---------- Learning (#81) ----------

  /**
   * Learning stories for a view, newest first, each with its issue as a row. Unread reads the
   * LEARNING index; All and Archived read every story and keep the Learning ones. Muted
   * newsletters are hidden unless picked, except in Archived. Topics are the issue's, so they are
   * applied once the issues are read, reading on until the page is full.
   */
  async listLearning(
    view: Exclude<View, "saved">,
    opts: Omit<ListOptions, "shelf">,
  ): Promise<LearningListResponse> {
    const senders = await this.listSenders();
    const muted = senders.filter((s) => s.muted).map((s) => s.senderId);
    const starred = new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));
    const picked = opts.senderIds?.length ? opts.senderIds : undefined;
    const who = picked
      ? inFilter("senderId", "sid", picked)
      : view !== "archived" && muted.length
        ? inFilter("senderId", "m", muted.slice(0, 100), true)
        : undefined;
    const q: IndexQuery =
      view === "unread"
        ? {
            index: INDEX.unread,
            pkAttr: "gsi2pk",
            skAttr: "gsi2sk",
            pkValue: this.k.partition.learning,
            filter: who,
            attributes: STORY_ATTRIBUTES,
          }
        : {
            index: INDEX.list,
            pkAttr: "gsi1pk",
            skAttr: "gsi1sk",
            pkValue: this.k.partition.stories,
            filter: andFilters(
              who,
              { expr: "#lsh = :lsh", names: { "#lsh": "shelf" }, values: { ":lsh": "learning" } },
              view === "archived"
                ? {
                    expr: "#lst = :lst",
                    names: { "#lst": "state" },
                    values: { ":lst": "archived" },
                  }
                : {
                    expr: "attribute_not_exists(#lst) OR #lst <> :lst",
                    names: { "#lst": "state" },
                    values: { ":lst": "archived" },
                  },
            ),
            attributes: STORY_ATTRIBUTES,
          };

    const items: LearningItem[] = [];
    let cursor = opts.cursor;
    for (let round = 0; round < 5 && items.length < opts.limit; round++) {
      const page = await this.readRaw(q, opts.limit - items.length, cursor);
      items.push(...(await this.withIssues(page.items, starred, opts.topics)));
      cursor = page.cursor;
      if (!cursor) break;
    }
    return { items: inReadingOrder(items), ...(cursor ? { cursor } : {}) };
  }

  /** Stories in the order given, each with its issue as a row; those of a filtered issue go. */
  private async withIssues(
    stories: Item[],
    starred: Set<string>,
    topics?: string[],
  ): Promise<LearningItem[]> {
    const ids = [...new Set(stories.map((s) => s.id as string))];
    const issues = new Map(
      (
        await this.batchGet(
          ids.map((id) => this.k.issue(id)),
          LIST_ATTRIBUTES,
        )
      ).map((i) => [i.id as string, i]),
    );
    return stories.flatMap((s) => {
      const issue = issues.get(s.id as string);
      if (!issue || issue.state === "filtered") return [];
      if (topics?.length && !topics.includes(issue.topic as string)) return [];
      const row = toListItem(issue);
      return [
        {
          issue: starred.has(row.senderId) ? { ...row, mustRead: true } : row,
          story: toStory(s),
        },
      ];
    });
  }

  /** Single stories saved for later (#248), newest saved first, muted newsletters' too. */
  async listSavedStories(opts: { limit: number; cursor?: string }): Promise<LearningListResponse> {
    const q: IndexQuery = {
      index: INDEX.bySender,
      pkAttr: "gsi3pk",
      skAttr: "gsi3sk",
      pkValue: this.k.partition.savedStories,
      attributes: STORY_ATTRIBUTES,
    };
    const [senders, page] = await Promise.all([
      this.listSenders(),
      this.readRaw(q, opts.limit, opts.cursor),
    ]);
    const starred = new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));
    return {
      items: await this.withIssues(page.items, starred),
      ...(page.cursor ? { cursor: page.cursor } : {}),
    };
  }

  /**
   * A story's own state, or Sandip moving it (#81): a move is his, never undone by Jev or a
   * newsletter's setting, and the issue's shelf follows. Saving and rating it (#248) leave the
   * issue's own save and rating alone. Returns the story as it now is.
   */
  async setStory(id: string, n: number, patch: StoryPatch): Promise<IssueStory> {
    const issue = await this.mustGetIssue(id);
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.story(id, n), ConsistentRead: true }),
    );
    if (!res.Item) throw notFound("story not found");
    let s: Item = res.Item;
    if (patch.shelf && (s.shelf !== patch.shelf || !byReader(s.shelfSetBy))) {
      await this.putStoryShelf(id, s, patch.shelf, READER_MOVE);
      s = { ...s, shelf: patch.shelf, shelfSetBy: READER_MOVE };
      await this.deriveIssueShelf(id);
    }
    if (patch.state && patch.state !== ((s.state as StoryState | undefined) ?? "unread")) {
      await this.putStoryState(id, s, patch.state);
      // Archiving a saved story takes it off Saved, as with an issue (#43).
      s = {
        ...s,
        state: patch.state,
        ...(patch.state === "archived" ? { savedAt: undefined } : {}),
      };
    }
    if (patch.saved !== undefined && patch.saved !== (s.savedAt !== undefined)) {
      s = { ...s, savedAt: await this.putStorySaved(id, s, patch.saved) };
    }
    if (patch.rating !== undefined && patch.rating !== ((s.rating as Rating | undefined) ?? 0)) {
      await this.putStoryRating(id, s, issue.senderId as string, patch.rating);
      s = { ...s, rating: patch.rating || undefined };
    }
    return toStory(s);
  }

  /** Save a story for later, or take it off Saved (#248). An archived one cannot be saved. */
  private async putStorySaved(id: string, s: Item, saved: boolean): Promise<string | undefined> {
    if (saved && s.state === "archived") throw badRequest("archived stories cannot be saved");
    const n = s.n as number;
    const savedAt = saved ? new Date().toISOString() : undefined;
    const u = savedAt
      ? updateExpression({ savedAt, ...this.k.indexed(savedStoryIndex(id, n, savedAt)) }, [])
      : updateExpression({}, ["savedAt", "gsi3pk", "gsi3sk"]);
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.story(id, n),
          UpdateExpression: u.expr,
          // Not archived meanwhile on another device.
          ConditionExpression:
            "attribute_exists(pk)" +
            (saved ? " AND (attribute_not_exists(#cst) OR #cst <> :archived)" : ""),
          ExpressionAttributeNames: { ...u.names, ...(saved ? { "#cst": "state" } : {}) },
          ExpressionAttributeValues: saved ? { ...u.values, ":archived": "archived" } : undefined,
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw conflict();
      throw err;
    }
    return savedAt;
  }

  /**
   * A thumb on a story (#248): kept on the story, counted for its newsletter and logged, in one
   * transaction, like an issue's.
   */
  private async putStoryRating(id: string, s: Item, senderId: string, value: Rating | 0) {
    const n = s.n as number;
    const prev = (s.rating as Rating | undefined) ?? 0;
    const now = new Date().toISOString();
    const u = value
      ? updateExpression(
          { rating: value, ratedAt: now, ...this.k.indexed(ratedStoryIndex(id, n, now)) },
          [],
        )
      : updateExpression({}, ["rating", "ratedAt", "gsi4pk", "gsi4sk"]);
    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: this.k.story(id, n),
          UpdateExpression: u.expr,
          // Optimistic: whatever was read must still be there.
          ConditionExpression:
            "attribute_exists(pk) AND " +
            (prev === 0 ? "attribute_not_exists(#cur)" : "#cur = :cur"),
          ExpressionAttributeNames: { ...u.names, "#cur": "rating" },
          ExpressionAttributeValues: { ...u.values, ...(prev ? { ":cur": prev } : {}) },
        },
      },
      this.senderThumbs(senderId, prev, value),
      this.event(id, now, { type: "rating", n, value, prev }),
    ]);
  }

  /** A newsletter's thumb counts after one of its thumbs went from `prev` to `value`. */
  private senderThumbs(senderId: string, prev: Rating | 0, value: Rating | 0) {
    const change = (r: Rating) => (value === r ? 1 : 0) - (prev === r ? 1 : 0);
    return {
      Update: {
        TableName: this.table,
        Key: this.k.senderItem(senderId),
        UpdateExpression: "ADD up :du, down :dd",
        ExpressionAttributeValues: { ":du": change(1), ":dd": change(-1) },
      },
    };
  }

  /** A story's state with the Learning index that follows, if its shelf is still as read. */
  private async putStoryState(id: string, s: Item, state: StoryState) {
    const shelf = s.shelf as Shelf | undefined;
    const index = this.storyIndex({
      issueId: id,
      n: s.n as number,
      receivedAt: s.receivedAt as string,
      shelf,
      state,
    });
    // Unread is the absence of a state. An archived story is off Saved too (#248).
    const u = updateExpression({ ...(state === "unread" ? {} : { state }), ...index.set }, [
      ...(state === "unread" ? ["state"] : []),
      ...index.remove,
      ...(state === "archived" ? ["savedAt", "gsi3pk", "gsi3sk"] : []),
    ]);
    const values = { ...u.values, ...(shelf ? { ":csh": shelf } : {}) };
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.story(id, s.n as number),
          UpdateExpression: u.expr,
          ConditionExpression:
            "attribute_exists(pk) AND " + (shelf ? "#csh = :csh" : "attribute_not_exists(#csh)"),
          ExpressionAttributeNames: { ...u.names, "#csh": "shelf" },
          ExpressionAttributeValues: Object.keys(values).length ? values : undefined,
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw conflict();
      throw err;
    }
  }

  /** Unread Learning stories (#81) by newsletter and their issue's topic. */
  private async countLearning(): Promise<UnreadCount[]> {
    const stories = await this.queryAll({
      IndexName: INDEX.unread,
      KeyConditionExpression: "gsi2pk = :p",
      ExpressionAttributeValues: { ":p": this.k.partition.learning },
      ProjectionExpression: "id, senderId",
    });
    const ids = [...new Set(stories.map((s) => s.id as string))];
    const topics = new Map(
      (
        await this.batchGet(
          ids.map((id) => this.k.issue(id)),
          ["id", "topic", "state"],
        )
      )
        .filter((i) => i.state !== "filtered")
        .map((i) => [i.id as string, i.topic as string | undefined]),
    );
    const tally = new Map<string, UnreadCount>();
    for (const s of stories) {
      if (!topics.has(s.id as string)) continue;
      const topic = topics.get(s.id as string);
      const key = `${s.senderId as string}|${topic ?? ""}`;
      const t = tally.get(key);
      if (t) t.n++;
      else tally.set(key, { senderId: s.senderId as string, shelf: "learning", topic, n: 1 });
    }
    return [...tally.values()];
  }

  // ---------- story shelves (#81) ----------

  /** An issue's stories with their shelf fields and state, read fresh. */
  private storyShelves(id: string): Promise<Item[]> {
    return this.queryAll({
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :story)",
      ExpressionAttributeValues: { ":pk": this.k.issue(id).pk, ":story": "STORY#" },
      ProjectionExpression: "#n, receivedAt, shelf, shelfSetBy, learning, #st",
      ExpressionAttributeNames: { "#n": "n", "#st": "state" },
      ConsistentRead: true,
    });
  }

  /**
   * Put a story on a shelf with the Learning index that follows, provided its state is still the
   * one `s` was read with (a 409 otherwise).
   */
  private async putStoryShelf(id: string, s: Item, shelf: Shelf, by: StoryShelfSetBy) {
    const state = s.state as StoryState | undefined;
    const index = this.storyIndex({
      issueId: id,
      n: s.n as number,
      receivedAt: s.receivedAt as string,
      shelf,
      state,
    });
    const u = updateExpression({ shelf, shelfSetBy: by, ...index.set }, index.remove);
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.story(id, s.n as number),
          UpdateExpression: u.expr,
          ConditionExpression:
            "attribute_exists(pk) AND " + (state ? "#cst = :cst" : "attribute_not_exists(#cst)"),
          ExpressionAttributeNames: { ...u.names, "#cst": "state" },
          ExpressionAttributeValues: { ...u.values, ...(state ? { ":cst": state } : {}) },
        }),
      );
    } catch (err) {
      if (isConditionFailure(err)) throw conflict();
      throw err;
    }
  }

  /** Set an issue's shelf from its stories' (#81). Undefined for an issue with no stories. */
  private async deriveIssueShelf(id: string): Promise<Shelf | undefined> {
    const shelf = issueShelf(
      (await this.storyShelves(id)).map((s) => s.shelf as Shelf | undefined),
    );
    if (!shelf) return undefined;
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.issue(id),
        UpdateExpression: "SET shelf = :s, shelfSetBy = :by",
        ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeValues: { ":s": shelf, ":by": "stories" },
      }),
    );
    return shelf;
  }

  async setRating(id: string, value: Rating | 0): Promise<IssueListItem> {
    const item = await this.mustGetIssue(id);
    const prev = (item.rating as Rating | undefined) ?? 0;
    if (prev === value) return toListItem(item);

    const now = new Date().toISOString();
    const rating = value === 0 ? undefined : value;
    const idx = this.k.issueIndex({
      id,
      senderId: item.senderId as string,
      receivedAt: item.receivedAt as string,
      state: item.state as IssueState,
      rating,
      ratedAt: rating ? now : undefined,
      savedAt: item.savedAt as string | undefined,
    });
    const u = updateExpression({ ...idx.set, ...(rating ? { rating, ratedAt: now } : {}) }, [
      ...idx.remove,
      ...(rating ? [] : ["rating", "ratedAt"]),
    ]);

    await this.transact([
      {
        Update: {
          TableName: this.table,
          Key: this.k.issue(id),
          UpdateExpression: u.expr,
          // Optimistic: whatever we read must still be there (another device may have rated).
          ConditionExpression: prev === 0 ? "attribute_not_exists(#cur)" : "#cur = :cur",
          ExpressionAttributeNames: { ...u.names, "#cur": "rating" },
          ExpressionAttributeValues: { ...u.values, ...(prev === 0 ? {} : { ":cur": prev }) },
        },
      },
      this.senderThumbs(item.senderId as string, prev, value),
      this.event(id, now, { type: "rating", value, prev }),
    ]);
    return toListItem({ ...item, rating });
  }

  async logOpen(id: string): Promise<void> {
    const [, place] = await Promise.all([this.mustGetIssue(id), this.nowReadingItem()]);
    const now = new Date().toISOString();
    // Indexed by time for read history (#42).
    const open = { type: "open", ...this.k.openIndex(id, now) };
    // Now reading (#44) points at the issue opened last. Reopening it keeps the place, unless it
    // was finished: then it starts again from the top.
    const kept = place?.issueId === id ? (place.position as number) : 0;
    await Promise.all([
      this.ddb.send(new PutCommand(this.event(id, now, open).Put)),
      this.putNowReading(id, kept < 1 ? kept : 0, now),
    ]);
  }

  /**
   * A peek left open (#56) is a read too: indexed by time like an open, so read history lists the
   * issue. Now reading stays where it is, since a peek has no place to come back to.
   */
  async logPeek(id: string): Promise<void> {
    await this.mustGetIssue(id);
    const now = new Date().toISOString();
    const peek = { type: "peek", ...this.k.openIndex(id, now) };
    await this.ddb.send(new PutCommand(this.event(id, now, peek).Put));
  }

  // ---------- now reading (#44) ----------

  private async nowReadingItem(): Promise<Item | undefined> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.nowReading }),
    );
    return res.Item;
  }

  /** Point Now reading at an issue from `now`: rating it after that hides it. */
  private async putNowReading(id: string, position: number, now: string): Promise<void> {
    await this.ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...this.k.nowReading, issueId: id, position, since: now, at: now },
      }),
    );
  }

  /**
   * Save the place in an issue, 0 to 1, where 1 means finished. Usually the issue Now reading
   * already points at. A place saved in another issue means it is being read again (an older
   * window, after another device opened something), so Now reading moves back to it; finishing
   * such an issue leaves Now reading alone.
   */
  async savePosition(id: string, position: number): Promise<void> {
    const now = new Date().toISOString();
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.nowReading,
          UpdateExpression: "SET #p = :p, #at = :at",
          ConditionExpression: "#id = :id",
          ExpressionAttributeNames: { "#p": "position", "#at": "at", "#id": "issueId" },
          ExpressionAttributeValues: { ":p": position, ":at": now, ":id": id },
        }),
      );
    } catch (err) {
      if (!isConditionFailure(err)) throw err;
      await this.mustGetIssue(id);
      if (position < 1) await this.putNowReading(id, position, now);
    }
  }

  /** The issue to come back to, unless it was finished, archived, or rated after it was opened. */
  async nowReading(): Promise<NowReadingResponse> {
    const place = await this.nowReadingItem();
    if (!place || (place.position as number) >= 1) return {};
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.issue(place.issueId as string) }),
    );
    const item = res.Item;
    if (!item || item.state === "filtered" || item.state === "archived") return {};
    if (item.rating && (item.ratedAt as string) >= (place.since as string)) return {};
    return {
      nowReading: {
        issue: toListItem(item),
        position: place.position as number,
        at: place.at as string,
      },
    };
  }

  // ---------- read history (#42) ----------

  /**
   * The issues read on a reader's day (opened, or peeked at, #56), each once at its latest read,
   * latest first, with the nearest earlier and later days that have reads (so paging skips empty
   * days).
   */
  async history(day: string): Promise<HistoryResponse> {
    const { timeZone } = await this.settings();
    const { from, to } = readerDayBounds(day, timeZone);
    const [opens, before, after, senders] = await Promise.all([
      this.opensBetween(from, to),
      this.nearestOpen(from, "before"),
      this.nearestOpen(to, "after"),
      this.listSenders(),
    ]);
    const latest = new Map<string, { at: string; via: HistoryItem["via"] }>();
    for (const o of opens) {
      if ((latest.get(o.id)?.at ?? "") < o.at) latest.set(o.id, { at: o.at, via: o.via });
    }
    const starred = new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));
    const issues = await this.batchGet(
      [...latest.keys()].map((id) => this.k.issue(id)),
      LIST_ATTRIBUTES,
    );
    const items: HistoryItem[] = issues
      // An issue opened and later found to be account mail (#50) is no longer an issue.
      .filter((i) => i.state !== "filtered")
      .map((i) => ({
        ...toListItem(i),
        ...(starred.has(i.senderId as string) ? { mustRead: true } : {}),
        openedAt: latest.get(i.id as string)!.at,
        via: latest.get(i.id as string)!.via,
      }))
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
    return {
      day,
      items,
      ...(before ? { previousDay: readerDay(Date.parse(before), timeZone) } : {}),
      ...(after ? { nextDay: readerDay(Date.parse(after), timeZone) } : {}),
    };
  }

  /** Opens and peeks between two instants (inclusive), from the `OPENS` partition of `gsi1`. */
  private async opensBetween(
    from: string,
    to: string,
  ): Promise<{ id: string; at: string; via: HistoryItem["via"] }[]> {
    const out: { id: string; at: string; via: HistoryItem["via"] }[] = [];
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({
        IndexName: INDEX.list,
        KeyConditionExpression: "gsi1pk = :p AND gsi1sk BETWEEN :from AND :to",
        ExpressionAttributeValues: {
          ":p": this.k.partition.opens,
          ":from": from,
          ":to": `${to}\uffff`,
        },
        ProjectionExpression: "gsi1sk, #t",
        ExpressionAttributeNames: { "#t": "type" },
        ExclusiveStartKey: start,
      });
      for (const i of res.Items ?? []) {
        const [at, id] = (i.gsi1sk as string).split("#");
        out.push({ id: id!, at: at!, via: i.type === "peek" ? "peek" : "open" });
      }
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /** The time of the last read before `edge`, or the first after it. */
  private async nearestOpen(edge: string, side: "before" | "after"): Promise<string | undefined> {
    const res = await this.query({
      IndexName: INDEX.list,
      KeyConditionExpression:
        side === "before" ? "gsi1pk = :p AND gsi1sk < :edge" : "gsi1pk = :p AND gsi1sk > :edge",
      ExpressionAttributeValues: {
        ":p": this.k.partition.opens,
        ":edge": side === "before" ? edge : `${edge}\uffff`,
      },
      ProjectionExpression: "gsi1sk",
      ScanIndexForward: side === "after",
      Limit: 1,
    });
    const sk = res.Items?.[0]?.gsi1sk as string | undefined;
    return sk?.split("#")[0];
  }

  // ---------- stories (#15, #41) ----------

  /** The issue's stories from the story index, in the order they appear in it. */
  async stories(id: string): Promise<IssueStoriesResponse> {
    const [, res] = await Promise.all([
      this.mustGetIssue(id),
      this.query({
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :story)",
        ExpressionAttributeValues: { ":pk": this.k.issue(id).pk, ":story": "STORY#" },
        // Not the embedding: a few lines of text each.
        ProjectionExpression: "#n, #h, #s, #l, #nm, #sh, #tp, #st, #r, #sa",
        ExpressionAttributeNames: {
          "#n": "n",
          "#h": "headline",
          "#s": "summary",
          "#l": "link",
          "#nm": "names",
          "#sh": "shelf",
          "#tp": "topic",
          "#st": "state",
          "#r": "rating",
          "#sa": "savedAt",
        },
      }),
    ]);
    const stories = (res.Items ?? []).map(toStory);
    return { stories: stories.sort((a, b) => a.n - b.n) };
  }

  /** The issue's stories with their embeddings (#20), read now; any without one are left out. */
  async storyVectors(id: string): Promise<OwnStory[]> {
    const res = await this.query({
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :story)",
      ExpressionAttributeValues: { ":pk": this.k.issue(id).pk, ":story": "STORY#" },
      ProjectionExpression: "#n, #h, #sid, #at, #v",
      ExpressionAttributeNames: {
        "#n": "n",
        "#h": "headline",
        "#sid": "senderId",
        "#at": "receivedAt",
        "#v": "vector",
      },
    });
    return (res.Items ?? []).flatMap((s) => {
      const vector = s.vector instanceof Uint8Array ? toVector(s.vector) : undefined;
      if (vector?.length !== EMBED_DIMENSIONS || typeof s.receivedAt !== "string") return [];
      return [
        {
          issueId: id,
          n: s.n as number,
          headline: s.headline as string,
          senderId: s.senderId as string,
          receivedAt: s.receivedAt,
          vector,
        },
      ];
    });
  }

  // ---------- how this evolved (#19) ----------

  /** One story with its embedding and event, and its issue's newsletter, read now. */
  async timelineStory(id: string, n: number): Promise<TimelineStory | undefined> {
    const [issue, story] = await Promise.all([
      this.ddb.send(
        new GetCommand({
          TableName: this.table,
          Key: this.k.issue(id),
          ProjectionExpression: "#pub, #c",
          ExpressionAttributeNames: { "#pub": "publication", "#c": "storyCount" },
        }),
      ),
      this.ddb.send(new GetCommand({ TableName: this.table, Key: this.k.story(id, n) })),
    ]);
    const s = story.Item;
    if (!issue.Item || !s || typeof s.receivedAt !== "string") return undefined;
    const vector = s.vector instanceof Uint8Array ? toVector(s.vector) : undefined;
    return {
      issueId: id,
      n,
      senderId: s.senderId as string,
      receivedAt: s.receivedAt,
      // Without an embedding nothing is close, and there is no timeline to tell.
      vector: vector?.length === EMBED_DIMENSIONS ? vector : new Float32Array(0),
      headline: s.headline as string,
      summary: (s.summary as string | undefined) ?? "",
      names: (s.names as string[] | undefined) ?? [],
      eventId: (s.eventId as string | undefined) ?? storyRef(id, n),
      publication: issue.Item.publication as string,
      digest: ((issue.Item.storyCount as number | undefined) ?? 0) > 1,
    };
  }

  /** The timeline kept for an event, if one was written. */
  async getTimeline(eventId: string): Promise<Timeline | undefined> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.timeline(eventId) }),
    );
    const t = res.Item;
    if (!t) return undefined;
    return {
      gist: t.gist as string,
      points: t.points as Timeline["points"],
      at: t.at as string,
      stories: t.stories as number,
      ms: t.ms as number,
      cents: t.cents as number,
    };
  }

  async getTakes(eventId: string): Promise<Takes | undefined> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.takes(eventId) }),
    );
    const t = res.Item;
    if (!t) return undefined;
    return {
      gist: t.gist as string,
      groups: t.groups as Takes["groups"],
      at: t.at as string,
      newsletters: t.newsletters as number,
      ms: t.ms as number,
      cents: t.cents as number,
    };
  }

  /** A story as the source check reads it (#23): its link, and its issue's text while kept. */
  async sourceStory(
    id: string,
    n: number,
    opts: { text?: boolean } = {},
  ): Promise<SourceStory | undefined> {
    const [issue, story] = await Promise.all([
      this.ddb.send(
        new GetCommand({
          TableName: this.table,
          Key: this.k.issue(id),
          ProjectionExpression: "#pub, #st",
          ExpressionAttributeNames: { "#pub": "publication", "#st": "state" },
        }),
      ),
      this.ddb.send(
        new GetCommand({
          TableName: this.table,
          Key: this.k.story(id, n),
          ProjectionExpression: "#h, #s, #nm, #l",
          ExpressionAttributeNames: {
            "#h": "headline",
            "#s": "summary",
            "#nm": "names",
            "#l": "link",
          },
        }),
      ),
    ]);
    const s = story.Item;
    if (!issue.Item || issue.Item.state === "filtered" || !s) return undefined;
    const text = opts.text === false ? undefined : await this.readObject(s3Keys(id).text);
    return {
      issueId: id,
      n,
      publication: issue.Item.publication as string,
      headline: s.headline as string,
      summary: (s.summary as string | undefined) ?? "",
      names: (s.names as string[] | undefined) ?? [],
      ...(typeof s.link === "string" ? { link: s.link } : {}),
      ...(text ? { text } : {}),
    };
  }

  /** A story's kept check and its latest run (#23): one consistent read, as GET follows a run. */
  async getSource(id: string, n: number): Promise<{ check?: SourceCheck; run?: SourceRunItem }> {
    const res = await this.query({
      KeyConditionExpression: "pk = :pk",
      ExpressionAttributeValues: { ":pk": this.k.source(id, n).pk },
      ConsistentRead: true,
    });
    const items = res.Items ?? [];
    const c = items.find((i) => i.sk === this.k.source(id, n).sk);
    const r = items.find((i) => i.sk === this.k.sourceRun(id, n).sk);
    return {
      ...(c
        ? {
            check: {
              url: c.url as string,
              verdict: c.verdict as SourceCheck["verdict"],
              claims: c.claims as SourceCheck["claims"],
              ...(typeof c.note === "string" ? { note: c.note } : {}),
              ...(typeof c.original === "boolean" ? { original: c.original } : {}),
              ...(Array.isArray(c.path) ? { path: c.path as SourceHop[] } : {}),
              at: c.at as string,
              ms: c.ms as number,
              cents: c.cents as number,
            },
          }
        : {}),
      ...(r
        ? {
            run: {
              status: r.status as SourceRunItem["status"],
              since: r.since as string,
              ...(typeof r.none === "string" ? { none: r.none } : {}),
              ...(Array.isArray(r.pages) ? { pages: r.pages as SourceHop[] } : {}),
              ...(typeof r.reading === "string" ? { reading: r.reading } : {}),
            },
          }
        : {}),
    };
  }

  /** Marks a story's source check running, unless one that started after `staleBefore` is. */
  async startRun(id: string, n: number, since: string, staleBefore: string): Promise<boolean> {
    try {
      await this.ddb.send(
        new PutCommand({
          TableName: this.table,
          Item: { ...this.k.sourceRun(id, n), status: "running", since },
          ConditionExpression: "attribute_not_exists(pk) OR #st <> :running OR #since <= :stale",
          ExpressionAttributeNames: { "#st": "status", "#since": "since" },
          ExpressionAttributeValues: { ":running": "running", ":stale": staleBefore },
        }),
      );
      return true;
    } catch (err) {
      if (isConditionFailure(err)) return false;
      throw err;
    }
  }

  /** A running source check's pages so far (#128), and the one it is reading. */
  async progressRun(id: string, n: number, pages: SourceHop[], reading?: string): Promise<void> {
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.sourceRun(id, n),
        UpdateExpression: reading
          ? "SET #pages = :pages, #reading = :reading"
          : "SET #pages = :pages REMOVE #reading",
        ExpressionAttributeNames: { "#pages": "pages", "#reading": "reading" },
        ExpressionAttributeValues: reading
          ? { ":pages": pages, ":reading": reading }
          : { ":pages": pages },
      }),
    );
  }

  /** Ends a story's source check run with no check: why (`none`), or failed. */
  async endRun(id: string, n: number, none?: string): Promise<void> {
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.sourceRun(id, n),
        UpdateExpression: none
          ? "SET #st = :st, #none = :none REMOVE #reading"
          : "SET #st = :st REMOVE #none, #reading",
        ExpressionAttributeNames: { "#st": "status", "#none": "none", "#reading": "reading" },
        ExpressionAttributeValues: none ? { ":st": "none", ":none": none } : { ":st": "failed" },
      }),
    );
  }

  /** Keeps a source check for its story (#23), replacing any earlier one, and ends its run. */
  async putSource(id: string, n: number, check: StoredSource): Promise<void> {
    await this.ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: this.table, Item: { ...this.k.source(id, n), ...check } } },
          { Delete: { TableName: this.table, Key: this.k.sourceRun(id, n) } },
        ],
      }),
    );
  }

  /** Every prediction (#24): one partition, a few a day at most. */
  async listPredictions(): Promise<StoredPrediction[]> {
    const out: StoredPrediction[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const res = await this.query({
        KeyConditionExpression: "pk = :p",
        ExpressionAttributeValues: { ":p": this.k.predictionsPk },
        ExclusiveStartKey: start,
      });
      for (const i of res.Items ?? []) out.push(toPrediction(i));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /** Writes a prediction's settlement (#139), unless Sandip has set its verdict meanwhile. */
  async settlePrediction(id: string, s: Settlement): Promise<void> {
    const key = this.k.predictionFromId(id);
    if (!key) throw new Error(`not a prediction id: ${id}`);
    const set: Record<string, unknown> = {
      status: s.status,
      why: s.why,
      evidence: s.evidence,
      settledAt: s.settledAt,
      tries: s.tries,
      ...(s.nextTry ? { nextTry: s.nextTry } : {}),
      ...(s.model ? { settleModel: s.model } : {}),
      ...(s.inputTokens !== undefined ? { settleInputTokens: s.inputTokens } : {}),
      ...(s.outputTokens !== undefined ? { settleOutputTokens: s.outputTokens } : {}),
    };
    const names = Object.keys(set);
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: key,
          UpdateExpression:
            `SET ${names.map((n) => `#${n} = :${n}`).join(", ")}` +
            (s.nextTry ? "" : " REMOVE #nextTry"),
          ConditionExpression: "attribute_exists(pk) AND attribute_not_exists(setBy)",
          ExpressionAttributeNames: Object.fromEntries(
            [...names, "nextTry"].map((n) => [`#${n}`, n]),
          ),
          ExpressionAttributeValues: Object.fromEntries(names.map((n) => [`:${n}`, set[n]])),
        }),
      );
    } catch (err) {
      // Sandip set the verdict while it was being settled: his stands.
      if (!isConditionFailure(err)) throw err;
    }
  }

  /**
   * Sandip's verdict on a prediction (#140), which settling never changes; or, with null, the
   * prediction handed back to settling, open again with what settling wrote cleared.
   */
  async setPredictionVerdict(
    id: string,
    verdict: Verdict,
    at: string,
  ): Promise<StoredPrediction | undefined> {
    const key = this.k.predictionFromId(id);
    if (!key) return undefined;
    try {
      const res = await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: key,
          ...(verdict
            ? {
                UpdateExpression: "SET #st = :v, setBy = :reader, settledAt = :at",
                ExpressionAttributeValues: { ":v": verdict, ":reader": READER_MOVE, ":at": at },
              }
            : {
                UpdateExpression:
                  "SET #st = :open REMOVE setBy, why, evidence, settledAt, tries, nextTry",
                ExpressionAttributeValues: { ":open": "open" },
              }),
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeNames: { "#st": "status" },
          ReturnValues: "ALL_NEW",
        }),
      );
      return toPrediction(res.Attributes!);
    } catch (err) {
      if (isConditionFailure(err)) return undefined;
      throw err;
    }
  }

  /** Keeps takes for their event (#17), replacing any earlier ones. */
  async putTakes(eventId: string, takes: StoredTakes): Promise<void> {
    await this.ddb.send(
      new PutCommand({ TableName: this.table, Item: { ...this.k.takes(eventId), ...takes } }),
    );
  }

  /** Keeps a timeline for its event, replacing any earlier one. */
  async putTimeline(eventId: string, timeline: StoredTimeline): Promise<void> {
    await this.ddb.send(
      new PutCommand({ TableName: this.table, Item: { ...this.k.timeline(eventId), ...timeline } }),
    );
  }

  // ---------- follow a story (#22) ----------

  /** Every followed story: one partition, read consistently, so a follow lists at once. */
  async listFollows(): Promise<StoredFollow[]> {
    const items = await this.queryAll({
      KeyConditionExpression: "pk = :p",
      ExpressionAttributeValues: { ":p": this.k.followingPk },
      ConsistentRead: true,
    });
    return items.map((f) => ({
      eventId: f.eventId as string,
      issueId: f.issueId as string,
      n: f.n as number,
      headline: f.headline as string,
      publication: f.publication as string,
      followedAt: f.followedAt as string,
      ...(typeof f.movedAt === "string" ? { movedAt: f.movedAt } : {}),
      seenAt: f.seenAt as string,
      points: f.points as FollowPoint[],
      checked: (f.checked as string[] | undefined) ?? [],
    }));
  }

  async addFollow(follow: StoredFollow): Promise<boolean> {
    try {
      await this.ddb.send(
        new PutCommand({
          TableName: this.table,
          Item: { ...this.k.follow(follow.eventId), ...follow },
          ConditionExpression: "attribute_not_exists(pk)",
        }),
      );
      return true;
    } catch (err) {
      if (isConditionFailure(err)) return false;
      throw err;
    }
  }

  async deleteFollow(eventId: string): Promise<void> {
    await this.ddb.send(new DeleteCommand({ TableName: this.table, Key: this.k.follow(eventId) }));
  }

  async seeFollow(eventId: string, at: string): Promise<void> {
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.follow(eventId),
          UpdateExpression: "SET seenAt = :at",
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeValues: { ":at": at },
        }),
      );
    } catch (err) {
      // Unfollowed in the meantime: nothing to mark.
      if (!isConditionFailure(err)) throw err;
    }
  }

  // ---------- highlights (#166) ----------

  /** An issue's highlights, oldest first, read consistently so one just made is there. */
  async issueHighlights(issueId: string): Promise<Highlight[]> {
    const items = await this.queryAll({
      KeyConditionExpression: "pk = :pk AND begins_with(sk, :hl)",
      ExpressionAttributeValues: { ":pk": this.k.issue(issueId).pk, ":hl": "HL#" },
      ConsistentRead: true,
    });
    return items.map(toHighlight);
  }

  async putHighlight(h: Highlight): Promise<void> {
    const key = h.id.slice(h.issueId.length + 1);
    await this.ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          ...this.k.highlight(h.issueId, key),
          ...h,
          ...this.k.highlightIndex(h.issueId, key, h.createdAt),
        },
      }),
    );
  }

  async setHighlightNote(
    id: string,
    note: string | undefined,
    at: string,
  ): Promise<Highlight | undefined> {
    const key = this.k.highlightFromId(id);
    if (!key) return undefined;
    const u = updateExpression(
      note ? { note, updatedAt: at } : { updatedAt: at },
      note ? [] : ["note"],
    );
    try {
      const res = await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: key,
          UpdateExpression: u.expr,
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeNames: u.names,
          ExpressionAttributeValues: u.values,
          ReturnValues: "ALL_NEW",
        }),
      );
      return toHighlight(res.Attributes!);
    } catch (err) {
      if (isConditionFailure(err)) return undefined;
      throw err;
    }
  }

  async deleteHighlight(id: string): Promise<void> {
    const key = this.k.highlightFromId(id);
    if (key) await this.ddb.send(new DeleteCommand({ TableName: this.table, Key: key }));
  }

  /** Newest first from `gsi1`'s `HIGHLIGHTS`; `next` is the last one's sort key. */
  async listHighlights(
    limit: number,
    before?: string,
  ): Promise<{ items: Highlight[]; next?: string }> {
    const res = await this.query({
      IndexName: INDEX.list,
      KeyConditionExpression: before ? "gsi1pk = :p AND gsi1sk < :before" : "gsi1pk = :p",
      ExpressionAttributeValues: {
        ":p": this.k.partition.highlights,
        ...(before ? { ":before": before } : {}),
      },
      ScanIndexForward: false,
      // One more than asked, to know whether there is a next page.
      Limit: limit + 1,
    });
    const page = (res.Items ?? []).slice(0, limit);
    const more = (res.Items ?? []).length > limit;
    return {
      items: page.map(toHighlight),
      ...(more ? { next: page[page.length - 1]!.gsi1sk as string } : {}),
    };
  }

  // ---------- search (#53) and related stories (#20) ----------

  /** The corpus: every listed issue's words, and every story with its embedding. */
  async readCorpus(): Promise<{ issues: CorpusIssue[]; stories: CorpusStory[] }> {
    const words = {
      ProjectionExpression: "#id, #sid, #pub, #sub, #sum, #promo, #at",
      ExpressionAttributeNames: {
        "#id": "id",
        "#sid": "senderId",
        "#pub": "publication",
        "#sub": "subject",
        "#sum": "summary",
        "#promo": "promo",
        "#at": "receivedAt",
      },
    };
    const [inbox, archive, stories] = await Promise.all([
      this.queryAll({ ...words, ...this.partition(this.k.partition.inbox) }),
      this.queryAll({ ...words, ...this.partition(this.k.partition.archive) }),
      this.everyStory(),
    ]);
    const issues: CorpusIssue[] = [...inbox, ...archive].map((i) => ({
      id: i.id as string,
      senderId: i.senderId as string,
      publication: i.publication as string,
      subject: i.subject as string,
      summary: i.summary as string | undefined,
      promo: i.promo === true,
      receivedAt: i.receivedAt as string,
    }));
    return { issues, stories };
  }

  /** These issues as list rows, read now (#53); any filtered since they were found are left out. */
  async listItems(ids: string[]): Promise<IssueListItem[]> {
    const items = await this.batchGet(
      ids.map((id) => this.k.issue(id)),
      LIST_ATTRIBUTES,
    );
    return items.filter((i) => i.state !== "filtered").map(toListItem);
  }

  /**
   * Every story with its embedding: about 5 MB for 2,200 stories, so read a week at a time, eight
   * weeks at once, rather than one 1 MB page after another.
   */
  private async everyStory(): Promise<CorpusStory[]> {
    const first = await this.query({
      ...this.partition(this.k.partition.stories),
      ProjectionExpression: "gsi1sk",
      Limit: 1,
    });
    const oldest = first.Items?.[0]?.gsi1sk as string | undefined;
    if (!oldest) return [];
    const WEEK = 7 * 86_400_000;
    const weeks: string[] = [];
    for (let t = Date.parse(oldest.slice(0, 10)); t <= Date.now() + 86_400_000; t += WEEK) {
      weeks.push(new Date(t).toISOString());
    }
    const out: CorpusStory[] = [];
    for (let i = 0; i < weeks.length; i += 8) {
      const slices = await Promise.all(
        weeks.slice(i, i + 8).map((from) =>
          this.queryAll({
            IndexName: INDEX.list,
            // Sort keys are "<receivedAt>#<id>#<nn>", so none equals a week's bound.
            KeyConditionExpression: "gsi1pk = :p AND gsi1sk BETWEEN :from AND :to",
            ExpressionAttributeValues: {
              ":p": this.k.partition.stories,
              ":from": from,
              ":to": new Date(Date.parse(from) + WEEK).toISOString(),
            },
            ProjectionExpression: "#id, #n, #h, #s, #names, #v, #ev",
            ExpressionAttributeNames: {
              "#id": "id",
              "#n": "n",
              "#h": "headline",
              "#s": "summary",
              "#names": "names",
              "#v": "vector",
              "#ev": "eventId",
            },
          }),
        ),
      );
      for (const s of slices.flat()) {
        const vector = s.vector instanceof Uint8Array ? toVector(s.vector) : undefined;
        out.push({
          id: s.id as string,
          n: s.n as number,
          headline: s.headline as string,
          summary: (s.summary as string | undefined) ?? "",
          names: (s.names as string[] | undefined) ?? [],
          ...(typeof s.eventId === "string" ? { eventId: s.eventId } : {}),
          ...(vector?.length === EMBED_DIMENSIONS ? { vector } : {}),
        });
      }
    }
    return out;
  }

  private partition(p: string) {
    return {
      IndexName: INDEX.list,
      KeyConditionExpression: "gsi1pk = :p",
      ExpressionAttributeValues: { ":p": p },
    };
  }

  /** Every page of a query. */
  private async queryAll(input: Omit<QueryCommandInput, "TableName">): Promise<Item[]> {
    const out: Item[] = [];
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({ ...input, ExclusiveStartKey: start });
      out.push(...(res.Items ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  // ---------- senders ----------

  async listSenders(): Promise<SenderListItem[]> {
    const items: Item[] = [];
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({
        IndexName: INDEX.list,
        KeyConditionExpression: "gsi1pk = :p",
        ExpressionAttributeValues: { ":p": this.k.partition.senders },
        ExclusiveStartKey: start,
      });
      items.push(...(res.Items ?? []));
      start = res.LastEvaluatedKey;
    } while (start);
    return items.map(toSender);
  }

  async getSender(senderId: string): Promise<SenderDetailResponse> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.senderItem(senderId) }),
    );
    if (!res.Item) throw notFound("sender not found");
    const issues = await this.query({
      IndexName: INDEX.bySender,
      KeyConditionExpression: "gsi3pk = :p",
      ExpressionAttributeValues: { ":p": this.k.senderPartition(senderId) },
      ScanIndexForward: false,
      Limit: 100,
    });
    const record = trackRecord(await this.listPredictions(), senderId);
    return {
      ...toSender(res.Item),
      addresses: [...((res.Item.addresses as Set<string> | undefined) ?? [])].sort(),
      issues: (issues.Items ?? []).map(toListItem),
      ...(record ? { record } : {}),
    };
  }

  // ---------- subscription audit (#25, #150) ----------

  /** What the audit is worked out from: a month of issues, stories and opens, and every sender. */
  async readAudit(since: { issues: string; stories: string; opened: string }): Promise<AuditData> {
    const after = (p: string, from: string, attrs: string[]) =>
      this.queryAll({
        IndexName: INDEX.list,
        KeyConditionExpression: "gsi1pk = :p AND gsi1sk >= :from",
        ExpressionAttributeValues: { ":p": p, ":from": from },
        ProjectionExpression: attrs.map((_, k) => `#a${k}`).join(", "),
        ExpressionAttributeNames: Object.fromEntries(attrs.map((a, k) => [`#a${k}`, a])),
      });
    const issueAttrs = ["id", "senderId", "receivedAt", "rating", "promo"];
    const [inbox, archive, stories, opens, first, senders] = await Promise.all([
      after(this.k.partition.inbox, since.issues, issueAttrs),
      after(this.k.partition.archive, since.issues, issueAttrs),
      after(this.k.partition.stories, since.stories, [
        "id",
        "n",
        "senderId",
        "receivedAt",
        "headline",
        "eventId",
        "rating",
      ]),
      after(this.k.partition.opens, since.opened, ["gsi1sk"]),
      this.query({
        ...this.partition(this.k.partition.opens),
        ProjectionExpression: "gsi1sk",
        Limit: 1,
      }),
      this.listSenders(),
    ]);
    const firstOpen = (first.Items?.[0]?.gsi1sk as string | undefined)?.split("#")[0];
    return {
      ...(firstOpen ? { firstOpen } : {}),
      senders,
      issues: [...inbox, ...archive].map((i) => ({
        id: i.id as string,
        senderId: i.senderId as string,
        receivedAt: i.receivedAt as string,
        ...(i.rating === 1 || i.rating === -1 ? { rating: i.rating as Rating } : {}),
        ...(i.promo === true ? { promo: true } : {}),
      })),
      stories: stories.map((s) => ({
        id: s.id as string,
        n: s.n as number,
        senderId: s.senderId as string,
        receivedAt: s.receivedAt as string,
        headline: s.headline as string,
        ...(typeof s.eventId === "string" ? { eventId: s.eventId } : {}),
        ...(s.rating === 1 || s.rating === -1 ? { rating: s.rating as Rating } : {}),
      })),
      // Sort keys are "<openedAt>#<issueId>".
      opened: opens.map((o) => (o.gsi1sk as string).split("#")[1]!),
    };
  }

  // ---------- weekly tune-up (#26, #158) ----------

  /**
   * What the tune-up is worked out from: every issue and story (a few hundred bytes each, so a
   * couple of 1 MB pages), every sender, and the proposals put off.
   */
  async readTuneup(): Promise<TuneupData> {
    const all = (p: string, attrs: string[]) =>
      this.queryAll({
        ...this.partition(p),
        ProjectionExpression: attrs.map((_, k) => `#a${k}`).join(", "),
        ExpressionAttributeNames: Object.fromEntries(attrs.map((a, k) => [`#a${k}`, a])),
      });
    const issueAttrs = ["id", "senderId", "autoArchived"];
    const [inbox, archive, stories, senders, state] = await Promise.all([
      all(this.k.partition.inbox, issueAttrs),
      all(this.k.partition.archive, issueAttrs),
      all(this.k.partition.stories, [
        "id",
        "n",
        "senderId",
        "receivedAt",
        "headline",
        "learning",
        "shelf",
        "shelfSetBy",
      ]),
      this.listSenders(),
      this.ddb.send(new GetCommand({ TableName: this.table, Key: this.k.tuneup })),
    ]);
    const issue = (i: Item, archived: boolean) => ({
      id: i.id as string,
      senderId: i.senderId as string,
      ...(i.autoArchived === "promo" || i.autoArchived === "old-news"
        ? { autoArchived: i.autoArchived as "promo" | "old-news" }
        : {}),
      archived,
    });
    return {
      senders,
      issues: [...inbox.map((i) => issue(i, false)), ...archive.map((i) => issue(i, true))],
      stories: stories.map((s) => ({
        id: s.id as string,
        n: s.n as number,
        senderId: s.senderId as string,
        receivedAt: s.receivedAt as string,
        headline: s.headline as string,
        ...(typeof s.learning === "number" ? { learning: s.learning } : {}),
        ...(s.shelf === "news" || s.shelf === "learning" ? { shelf: s.shelf as Shelf } : {}),
        ...(s.shelfSetBy === "jev" || s.shelfSetBy === "sender" || byReader(s.shelfSetBy)
          ? { shelfSetBy: s.shelfSetBy as StoryShelfSetBy }
          : {}),
      })),
      dismissed: (state.Item?.dismissed as Record<string, number> | undefined) ?? {},
    };
  }

  async dismissTuneup(id: string, fixes: number): Promise<void> {
    // One item, so a first Not now creates the map and later ones add to it.
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.tuneup,
        UpdateExpression: "SET dismissed = if_not_exists(dismissed, :empty)",
        ExpressionAttributeValues: { ":empty": {} },
      }),
    );
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.tuneup,
        UpdateExpression: "SET dismissed.#id = :n",
        ExpressionAttributeNames: { "#id": id },
        ExpressionAttributeValues: { ":n": fixes },
      }),
    );
  }

  async updateSender(senderId: string, patch: SenderPatch): Promise<SenderListItem> {
    const { shelf, ...flags } = patch;
    const set: Record<string, unknown> = { ...flags, ...(shelf ? { shelf } : {}) };
    const u = updateExpression(set, shelf === null ? ["shelf"] : []);
    try {
      const res = await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.senderItem(senderId),
          UpdateExpression: u.expr,
          ConditionExpression: "attribute_exists(pk)",
          ExpressionAttributeNames: u.names,
          // A patch that only clears the shelf has no values, and DynamoDB rejects an empty map.
          ExpressionAttributeValues: Object.keys(u.values).length ? u.values : undefined,
          ReturnValues: "ALL_NEW",
        }),
      );
      if (shelf !== undefined) await this.reshelveSender(senderId, shelf);
      return toSender(res.Attributes!);
    } catch (err) {
      if (isConditionFailure(err)) throw notFound("sender not found");
      throw err;
    }
  }

  /**
   * Apply a sender's "always" shelf to its stories, and its issues follow (#81); clearing it hands
   * each story back to Jev's call. Sandip's moves keep his choice. An issue with no stories takes
   * the setting itself, and goes back to Claude's call before #81 when it is cleared.
   */
  private async reshelveSender(senderId: string, shelf: Shelf | null): Promise<void> {
    const issues = await this.queryAll({
      IndexName: INDEX.bySender,
      KeyConditionExpression: "gsi3pk = :p",
      ExpressionAttributeValues: { ":p": this.k.senderPartition(senderId) },
      ProjectionExpression: "id, shelfAuto, shelfSetBy",
    });

    const names = { "#sh": "shelf", "#by": "shelfSetBy" };
    const unstoried = (i: Item) => {
      const by = i.shelfSetBy as ShelfSetBy | undefined;
      if (byReader(by)) return undefined;
      if (shelf) {
        return {
          UpdateExpression: "SET #sh = :sh, #by = :by",
          ConditionExpression: "attribute_not_exists(#by) OR NOT (#by IN (:sandip, :reader))",
          ExpressionAttributeValues: {
            ":sh": shelf,
            ":by": "sender",
            ":sandip": "sandip",
            ":reader": READER_MOVE,
          },
        };
      }
      if (by !== "sender") return undefined;
      return i.shelfAuto
        ? {
            UpdateExpression: "SET #sh = :sh, #by = :by",
            ConditionExpression: "#by = :sender",
            ExpressionAttributeValues: { ":sh": i.shelfAuto, ":by": "claude", ":sender": "sender" },
          }
        : {
            UpdateExpression: "REMOVE #sh, #by",
            ConditionExpression: "#by = :sender",
            ExpressionAttributeValues: { ":sender": "sender" },
          };
    };
    const reshelve = async (i: Item) => {
      const id = i.id as string;
      const stories = await this.storyShelves(id);
      if (!stories.length) {
        const u = unstoried(i);
        if (!u) return;
        await this.ddb
          .send(
            new UpdateCommand({
              TableName: this.table,
              Key: this.k.issue(id),
              ExpressionAttributeNames: names,
              ...u,
            }),
          )
          .catch((err: unknown) => {
            // Sandip moved it in the meantime: his choice stands.
            if (!isConditionFailure(err)) throw err;
          });
        return;
      }
      for (const s of stories) {
        const next = storyShelf(
          {
            shelf: s.shelf as Shelf | undefined,
            shelfSetBy: s.shelfSetBy as StoryShelfSetBy | undefined,
            learning: s.learning as number | undefined,
          },
          shelf ?? undefined,
        );
        if (!next.shelf || (next.shelf === s.shelf && next.shelfSetBy === s.shelfSetBy)) continue;
        await this.putStoryShelf(id, s, next.shelf, next.shelfSetBy!);
      }
      await this.deriveIssueShelf(id);
    };
    for (let n = 0; n < issues.length; n += 5) {
      await Promise.all(issues.slice(n, n + 5).map(reshelve));
    }
  }

  async listTopics(): Promise<Topic[]> {
    const res = await this.ddb.send(new GetCommand({ TableName: this.table, Key: this.k.topics }));
    return (res.Item?.topics as Topic[] | undefined) ?? [];
  }

  // ---------- counts and summary ----------

  /**
   * Unread issues counted by sender, shelf and topic (muted senders are included), and how many
   * are saved for later (#43), whole or as single stories (#248).
   */
  async unreadCounts(): Promise<UnreadCountsResponse> {
    const saved = this.countIn(INDEX.unread, "gsi2pk", this.k.partition.saved);
    const savedStories = this.countIn(INDEX.bySender, "gsi3pk", this.k.partition.savedStories);
    const learning = this.countLearning();
    const tally = new Map<string, UnreadCount>();
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({
        IndexName: INDEX.unread,
        KeyConditionExpression: "gsi2pk = :p",
        ProjectionExpression: "#sid, #sh, #tp",
        ExpressionAttributeNames: { "#sid": "senderId", "#sh": "shelf", "#tp": "topic" },
        ExpressionAttributeValues: { ":p": this.k.partition.unread },
        ExclusiveStartKey: start,
      });
      for (const i of res.Items ?? []) {
        const key = `${i.senderId}|${i.shelf ?? ""}|${i.topic ?? ""}`;
        const t = tally.get(key);
        if (t) t.n++;
        else {
          tally.set(key, {
            senderId: i.senderId as string,
            shelf: i.shelf as Shelf | undefined,
            topic: i.topic as string | undefined,
            n: 1,
          });
        }
      }
      start = res.LastEvaluatedKey;
    } while (start);
    return {
      counts: [...tally.values()],
      saved: await saved,
      savedStories: await savedStories,
      learning: await learning,
    };
  }

  private async countIn(index: string, pkAttr: string, partition: string): Promise<number> {
    let n = 0;
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({
        IndexName: index,
        KeyConditionExpression: "#pk = :p",
        ExpressionAttributeNames: { "#pk": pkAttr },
        ExpressionAttributeValues: { ":p": partition },
        Select: "COUNT",
        ExclusiveStartKey: start,
      });
      n += res.Count ?? 0;
      start = res.LastEvaluatedKey;
    } while (start);
    return n;
  }

  /**
   * The most relevant unread News from the last two weeks, best first and at most three from one
   * newsletter, scored at read time (docs/architecture.md section 11). Nothing is stored.
   */
  async summary(limit = 20): Promise<SummaryResponse> {
    const now = Date.now();
    const { timeZone } = await this.settings();
    const since = new Date(now - CANDIDATE_DAYS * 86_400_000).toISOString();
    const [senders, taste] = await Promise.all([this.listSenders(), this.taste(false)]);
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const starred = new Set(senders.filter((s) => s.mustRead).map((s) => s.senderId));

    const news = shelfFilter("news");
    const items: Item[] = [];
    let start: Item | undefined;
    do {
      const res: QueryCommandOutput = await this.query({
        IndexName: INDEX.unread,
        KeyConditionExpression: "gsi2pk = :p AND gsi2sk > :since",
        FilterExpression: news.expr,
        ExpressionAttributeNames: news.names,
        ExpressionAttributeValues: {
          ":p": this.k.partition.unread,
          ":since": since,
          ...news.values,
        },
        ExclusiveStartKey: start,
      });
      items.push(...(res.Items ?? []).filter((i) => !muted.has(i.senderId as string)));
      start = res.LastEvaluatedKey;
    } while (start);

    const vectors = await this.embeddings(items.map((i) => i.id as string));
    const ranked = rank({
      candidates: items.map((i) => ({
        id: i.id as string,
        senderId: i.senderId as string,
        receivedAt: i.receivedAt as string,
        vector: vectors.get(i.id as string),
      })),
      senders: new Map(
        senders.map((s) => [s.senderId, { mustRead: s.mustRead, up: s.up, down: s.down }]),
      ),
      ...taste,
      now,
      day: readerDay(now, timeZone),
    });
    const byId = new Map(items.map((i) => [i.id as string, i]));
    const picked = pickTop(ranked, limit);
    const day = readerDay(now, timeZone);
    const [digest, digestStats, narrative] = await Promise.all([
      this.todaysDigest(
        day,
        picked.slice(0, DIGEST_SIZE).map((r) => r.id),
      ),
      this.digestStats(now),
      this.narrative(now),
    ]);
    return {
      digest: digest?.ids ?? [],
      ...(digest ? { digestAt: digest.at } : {}),
      digestStats,
      ...(narrative ? { narrative } : {}),
      items: picked.map((r) => {
        const item = toListItem(byId.get(r.id)!);
        return {
          ...item,
          scoreReason: r.reason,
          ...(starred.has(item.senderId) ? { mustRead: true } : {}),
        };
      }),
      candidates: items.length,
    };
  }

  /**
   * Issues related to `id` as a whole (#20, first version): nearest neighbours over every stored
   * issue's embedding, at read time, for an issue not split into stories. Promos and muted
   * newsletters stay out. Fine to a few thousand issues; past that, keep the vectors packed in
   * one object instead of reading them item by item.
   */
  async relatedIssues(id: string): Promise<RelatedResponse> {
    const [items, senders] = await Promise.all([this.everyIssue(), this.listSenders()]);
    const muted = new Set(senders.filter((s) => s.muted).map((s) => s.senderId));
    const vectors = await this.embeddings(
      items.map((i) => i.id as string),
      true,
    );
    const byId = new Map(items.map((i) => [i.id as string, i]));
    const res = relatedIssues(
      id,
      items.flatMap((i) => {
        const vector = vectors.get(i.id as string);
        return vector
          ? [
              {
                id: i.id as string,
                senderId: i.senderId as string,
                receivedAt: i.receivedAt as string,
                vector,
              },
            ]
          : [];
      }),
      { eligible: (c) => !muted.has(c.senderId) && byId.get(c.id)?.promo !== true },
    );
    const item = (m: RelatedMatch): RelatedItem => ({
      ...toListItem(byId.get(m.id)!),
      similarity: Math.round(m.similarity * 1000) / 1000,
    });
    return { earlier: res.earlier.map(item), since: res.since.map(item) };
  }

  /** Every issue that is not filtered out: the inbox and the archive. */
  private async everyIssue(): Promise<Item[]> {
    const out: Item[] = [];
    for (const partition of [this.k.partition.inbox, this.k.partition.archive]) {
      let start: Item | undefined;
      do {
        const res: QueryCommandOutput = await this.query({
          IndexName: INDEX.list,
          KeyConditionExpression: "gsi1pk = :p",
          ExpressionAttributeValues: { ":p": partition },
          ExclusiveStartKey: start,
        });
        out.push(...(res.Items ?? []));
        start = res.LastEvaluatedKey;
      } while (start);
    }
    return out;
  }

  /**
   * Today's digest (#5): the Summary's top 5 the first time it is shown in the reader's day, kept
   * as shown so the success measure can check them later. Later calls return what was logged.
   */
  private async todaysDigest(
    day: string,
    top: string[],
  ): Promise<{ ids: string[]; at: string } | undefined> {
    const key = this.k.digest(day);
    return (await this.firstShown(key)) ?? (top.length ? this.logFirstShown(key, top) : undefined);
  }

  /** What a page showed first on a day, once logged. */
  private async firstShown(key: {
    pk: string;
    sk: string;
  }): Promise<{ ids: string[]; at: string } | undefined> {
    const item = (await this.ddb.send(new GetCommand({ TableName: this.table, Key: key }))).Item;
    return item && { ids: (item.ids as string[] | undefined) ?? [], at: item.at as string };
  }

  /** Log it, unless another request did first: returns what the day keeps. */
  private async logFirstShown(key: { pk: string; sk: string }, ids: string[]) {
    const at = new Date().toISOString();
    try {
      await this.ddb.send(
        new PutCommand({
          TableName: this.table,
          Item: { ...key, ids, at },
          ConditionExpression: "attribute_not_exists(pk)",
        }),
      );
      return { ids, at };
    } catch (err) {
      if (!isConditionFailure(err)) throw err;
      return (await this.firstShown(key)) ?? { ids, at };
    }
  }

  // ---------- the front page (#244) ----------

  /**
   * Stories received between two times, with their embeddings, a day per query at once; with an
   * event, only its own.
   */
  async storiesBetween(fromIso: string, toIso: string, eventId?: string): Promise<StoredStory[]> {
    const DAY = 86_400_000;
    const to = Date.parse(toIso);
    const days: [string, string][] = [];
    for (let t = Date.parse(fromIso); t < to; t += DAY) {
      days.push([new Date(t).toISOString(), new Date(Math.min(t + DAY, to)).toISOString()]);
    }
    const names = Object.fromEntries(FRONT_ATTRIBUTES.map((a, i) => [`#a${i}`, a]));
    const slices = await Promise.all(
      days.map(([from, until]) =>
        this.queryAll({
          IndexName: INDEX.list,
          // Sort keys are "<receivedAt>#<id>#<nn>", so none equals a bound.
          KeyConditionExpression: "gsi1pk = :p AND gsi1sk BETWEEN :from AND :to",
          ExpressionAttributeValues: {
            ":p": this.k.partition.stories,
            ":from": from,
            ":to": until,
            ...(eventId ? { ":ev": eventId } : {}),
          },
          ...(eventId ? { FilterExpression: "#ev = :ev" } : {}),
          ProjectionExpression: Object.keys(names).join(", "),
          ExpressionAttributeNames: { ...names, ...(eventId ? { "#ev": "eventId" } : {}) },
        }),
      ),
    );
    return slices.flat().map(toStoredStory);
  }

  /** The newest unread Learning stories (#81), whatever their age. */
  async unreadLearning(limit: number): Promise<StoredStory[]> {
    const names = Object.fromEntries(FRONT_ATTRIBUTES.map((a, i) => [`#a${i}`, a]));
    const res = await this.query({
      IndexName: INDEX.unread,
      KeyConditionExpression: "gsi2pk = :p",
      ExpressionAttributeValues: { ":p": this.k.partition.learning },
      ProjectionExpression: Object.keys(names).join(", "),
      ExpressionAttributeNames: names,
      ScanIndexForward: false,
      Limit: limit,
    });
    return (res.Items ?? []).map(toStoredStory);
  }

  /** These stories by key ("<issueId>#<nn>"), read now; any gone are left out. */
  async storiesAt(refs: string[]): Promise<StoredStory[]> {
    const items = await this.batchGet(
      refs.map((ref) => this.storyKeyOf(ref)),
      FRONT_ATTRIBUTES,
    );
    return items.map(toStoredStory);
  }

  /** A story's key from its ref, "<issueId>#<nn>". */
  private storyKeyOf(ref: string) {
    const at = ref.lastIndexOf("#");
    return this.k.story(ref.slice(0, at), Number(ref.slice(at + 1)));
  }

  /** An issue's clean text (#247), while it is kept. */
  issueText(id: string): Promise<string | undefined> {
    return this.readObject(s3Keys(id).text);
  }

  /** The day's five as first shown, once they were. */
  async frontFive(day: string): Promise<string[] | undefined> {
    return (await this.firstShown(this.k.front(day)))?.ids;
  }

  /** Keep the day's five; returns the ones kept, another request's when it came first. */
  async keepFrontFive(day: string, refs: string[]): Promise<string[]> {
    return (await this.logFirstShown(this.k.front(day), refs)).ids;
  }

  /**
   * What ranking knows of the reader: their interests, and the issues and single stories (#248)
   * they rated. `keep` keeps the issues' vectors with this instance (see `embeddings`).
   */
  async taste(keep = true): Promise<{ interests: InterestVector[]; rated: RatedIssue[] }> {
    const [interests, issues, stories] = await Promise.all([
      this.interestVectors(),
      this.ratedIssues(),
      this.ratedStories(),
    ]);
    const vectors = await this.embeddings(
      issues.map((r) => r.id),
      keep,
    );
    const rated = issues.flatMap((r) => {
      const vector = vectors.get(r.id);
      return vector ? [{ ...r, vector }] : [];
    });
    return { interests, rated: [...rated, ...stories] };
  }

  /** The latest narrative of the day's news (#18), if it was written in the last 24 hours. */
  async narrative(now: number): Promise<Narrative | undefined> {
    const res = await this.ddb.send(
      new GetCommand({ TableName: this.table, Key: this.k.narrative }),
    );
    const n = res.Item;
    if (!n || now - Date.parse(n.at as string) > 24 * 3_600_000) return undefined;
    return {
      at: n.at as string,
      threads: n.threads as Narrative["threads"],
      stories: n.stories as number,
      newsletters: n.newsletters as number,
    };
  }

  /**
   * The success measure (#5): of what the last 14 days' fives held, each counted once, how many
   * have a thumbs up (useful) and a thumbs down by now. The PRD's aim: 3 of every 5 up. A day's
   * five are the Summary's issues, the front page's stories (#258), or both when both were opened;
   * a story goes by its own thumb.
   */
  private async digestStats(now = Date.now()): Promise<DigestStats> {
    const { timeZone } = await this.settings();
    const days = recentDays(now, DIGEST_DAYS, timeZone);
    const [digests, fronts] = await Promise.all([
      this.batchGet(
        days.map((day) => this.k.digest(day)),
        ["pk", "ids"],
      ),
      this.batchGet(
        days.map((day) => this.k.front(day)),
        ["pk", "ids"],
      ),
    ]);
    const shown = (kept: Item[]) => [
      ...new Set(kept.flatMap((d) => (d.ids as string[] | undefined) ?? [])),
    ];
    const issues = shown(digests);
    const stories = shown(fronts);
    const rated = await this.batchGet(
      [...issues.map((id) => this.k.issue(id)), ...stories.map((ref) => this.storyKeyOf(ref))],
      ["rating"],
    );
    // Both keys end in their day: DIGEST#<day> and FRONT#<day>.
    const dayOf = (d: Item) => (d.pk as string).split("#").at(-1);
    return {
      days: new Set([...digests, ...fronts].map(dayOf)).size,
      shown: issues.length + stories.length,
      useful: rated.filter((i) => i.rating === 1).length,
      notUseful: rated.filter((i) => i.rating === -1).length,
    };
  }

  /** BatchGetItem in chunks of 100, retrying what DynamoDB leaves unprocessed. */
  private async batchGet(keys: Record<string, unknown>[], attributes: string[]): Promise<Item[]> {
    const out: Item[] = [];
    const names = Object.fromEntries(attributes.map((a, i) => [`#a${i}`, a]));
    for (let n = 0; n < keys.length; n += 100) {
      let todo: Record<string, unknown>[] | undefined = keys.slice(n, n + 100);
      for (let attempt = 0; todo?.length && attempt < 5; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        const res: BatchGetCommandOutput = await this.ddb.send(
          new BatchGetCommand({
            RequestItems: {
              [this.table]: {
                Keys: todo,
                ProjectionExpression: Object.keys(names).join(", "),
                ExpressionAttributeNames: names,
              },
            },
          }),
        );
        out.push(...(res.Responses?.[this.table] ?? []));
        todo = res.UnprocessedKeys?.[this.table]?.Keys;
      }
    }
    return out;
  }

  /** The five interests' embeddings, written by enrichment; empty until the first run. */
  /** Adds a model call to the reader's usage for their day (#208). */
  async recordUsage(feature: Feature, use: Omit<Use, "calls">, at = Date.now()): Promise<void> {
    const { timeZone } = await this.settings();
    const a = (c: keyof Use) => useAttribute(feature, c);
    await this.ddb.send(
      new UpdateCommand({
        TableName: this.table,
        Key: this.k.usage(readerDay(at, timeZone)),
        UpdateExpression: "ADD #c :one, #i :in, #o :out, #ct :cents",
        ExpressionAttributeNames: {
          "#c": a("calls"),
          "#i": a("inputTokens"),
          "#o": a("outputTokens"),
          "#ct": a("cents"),
        },
        ExpressionAttributeValues: {
          ":one": 1,
          ":in": use.inputTokens,
          ":out": use.outputTokens,
          ":cents": use.cents,
        },
      }),
    );
  }

  /**
   * Counts one use of a limited feature (#209), unless the reader has had the day's: true when
   * counted. One conditional update, so two at once cannot both take the last one.
   */
  async takeUse(feature: Limited): Promise<{ ok: boolean; limit: number }> {
    const { timeZone, limits } = await this.settings();
    const limit = limits?.[feature] ?? DAILY_LIMITS[feature];
    try {
      await this.ddb.send(
        new UpdateCommand({
          TableName: this.table,
          Key: this.k.usage(readerDay(Date.now(), timeZone)),
          UpdateExpression: "ADD #u :one",
          ConditionExpression: "attribute_not_exists(#u) OR #u < :limit",
          ExpressionAttributeNames: { "#u": usesAttribute(feature) },
          ExpressionAttributeValues: { ":one": 1, ":limit": limit },
        }),
      );
      return { ok: true, limit };
    } catch (err) {
      if (isConditionFailure(err)) return { ok: false, limit };
      throw err;
    }
  }

  /**
   * Deletes everything the reader has (#220): every item under their keys, their settings and
   * interests, and their issues' stored mail. Only on reader keys: on today's keys there is one
   * library, and nothing here may delete it.
   */
  async deleteEverything(): Promise<{ items: number; objects: number }> {
    if (!this.reader || !this.k.prefix) throw new Error("deleting needs a reader on reader keys");
    const keys: { pk: string; sk: string }[] = [];
    const objects: string[] = [];
    let start: Item | undefined;
    do {
      const page: ScanCommandOutput = await this.ddb.send(
        new ScanCommand({
          TableName: this.table,
          FilterExpression: "begins_with(pk, :own)",
          ExpressionAttributeValues: { ":own": this.k.prefix },
          ProjectionExpression: "pk, sk, s3Keys",
          ExclusiveStartKey: start,
        }),
      );
      for (const i of page.Items ?? []) {
        keys.push({ pk: i.pk as string, sk: i.sk as string });
        const s3 = i.s3Keys as Record<string, unknown> | undefined;
        for (const v of Object.values(s3 ?? {})) if (typeof v === "string") objects.push(v);
      }
      start = page.LastEvaluatedKey;
    } while (start);
    keys.push(settingsKey(this.reader.id), interestsKey(this.reader.id));
    for (let n = 0; n < keys.length; n += 25) {
      let batch: Record<string, unknown>[] | undefined = keys
        .slice(n, n + 25)
        .map((Key) => ({ DeleteRequest: { Key } }));
      for (let tries = 0; batch?.length && tries < 8; tries++) {
        const res = await this.ddb.send(
          new BatchWriteCommand({ RequestItems: { [this.table]: batch as never } }),
        );
        batch = res.UnprocessedItems?.[this.table] as Record<string, unknown>[] | undefined;
        if (batch?.length) await new Promise((r) => setTimeout(r, 100 * 2 ** tries));
      }
      if (batch?.length) throw new Error(`${batch.length} items not deleted`);
    }
    for (let n = 0; n < objects.length; n += 1000) {
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: objects.slice(n, n + 1000).map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
    return { items: keys.length, objects: objects.length };
  }

  /**
   * Whether the reader has been through onboarding (#221): true on today's keys (one library),
   * for the owner, and once their settings are saved; false for a new reader.
   */
  async onboarded(): Promise<boolean> {
    if (!this.reader || !this.k.prefix) return true;
    const item = await this.ddb.send(
      new GetCommand({
        TableName: this.table,
        Key: settingsKey(this.reader.id),
        ProjectionExpression: "pk",
      }),
    );
    if (item.Item) return true;
    return (await this.owner())?.id === this.reader.id;
  }

  /** Whether this repository may delete its reader: on reader keys, and not the owner (#220). */
  async deletable(): Promise<"yes" | "today's keys" | "owner"> {
    if (!this.reader || !this.k.prefix) return "today's keys";
    return (await this.owner())?.id === this.reader.id ? "owner" : "yes";
  }

  /** Everything Nutgraf keeps for the reader (#219), newsletters' own text left out. */
  async exportData(): Promise<ReaderExport> {
    const [settings, issues, stories, newsletters, predictions, following, history, usage] =
      await Promise.all([
        this.settings(true),
        this.everyIssue(),
        this.markedStories(),
        this.listSenders(),
        this.listPredictions(),
        this.listFollows(),
        this.opensBetween("0", "9"),
        this.usage(366),
      ]);
    const highlights: Highlight[] = [];
    let before: string | undefined;
    do {
      const page = await this.listHighlights(200, before);
      highlights.push(...page.items);
      before = page.next;
    } while (before);
    const { limits: _limits, ...own } = settings;
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    return {
      about: EXPORT_ABOUT,
      exportedAt: new Date().toISOString(),
      ...(this.reader ? { reader: this.reader.id } : {}),
      settings: own,
      newsletters: newsletters.map((s) => ({
        senderId: s.senderId,
        publication: s.publication,
        ...(s.muted ? { muted: true } : {}),
        ...(s.mustRead ? { mustRead: true } : {}),
        ...(s.shelf ? { shelf: s.shelf } : {}),
        up: s.up,
        down: s.down,
        issueCount: s.issueCount,
      })),
      issues: issues
        .map((i) => ({
          id: i.id as string,
          publication: i.publication as string,
          subject: i.subject as string,
          receivedAt: i.receivedAt as string,
          state: i.state as string,
          ...(typeof i.rating === "number" ? { rating: i.rating } : {}),
          ...(str(i.ratedAt) ? { ratedAt: str(i.ratedAt) } : {}),
          ...(str(i.savedAt) ? { savedAt: str(i.savedAt) } : {}),
          ...(str(i.summary) ? { summary: str(i.summary) } : {}),
          ...(str(i.topic) ? { topic: str(i.topic) } : {}),
          ...(str(i.shelf) ? { shelf: str(i.shelf) } : {}),
          ...(str(i.viewOnlineUrl) ? { viewOnlineUrl: str(i.viewOnlineUrl) } : {}),
        }))
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)),
      stories: stories
        .sort(
          (a, b) =>
            (b.receivedAt as string).localeCompare(a.receivedAt as string) ||
            (a.n as number) - (b.n as number),
        )
        .map((s) => ({
          issueId: s.id as string,
          n: s.n as number,
          headline: s.headline as string,
          ...(typeof s.rating === "number" ? { rating: s.rating } : {}),
          ...(str(s.ratedAt) ? { ratedAt: str(s.ratedAt) } : {}),
          ...(str(s.savedAt) ? { savedAt: str(s.savedAt) } : {}),
        })),
      highlights,
      predictions,
      following,
      history: history.sort((a, b) => b.at.localeCompare(a.at)),
      usage: usage.days,
    };
  }

  /** Every story saved or rated on its own (#248), once each. */
  private async markedStories(): Promise<Item[]> {
    const read = (IndexName: string, pkAttr: string, partition: string) =>
      this.queryAll({
        IndexName,
        KeyConditionExpression: "#pk = :p",
        ExpressionAttributeNames: { "#pk": pkAttr, "#n": "n" },
        ExpressionAttributeValues: { ":p": partition },
        ProjectionExpression: "id, #n, headline, receivedAt, rating, ratedAt, savedAt",
      });
    const [saved, rated] = await Promise.all([
      read(INDEX.bySender, "gsi3pk", this.k.partition.savedStories),
      read(INDEX.rated, "gsi4pk", this.k.partition.ratedStories),
    ]);
    const byRef = new Map(
      [...saved, ...rated].map((s) => [storyRef(s.id as string, s.n as number), s]),
    );
    return [...byRef.values()];
  }

  /** The reader's usage for their last `days` days, newest first (#208). */
  async usage(days = 30): Promise<UsageResponse> {
    const { timeZone } = await this.settings();
    const from = addDays(readerDay(Date.now(), timeZone), 1 - days);
    const res = await this.ddb.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: "pk = :pk AND sk >= :from",
        ExpressionAttributeValues: { ":pk": this.k.usagePk, ":from": from },
        ScanIndexForward: false,
      }),
    );
    return { days: (res.Items ?? []).map(dayUsageOf) };
  }

  /** The reader's own interests once they set some (#187), today's (`CONFIG/INTERESTS`) before. */
  private async interestVectors(): Promise<InterestVector[]> {
    const own = this.reader
      ? (
          await this.ddb.send(
            new GetCommand({ TableName: this.table, Key: interestsKey(this.reader.id) }),
          )
        ).Item
      : undefined;
    const item =
      own ??
      (await this.ddb.send(new GetCommand({ TableName: this.table, Key: this.k.interests }))).Item;
    const list = (item?.interests as { name: string; vector: Uint8Array }[] | undefined) ?? [];
    return list.map((i) => ({ name: i.name, vector: toVector(i.vector) }));
  }

  async putInterestVectors(interests: EmbeddedInterest[]): Promise<void> {
    if (!this.reader) throw badRequest("no reader");
    await this.ddb.send(
      new PutCommand({
        TableName: this.table,
        Item: {
          ...interestsKey(this.reader.id),
          interests: interests.map((i) => ({
            name: i.name,
            text: i.text,
            vector: new Uint8Array(new Float32Array(i.vector).buffer),
          })),
          model: EMBED_MODEL,
          at: new Date().toISOString(),
        },
      }),
    );
  }

  /** The most recent ratings (the taste profile fades them over 60 days anyway). */
  private async ratedIssues() {
    const res = await this.query({
      IndexName: INDEX.rated,
      KeyConditionExpression: "gsi4pk = :p",
      ProjectionExpression: "#id, #r, #at, #sub",
      ExpressionAttributeNames: {
        "#id": "id",
        "#r": "rating",
        "#at": "ratedAt",
        "#sub": "subject",
      },
      ExpressionAttributeValues: { ":p": this.k.partition.rated },
      ScanIndexForward: false,
      Limit: 300,
    });
    return (res.Items ?? [])
      .filter((i) => i.rating === 1 || i.rating === -1)
      .map((i) => ({
        id: i.id as string,
        subject: (i.subject as string | undefined) ?? "",
        rating: i.rating as Rating,
        ratedAt: i.ratedAt as string,
      }));
  }

  /** The most recent thumbs on single stories (#248), each with the story's own embedding. */
  private async ratedStories(): Promise<RatedIssue[]> {
    const res = await this.query({
      IndexName: INDEX.rated,
      KeyConditionExpression: "gsi4pk = :p",
      ProjectionExpression: "#id, #n, #r, #at, #h, #v",
      ExpressionAttributeNames: {
        "#id": "id",
        "#n": "n",
        "#r": "rating",
        "#at": "ratedAt",
        "#h": "headline",
        "#v": "vector",
      },
      ExpressionAttributeValues: { ":p": this.k.partition.ratedStories },
      ScanIndexForward: false,
      // About 5 KB each with its embedding, so one page.
      Limit: 200,
    });
    return (res.Items ?? [])
      .filter((s) => (s.rating === 1 || s.rating === -1) && s.vector)
      .map((s) => ({
        id: storyRef(s.id as string, s.n as number),
        subject: s.headline as string,
        rating: s.rating as Rating,
        ratedAt: s.ratedAt as string,
        vector: toVector(s.vector as Uint8Array),
      }));
  }

  /** Embeddings by issue id, 100 keys per batch; issues not embedded yet are simply missing. */
  /**
   * Embeddings by issue id. With `keep`, vectors read stay with this instance (a warm Lambda
   * serves later calls from memory); an issue re-embedded by `pnpm enrich --force` shows its new
   * vector once the instance is recycled.
   */
  private async embeddings(ids: string[], keep = false): Promise<Map<string, Float32Array>> {
    const out = new Map<string, Float32Array>();
    const unique = [...new Set(ids)].filter((id) => {
      const v = keep ? this.vectorCache.get(id) : undefined;
      if (v) out.set(id, v);
      return !v;
    });
    for (let n = 0; n < unique.length; n += 100) {
      let keys: Record<string, unknown>[] | undefined = unique
        .slice(n, n + 100)
        .map((id) => this.k.embedding(id));
      for (let attempt = 0; keys?.length && attempt < 5; attempt++) {
        if (attempt) await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
        const res: BatchGetCommandOutput = await this.ddb.send(
          new BatchGetCommand({
            RequestItems: {
              [this.table]: {
                Keys: keys,
                ProjectionExpression: "#pk, #v",
                ExpressionAttributeNames: { "#pk": "pk", "#v": "vector" },
              },
            },
          }),
        );
        for (const item of res.Responses?.[this.table] ?? []) {
          const id = this.k.issueIdOf(item.pk as string)!;
          const vector = toVector(item.vector as Uint8Array);
          out.set(id, vector);
          if (keep) this.vectorCache.set(id, vector);
        }
        keys = res.UnprocessedKeys?.[this.table]?.Keys;
      }
    }
    return out;
  }

  // ---------- status ----------

  async status(): Promise<Omit<StatusResponse, "operator">> {
    const [res, digestStats] = await Promise.all([
      this.ddb.send(new GetCommand({ TableName: this.table, Key: this.k.ingestState })),
      this.digestStats(),
    ]);
    return {
      digestStats,
      stage: this.stage,
      lastRunAt: res.Item?.lastRunAt as string | undefined,
      lastRunStats: res.Item?.lastRunStats as StatusResponse["lastRunStats"],
      lastError: (res.Item?.lastError as string | null | undefined) ?? null,
      lastEnrich: res.Item?.lastEnrich as StatusResponse["lastEnrich"],
      lastStories: res.Item?.lastStories as StatusResponse["lastStories"],
      lastShelves: res.Item?.lastShelves as StatusResponse["lastShelves"],
    };
  }

  private query(input: Omit<QueryCommandInput, "TableName">): Promise<QueryCommandOutput> {
    return this.ddb.send(new QueryCommand({ TableName: this.table, ...input }));
  }
}
