import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import { createApp } from "../app";
import { AniList } from "../services/anichart";
import { Blocks } from "../services/blocks";
import { BlockStore } from "../services/blockStore";
import { Corrections } from "../services/corrections";
import { Families } from "../services/families";
import { IdMap, type MappedIds } from "../services/idMap";
import { KeyValueStore } from "../services/repositories";
import { Sonarr } from "../services/sonarr";
import { RecentCalls, StatusService } from "../services/status";
import { TVDB } from "../services/tvdb";
import { anilistPage, anilistShow } from "../testing/anilistShow";
import { RECORDED } from "../testing/families";
import { stubMatcher } from "../testing/stubMatcher";
import { listen, type StubReply, stubService } from "../testing/stubServer";
import { testAuth } from "../testing/testAuth";

const PASSWORD = "pass#word";
const authorization = `Basic ${Buffer.from(PASSWORD).toString("base64")}`;
const ONE_PIECE = 21;
const FILM_RED = 141902;
const FAN_LETTER = 182469;
const FRIEREN = 154587;

let uiPath: string;
beforeAll(() => {
  uiPath = mkdtempSync(join(tmpdir(), "animetarr-ui-"));
  writeFileSync(join(uiPath, "index.html"), "<app-root>");
});
afterAll(() => rmSync(uiPath, { recursive: true }));
beforeEach(() => {
  for (const method of ["log", "debug", "warn", "error"] as const) {
    vi.spyOn(console, method).mockReturnValue();
  }
  // Also the clock.
  return () => void vi.restoreAllMocks();
});

const media = (id: number, overrides: object = {}) =>
  anilistShow(id, null, { ...RECORDED.get(id), ...overrides });
const frieren = anilistShow(FRIEREN, "Frieren");
/** New since the rest was recorded, so only it knows that it belongs. */
const newFilm = anilistShow(900_001, "The Last Island", {
  relations: {
    edges: [
      {
        relationType: "PARENT",
        node: { ...anilistShow(FAN_LETTER, "ONE PIECE FAN LETTER"), type: "ANIME" },
      },
    ],
  },
});

interface Setup {
  season?: object[];
  /** Instead of what was recorded about the relations. */
  relations?: (ids: number[], count: number) => StubReply | Promise<StubReply>;
  mapping?: Record<string, MappedIds>;
  search?: Parameters<typeof stubMatcher>[0]["search"];
  series?: Parameters<typeof stubMatcher>[0]["series"];
  path?: string;
  previewWaitMs?: number;
}

const listSchema = z.object({
  entries: z.array(
    z.looseObject({
      showCount: z.number(),
      lookup: z.looseObject({ status: z.string() }),
    })
  ),
});
const seasonSchema = z.object({
  shows: z.array(
    z.object({
      media: z.looseObject({ id: z.number() }),
      match: z.unknown(),
      blockedBy: z.object({ id: z.number(), name: z.string(), reason: z.string() }).nullable(),
    })
  ),
});
const previewSchema = z.looseObject({
  shows: z.array(z.looseObject({ reason: z.string(), isException: z.boolean() })),
  inSeason: z.looseObject({ shows: z.array(z.unknown()) }).nullable(),
});
const variablesSchema = z.object({
  variables: z.object({ ids: z.array(z.number()).optional(), id: z.number().optional() }),
  query: z.string(),
});

async function start({
  season = [media(FILM_RED), media(FAN_LETTER), frieren],
  relations = (ids) => ({ json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) }),
  previewWaitMs = 2_000,
  mapping = {},
  ...replies
}: Setup = {}) {
  const lookups: number[][] = [];
  const anilistStub = await stubService(({ body }) => {
    const { variables, query } = variablesSchema.parse(body);
    if (variables.ids) return relations(variables.ids, lookups.push(variables.ids));
    if (variables.id !== undefined) {
      const { id } = variables;
      return { json: anilistPage(id === FRIEREN ? [frieren] : RECORDED.has(id) ? [media(id)] : []) };
    }
    return { json: anilistPage(query.includes("season: $season") ? season : []) };
  });
  const sonarrStub = await stubService(() => ({ json: [] }));
  const quick = { timeoutMs: 1_000, retryDelayMs: 1 };
  const { matcher, db, overrides, requests: tvdb, kv } = stubMatcher({ mapping, ...replies });
  const anilist = new AniList({ ...quick, baseUrl: anilistStub.baseUrl, maxPerWindow: 1_000 });
  const idMap = new IdMap(kv);
  vi.spyOn(idMap, "get").mockImplementation((id) => mapping[id]);
  const sonarr = new Sonarr(
    { baseUrl: sonarrStub.baseUrl, apiKey: "k", rootFolderPath: "/anime/", qualityProfileId: "3" },
    quick
  );
  /** Again with the same database, as after a restart. */
  const serve = async () => {
    const blocks = new Blocks({
      anilist,
      kv,
      store: new BlockStore(db),
      families: new Families(anilist, new KeyValueStore(db), { maxConcurrent: 1 }),
      idMap,
      overrides,
      previewWaitMs,
    });
    onTestFinished(() => blocks.stop());
    const baseUrl = await listen(
      createApp({
        auth: testAuth(PASSWORD, db),
        uiPath,
        anilist,
        matcher,
        blocks,
        sonarr,
        kv,
        corrections: new Corrections({
          anilist,
          tvdb: new TVDB(),
          matcher,
          overrides,
          blocks,
          sonarr,
          kv,
        }),
        status: new StatusService({
          sonarr,
          tvdb: new RecentCalls("TheTVDB", "TVDB_API_KEY"),
          anilist: new RecentCalls("AniList"),
        }),
      })
    );
    const request = async (method: string, path: string, body?: unknown, headers = {}) => {
      const response = await fetch(baseUrl + path, {
        method,
        headers: { authorization, "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      const answer: unknown = text === "" ? undefined : JSON.parse(text);
      return { status: response.status, body: answer };
    };
    /** The entries, once nothing is looked up any more. */
    const settled = () =>
      vi.waitFor(async () => {
        const { entries } = listSchema.parse((await request("GET", "/blocks")).body);
        expect(entries.map(({ lookup }) => lookup.status)).not.toContain("looking-up");
        return entries;
      });
    const shows = async () => {
      const { status, body } = await request("GET", "/seasons/2026/fall");
      expect(status).toBe(200);
      return new Map(seasonSchema.parse(body).shows.map((show) => [show.media.id, show]));
    };
    /** The ids of the shows of the season that are blocked. */
    const blocked = async () =>
      [...(await shows()).values()].flatMap((show) => (show.blockedBy ? [show.media.id] : []));
    const block = (anilistId: number, name?: string) => request("POST", "/blocks", { anilistId, name });
    return { request, settled, shows, blocked, block };
  };
  return { ...(await serve()), serve, db, kv, tvdb, lookups, overrides, sonarr: sonarrStub, matcher };
}

describe("blocking", () => {
  it("marks every show of the franchise, and says why", async () => {
    const { block, settled, shows, sonarr, tvdb } = await start({
      season: [media(FILM_RED), media(FAN_LETTER), frieren, newFilm],
    });
    expect((await shows()).get(FILM_RED)?.blockedBy).toBeNull();
    tvdb.length = 0;

    const { status, body } = await block(ONE_PIECE);
    expect(status).toBe(201);
    expect(body).toMatchObject({ id: ONE_PIECE, name: "ONE PIECE", exceptions: [] });
    expect(await settled()).toMatchObject([
      { id: ONE_PIECE, lookup: { status: "complete" }, showCount: 66 },
    ]);

    const listed = await shows();
    expect([...listed.keys()]).toEqual([FILM_RED, FAN_LETTER, FRIEREN, 900_001]);
    expect(listed.get(FILM_RED)).toMatchObject({
      match: { status: "unmatched", method: "none", target: null },
      blockedBy: { id: ONE_PIECE, name: "ONE PIECE", reason: 'It is a side story of "ONE PIECE".' },
    });
    expect(listed.get(900_001)?.blockedBy?.reason).toBe('It belongs to "ONE PIECE FAN LETTER".');
    expect(listed.get(FRIEREN)?.blockedBy).toBeNull();
    expect(sonarr.requests.every(({ method }) => method === "GET")).toBe(true);
  });

  it("does not look up blocked shows on TheTVDB", async () => {
    const { block, settled, shows, tvdb } = await start();
    await block(ONE_PIECE);
    await settled();
    await shows();
    expect(tvdb.length).toBeGreaterThan(0);
    expect(tvdb.filter((query) => !/frieren/i.test(query))).toEqual([]);
  });

  it("remembers what a season told about a franchise", async () => {
    const { block, settled, blocked, serve } = await start({ season: [newFilm] });
    await block(ONE_PIECE);
    await settled();
    expect(await blocked()).toEqual([900_001]);
    const [entry] = await (await serve()).settled();
    expect(entry.showCount).toBe(67);
  });

  it("answers before AniList has said what belongs to it", async () => {
    let answer = () => undefined as void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const { block, blocked, settled, request } = await start({
      relations: async (ids) => {
        await slow;
        return { json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) };
      },
      previewWaitMs: 1,
    });
    await blocked();
    const { status, body } = await block(ONE_PIECE);
    expect(status).toBe(201);
    expect(body).toMatchObject({ lookup: { status: "looking-up" }, showCount: 1 });
    const { body: preview } = await request("GET", `/blocks/preview?anilistId=${ONE_PIECE}`);
    expect(preview).toMatchObject({ lookup: { status: "looking-up" }, shows: [{ anilistId: ONE_PIECE }] });
    // What the season itself says is enough for its direct relatives.
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
    answer();
    expect(await settled()).toMatchObject([{ lookup: { status: "complete" }, showCount: 66 }]);
  });

  it("takes few requests, and none after a restart", async () => {
    const { block, settled, lookups, serve } = await start();
    await block(ONE_PIECE);
    await settled();
    // The songs of a film are a chain of prequels, one request for each.
    expect(lookups).toHaveLength(11);
    expect(new Set(lookups.flat()).size).toBe(lookups.flat().length);
    const again = await serve();
    expect(await again.settled()).toMatchObject([{ showCount: 66 }]);
    expect(await again.blocked()).toEqual([FILM_RED, FAN_LETTER]);
    expect(lookups).toHaveLength(11);
  });

  it("keeps what it knows if AniList fails, says so, and goes on later", async () => {
    let isDown = true;
    const { block, settled, lookups, blocked } = await start({
      relations: (ids) => {
        if (isDown && lookups.length > 2) return { status: 403, json: {} };
        return { json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) };
      },
    });
    await block(ONE_PIECE);
    const [entry] = await settled();
    expect(entry.lookup).toEqual({
      status: "error",
      message: "AniList answered with an error (HTTP 403).",
    });
    expect(entry.showCount).toBeGreaterThan(50);
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
    expect(lookups).toHaveLength(3);

    isDown = false;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 6 * 60_000);
    expect(await settled()).toMatchObject([{ lookup: { status: "complete" }, showCount: 66 }]);
    // Not from the beginning.
    expect(lookups).toHaveLength(12);
  });

  it("looks again after a week, one franchise at a time, with all of it at once", async () => {
    const { block, settled, lookups, shows } = await start();
    await block(ONE_PIECE);
    await settled();
    await block(19);
    await settled();
    lookups.length = 0;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 8 * 24 * 60 * 60_000);
    await shows();
    await vi.waitFor(() => expect(lookups).toHaveLength(2));
    expect(lookups.map((ids) => ids.length)).toEqual([50, 16]);
  });

  it("keeps a franchise if AniList does not have its first show any more", async () => {
    let isGone = false;
    const { block, settled, lookups, blocked } = await start({
      relations: (ids) => ({
        json: anilistPage(isGone ? [] : ids.flatMap((id) => RECORDED.get(id) ?? [])),
      }),
    });
    await block(ONE_PIECE);
    await settled();
    isGone = true;
    lookups.length = 0;
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 8 * 24 * 60 * 60_000);
    await blocked();
    await vi.waitFor(() => expect(lookups).toHaveLength(2));
    expect(await settled()).toMatchObject([{ showCount: 66 }]);
  });
});

describe("the series on TheTVDB", () => {
  const season = [media(ONE_PIECE), anilistShow(5, "Straw Hats"), anilistShow(6, "Guest Star"), frieren];
  const mapping = { [ONE_PIECE]: { tvdbId: 81797 } };

  it("covers another season of it, but not a special", async () => {
    const { block, settled, shows } = await start({
      season,
      mapping: { ...mapping, 5: { tvdbId: 81797, season: 23 }, 6: { tvdbId: 81797, season: 0 } },
    });
    await block(ONE_PIECE);
    await settled();
    const listed = await shows();
    expect(listed.get(5)?.blockedBy?.reason).toBe("It is a season of the same series on TheTVDB.");
    expect(listed.get(6)?.blockedBy).toBeNull();
  });

  it("does not cover the series of which a member is only a special", async () => {
    const { block, settled, blocked } = await start({
      season: [media(FAN_LETTER), anilistShow(5, "Host of the Crossover")],
      mapping: { [FAN_LETTER]: { tvdbId: 7, season: 0 }, 5: { tvdbId: 7, season: 1 } },
    });
    await block(ONE_PIECE);
    await settled();
    expect(await blocked()).toEqual([FAN_LETTER]);
  });

  it("covers what was found on it by its title, if that is certain", async () => {
    const start2026 = { startDate: { year: 2026, month: 10, day: 4 } };
    const series = {
      tvdb_id: 81797,
      name: "Straw Hats",
      country: "jpn",
      first_air_time: "2026-10-04",
      aliases: [],
    };
    const { block, settled, shows } = await start({
      season: [media(ONE_PIECE), anilistShow(5, "Straw Hats", start2026)],
      mapping,
      search: (query) => (query === "Straw Hats" ? [series] : []),
      series: (id) => ({
        id,
        name: "Straw Hats",
        year: "2026",
        firstAired: "2026-10-04",
        originalCountry: "jpn",
        genres: [{ slug: "anime" }],
        seasons: [{ number: 1, type: { id: 1 } }],
        episodes: [{ seasonNumber: 1, aired: "2026-10-04" }],
        defaultSeasonType: 1,
        image: null,
        aliases: [],
      }),
    });
    await block(ONE_PIECE);
    await settled();
    expect((await shows()).get(5)).toMatchObject({
      match: { status: "matched", target: { tvdbId: 81797, season: 1 } },
      blockedBy: { id: ONE_PIECE },
    });
  });

  it("follows what the user chose, over the mapping", async () => {
    const { block, settled, blocked, overrides } = await start({
      season,
      mapping: { ...mapping, 5: { tvdbId: 81797, season: 23 } },
    });
    overrides.set(5, { state: "matched", target: { kind: "series", tvdbId: 1, season: 1 } });
    overrides.set(6, { state: "matched", target: { kind: "series", tvdbId: 81797, season: null } });
    await block(ONE_PIECE);
    await settled();
    expect(await blocked()).toEqual([ONE_PIECE, 6]);
  });
});

describe("the list", () => {
  it("has names, and is emptied one by one", async () => {
    const { block, request, settled, blocked } = await start();
    expect(await request("GET", "/blocks")).toEqual({ status: 200, body: { entries: [] } });
    await block(FILM_RED, "  Straw Hats ");
    await block(FRIEREN);
    expect(await settled()).toMatchObject([{ id: FILM_RED, name: "Straw Hats" }, { id: FRIEREN }]);
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER, FRIEREN]);
    expect(await request("DELETE", `/blocks/${FILM_RED}`)).toEqual({ status: 204, body: undefined });
    expect(await blocked()).toEqual([FRIEREN]);
    expect(await request("DELETE", `/blocks/${FILM_RED}`)).toEqual({
      status: 404,
      body: { message: "The block list has no such entry." },
    });
  });

  it("keeps the entry that covers a show already", async () => {
    const { block, settled, request, blocked } = await start();
    await block(ONE_PIECE);
    await settled();
    await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    expect(await blocked()).toEqual([FAN_LETTER]);
    // The user changed their mind about the film.
    expect(await block(FILM_RED)).toMatchObject({ status: 200, body: { id: ONE_PIECE, exceptions: [] } });
    expect(await block(ONE_PIECE)).toMatchObject({ status: 200, body: { id: ONE_PIECE } });
    expect(await settled()).toHaveLength(1);
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
  });

  it("lists an exception, until that is taken back or the entry is removed", async () => {
    const { block, settled, request, shows, db } = await start();
    await block(ONE_PIECE);
    await settled();
    const { status, body } = await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      showCount: 65,
      exceptions: [{ anilistId: FILM_RED, title: "One Piece Film: Red" }],
    });
    // It is matched like any other show.
    expect((await shows()).get(FILM_RED)?.match).not.toMatchObject({ reasons: [expect.stringContaining("blocked")] });
    expect((await shows()).get(FILM_RED)?.blockedBy).toBeNull();
    const back = await request("DELETE", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    expect(back).toMatchObject({ status: 200, body: { showCount: 66, exceptions: [] } });

    await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    await request("DELETE", `/blocks/${ONE_PIECE}`);
    expect(db.prepare("SELECT * FROM block_exception").all()).toEqual([]);
    expect(await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`)).toMatchObject({ status: 404 });
  });

  it("tells about a show whose match was corrected", async () => {
    const { block, settled, request } = await start();
    await block(ONE_PIECE);
    await settled();
    expect(await request("PUT", `/matches/${FILM_RED}`, { state: "hidden" })).toMatchObject({
      status: 200,
      body: { match: { status: "hidden" }, blockedBy: { id: ONE_PIECE } },
    });
    expect((await request("PUT", `/matches/${FRIEREN}`, { state: "hidden" })).body).toMatchObject({
      blockedBy: null,
    });
  });
});

describe("the preview", () => {
  it("has what an entry would cover, without adding it", async () => {
    const { request, blocked } = await start({ season: [media(FAN_LETTER), frieren, newFilm] });
    const { status, body } = await request(
      "GET",
      `/blocks/preview?anilistId=${FILM_RED}&year=2026&season=fall`
    );
    expect(status).toBe(200);
    const preview = previewSchema.parse(body);
    expect(preview).toMatchObject({
      anilistId: FILM_RED,
      name: "One Piece Film: Red",
      lookup: { status: "complete" },
      blockedBy: null,
      inSeason: { year: 2026, season: "FALL" },
    });
    expect(preview.shows).toHaveLength(67);
    expect(preview.shows[0].reason).toBe("The franchise was blocked with this show.");
    expect(preview.inSeason?.shows).toEqual([
      {
        anilistId: FAN_LETTER,
        title: "ONE PIECE FAN LETTER",
        format: "SPECIAL",
        reason: 'It is a side story of "ONE PIECE".',
        isException: false,
      },
      {
        anilistId: 900_001,
        title: "The Last Island",
        format: "TV",
        reason: 'It belongs to "ONE PIECE FAN LETTER".',
        isException: false,
      },
    ]);
    expect(await blocked()).toEqual([]);
  });

  it("knows the entry and its exceptions", async () => {
    const { block, settled, request } = await start();
    await block(ONE_PIECE, "Straw Hats");
    await settled();
    await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    const { body: preview } = await request("GET", `/blocks/preview?anilistId=${ONE_PIECE}`);
    expect(preview).toMatchObject({ name: "Straw Hats", blockedBy: { id: ONE_PIECE }, inSeason: null });
    expect(previewSchema.parse(preview).shows.filter(({ isException }) => isException)).toMatchObject([
      { anilistId: FILM_RED },
    ]);
  });
});

describe("requests that are not valid", () => {
  it("are refused", async () => {
    const { request } = await start();
    const badId = { status: 400, body: { message: "The AniList id must be a positive whole number." } };
    for (const [method, path] of [
      ["GET", "/blocks/preview"],
      ["GET", "/blocks/preview?anilistId=abc"],
      ["GET", "/blocks/preview?anilistId=1&anilistId=2"],
      ["DELETE", "/blocks/0"],
      ["PUT", "/blocks/21/exceptions/x"],
      ["DELETE", "/blocks/1.5/exceptions/2"],
    ]) {
      expect(await request(method, path), path).toEqual(badId);
    }
    for (const body of [
      {},
      { anilistId: "21" },
      { anilistId: 0 },
      { anilistId: 21, name: " " },
      { anilistId: 21, name: "x".repeat(201) },
      { anilistId: 21, name: "a\nb" },
      { anilistId: 21, other: 1 },
    ]) {
      expect(await request("POST", "/blocks", body), JSON.stringify(body)).toMatchObject({ status: 400 });
    }
    for (const query of ["year=2026", "season=fall", "year=1900&season=fall", "year=2026&season=x"]) {
      expect(await request("GET", `/blocks/preview?anilistId=21&${query}`), query).toMatchObject({
        status: 400,
      });
    }
  });

  it("are answered with 404 for a show that AniList does not have", async () => {
    const { request, block, settled } = await start();
    const missing = { status: 404, body: { message: "AniList has no show with the id 4." } };
    expect(await block(4)).toEqual(missing);
    expect(await request("GET", "/blocks/preview?anilistId=4")).toEqual(missing);
    await block(ONE_PIECE);
    await settled();
    expect(await request("PUT", `/blocks/${ONE_PIECE}/exceptions/4`)).toEqual(missing);
  });

  it("are refused from another site", async () => {
    const { request } = await start();
    const headers = { "sec-fetch-site": "cross-site" };
    expect(await request("POST", "/blocks", { anilistId: ONE_PIECE }, headers)).toMatchObject({ status: 403 });
    expect(await request("GET", "/blocks")).toMatchObject({ body: { entries: [] } });
  });
});

describe("a locked database", () => {
  function lockable() {
    const directory = mkdtempSync(join(tmpdir(), "animetarr-blocks-"));
    onTestFinished(() => rmSync(directory, { recursive: true }));
    return join(directory, "test.db");
  }

  it("makes blocking fail with an error, and is no problem for what is learned", async () => {
    const path = lockable();
    const { block, settled, blocked, request, db } = await start({ path });
    await blocked();
    const other = new DatabaseSync(path);
    onTestFinished(() => other.close());
    // Only so that the test doesn't have to wait as long as a user would.
    db.exec("PRAGMA busy_timeout = 50");
    other.exec("BEGIN IMMEDIATE");
    const refused = {
      status: 500,
      body: { message: expect.stringContaining("in use by another process") as unknown },
    };
    expect(await block(ONE_PIECE)).toEqual(refused);
    other.exec("ROLLBACK");
    expect(await block(ONE_PIECE)).toMatchObject({ status: 201 });
    db.exec("PRAGMA busy_timeout = 50");
    other.exec("BEGIN IMMEDIATE");
    // The lookup is finished in memory.
    expect(await settled()).toMatchObject([{ lookup: { status: "complete" }, showCount: 66 }]);
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
    db.exec("PRAGMA busy_timeout = 50");
    expect(await request("DELETE", `/blocks/${ONE_PIECE}`)).toEqual(refused);
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
    other.exec("ROLLBACK");
  });

  it("is waited for by what the user does", async () => {
    const path = lockable();
    const { block, blocked } = await start({ path });
    await blocked();
    // In a thread, because waiting for the lock stops this one.
    const worker = new Worker(
      `const { workerData, parentPort } = require("node:worker_threads");
       const db = new (require("node:sqlite").DatabaseSync)(workerData);
       db.exec("BEGIN IMMEDIATE");
       parentPort.postMessage("locked");
       setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, 300);`,
      { eval: true, workerData: path }
    );
    const ended = once(worker, "exit");
    await once(worker, "message");
    const started = performance.now();
    expect(await block(ONE_PIECE)).toMatchObject({ status: 201 });
    expect(performance.now() - started).toBeGreaterThan(150);
    await ended;
  });
});
