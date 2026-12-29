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
import { SeasonLists } from "../services/seasonLists";
import { Sonarr } from "../services/sonarr";
import { RecentCalls, StatusService } from "../services/status";
import { Suggestions } from "../services/suggestions";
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

/** A series on TheTVDB with one season, which started on 2026-10-04. */
const seriesOf = (name: string) => (id: number) => ({
  id,
  name,
  year: "2026",
  firstAired: "2026-10-04",
  originalCountry: "jpn",
  genres: [{ slug: "anime" }],
  seasons: [{ number: 1, type: { id: 1 } }],
  episodes: [{ seasonNumber: 1, aired: "2026-10-04" }],
  defaultSeasonType: 1,
  image: null,
  aliases: [],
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
  /** What Sonarr has. */
  library?: object[];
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
  wider: z.looseObject({ status: z.string() }),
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
  library = [],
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
  const sonarrStub = await stubService(() => ({ json: library }));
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
    const lists = new SeasonLists(anilist, kv);
    onTestFinished(() => lists.stop());
    const blocks = new Blocks({
      anilist,
      lists,
      kv,
      store: new BlockStore(db),
      families: new Families(anilist, new KeyValueStore(db)),
      idMap,
      overrides,
      previewWaitMs,
    });
    onTestFinished(() => blocks.stop());
    const baseUrl = await listen(
      createApp({
        auth: testAuth(PASSWORD, db),
        uiPath,
        lists,
        matcher,
        blocks,
        suggestions: new Suggestions({ anilist, db, kv, idMap, overrides }),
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
    /** The franchise that a show is only a part of, once that is known. */
    const wider = (anilistId: number) =>
      vi.waitFor(async () => {
        const { body } = await request("GET", `/blocks/preview?anilistId=${anilistId}`);
        const preview = previewSchema.parse(body);
        expect(preview.wider.status).not.toBe("looking-up");
        return preview.wider;
      });
    return { request, settled, shows, blocked, block, wider };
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

describe("the lookups", () => {
  const answerTo = (ids: number[]) => ({ json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) });

  it("end when the entry is removed, and start again with it", async () => {
    let answer = () => undefined as void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const { block, settled, lookups, request, blocked } = await start({
      relations: async (ids, count) => {
        if (count === 1) await slow;
        return answerTo(ids);
      },
    });
    await blocked();
    await block(ONE_PIECE);
    await vi.waitFor(() => expect(lookups).toHaveLength(1));
    await request("DELETE", `/blocks/${ONE_PIECE}`);
    answer();
    await blocked();
    expect(lookups).toHaveLength(1);
    await block(ONE_PIECE);
    expect(await settled()).toMatchObject([{ lookup: { status: "complete" }, showCount: 66 }]);
  });

  it("go on without the entry if a preview has asked for them", async () => {
    const { block, lookups, request, blocked } = await start({ previewWaitMs: 1 });
    await blocked();
    await block(ONE_PIECE);
    await request("GET", `/blocks/preview?anilistId=${ONE_PIECE}`);
    await request("DELETE", `/blocks/${ONE_PIECE}`);
    await vi.waitFor(() => expect(lookups).toHaveLength(11));
  });

  it("that keep failing after a week are reported, and don't stop the others", async () => {
    let isDown = false;
    const { block, settled, lookups, request } = await start({
      relations: (ids) => (isDown && ids.includes(ONE_PIECE) ? { status: 403, json: {} } : answerTo(ids)),
    });
    await block(ONE_PIECE);
    await settled();
    await block(19);
    const [before] = await settled();
    expect(before.lookup).not.toHaveProperty("refreshError");
    isDown = true;
    lookups.length = 0;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 8 * 24 * 60 * 60_000);
    await vi.waitFor(async () =>
      expect((await settled())[0].lookup).toEqual({
        ...before.lookup,
        refreshError: "AniList answered with an error (HTTP 403).",
      })
    );
    await vi.waitFor(() => expect(lookups.some((ids) => ids.includes(19))).toBe(true));

    isDown = false;
    clock.mockReturnValue(now + 8 * 24 * 60 * 60_000 + 6 * 60_000);
    await vi.waitFor(async () => {
      const { entries } = listSchema.parse((await request("GET", "/blocks")).body);
      expect(entries[0].lookup).not.toHaveProperty("refreshError");
      expect(entries[0].lookup.checkedAt).not.toBe(before.lookup.checkedAt);
    });
  });
});

describe("a blocked show", () => {
  const library = [{ id: 1, tvdbId: 81797, title: "One Piece", seasons: [{ seasonNumber: 23, monitored: true }] }];
  const season = [media(ONE_PIECE), media(FILM_RED)];

  it("is in the library if the mapping says so, without asking TheTVDB", async () => {
    const { block, settled, request, tvdb } = await start({
      season,
      library,
      mapping: { [ONE_PIECE]: { tvdbId: 81797, season: 23 } },
    });
    await block(ONE_PIECE);
    await settled();
    expect((await request("GET", "/seasons/2026/fall")).body).toMatchObject({
      shows: [
        {
          blockedBy: { id: ONE_PIECE },
          match: { method: "mapping", target: { tvdbId: 81797, season: 23 } },
          inLibrary: true,
          librarySeason: "monitored",
        },
        { blockedBy: { id: ONE_PIECE }, match: { method: "none" }, inLibrary: null },
      ],
    });
    expect(tvdb).toEqual([]);
  });

  it("is what the user chose, over the mapping", async () => {
    const { block, settled, request, overrides } = await start({
      season,
      library,
      mapping: { [ONE_PIECE]: { tvdbId: 5 } },
    });
    overrides.set(ONE_PIECE, { state: "matched", target: { kind: "series", tvdbId: 81797, season: 1 } });
    await block(ONE_PIECE);
    await settled();
    expect((await request("GET", "/seasons/2026/fall")).body).toMatchObject({
      shows: [{ match: { method: "override" }, inLibrary: true }, {}],
    });
  });

  it("keeps the match from before it was blocked", async () => {
    const { block, settled, shows, tvdb } = await start({
      season: [anilistShow(FRIEREN, "Frieren", { startDate: { year: 2026, month: 10, day: 4 } })],
      search: () => [
        { tvdb_id: 7, name: "Frieren", country: "jpn", first_air_time: "2026-10-04", aliases: [] },
      ],
      series: seriesOf("Frieren"),
    });
    const before = (await shows()).get(FRIEREN)?.match;
    expect(before).toMatchObject({ target: { tvdbId: 7 } });
    await block(FRIEREN);
    await settled();
    tvdb.length = 0;
    expect((await shows()).get(FRIEREN)).toMatchObject({ match: before, blockedBy: { id: FRIEREN } });
    expect(tvdb).toEqual([]);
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
      series: seriesOf("Straw Hats"),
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

  it("can be full", async () => {
    const { block, db, blocked } = await start();
    const insert = db.prepare("INSERT INTO block_entry (anilist_id, name, created_at) VALUES (?, 'x', 1)");
    for (let id = 1; id < 200; id++) insert.run(id + 5_000_000);
    expect(await block(ONE_PIECE)).toMatchObject({ status: 201 });
    expect(await block(FRIEREN)).toEqual({
      status: 409,
      body: { message: "The block list is full: it can have 200 entries. Remove one first." },
    });
    // What is covered already needs no other entry.
    expect(await block(FILM_RED)).toMatchObject({ status: 200, body: { id: ONE_PIECE } });
    expect(await blocked()).toEqual([FILM_RED, FAN_LETTER]);
  });

  it("reads what the user chose once per check, and not for each show", async () => {
    const { block, settled, overrides, request } = await start();
    await block(ONE_PIECE);
    await settled();
    const one = vi.spyOn(overrides, "get");
    const all = vi.spyOn(overrides, "getAll");
    await request("GET", `/blocks/preview?anilistId=${ONE_PIECE}`);
    expect(one).not.toHaveBeenCalled();
    expect(all).toHaveBeenCalledOnce();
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
      name: "ONE PIECE",
      lookup: { status: "complete" },
      blockedBy: null,
      inSeason: { year: 2026, season: "FALL" },
    });
    expect(preview.shows).toHaveLength(67);
    expect(preview.shows[0].reason).toBe("The franchise starts from this show.");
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

describe("the franchise that a show is only a part of", () => {
  it.each([
    ["Yu-Gi-Oh! ARC-V", 20552, "Yu-Gi-Oh!", 22],
    ["Yu-Gi-Oh! SEVENS", 114072, "Yu-Gi-Oh!", 22],
    ["Code Geass: Akito the Exiled", 8888, "Code Geass", 30],
    ["BanG Dream! YUME∞MITA", 198376, "BanG Dream!", 32],
    // Its only relative is that of the row above, or a video about all of them.
    ["BanG Dream! Yume∞Mita (Shinsaku Animation)", 220125, "BanG Dream!", 32],
    ["Transformers: Cybertron", 928, "Transformers", 16],
  ])("is offered for %s", async (_title, id, name, showCount) => {
    const { wider, request, block, settled } = await start({ season: [media(id)] });
    const answer = await wider(id);
    expect(answer).toMatchObject({ status: "complete", franchise: { name, showCount } });
    // Nothing is blocked by looking, and what is offered covers the show.
    expect((await request("GET", "/blocks")).body).toEqual({ entries: [] });
    const { franchise } = z.object({ franchise: z.object({ anilistId: z.number() }) }).parse(answer);
    expect(await block(franchise.anilistId)).toMatchObject({ status: 201, body: { name, hasOwnName: false } });
    expect(await settled()).toMatchObject([{ showCount }]);
    expect((await request("GET", `/blocks/preview?anilistId=${id}`)).body).toMatchObject({
      blockedBy: { id: franchise.anilistId, name },
    });
  });

  it.each([
    ["One Piece, which is all of it", ONE_PIECE],
    ["Yu-Gi-Oh!, which is all of it", 481],
    ["a crossover of Conan and Yaiba", 1369],
    ["a crossover of One Piece and Dragon Ball", 147996],
    ["Lupin vs Conan", 6115],
  ])("is not offered for %s", async (_title, id) => {
    const { wider } = await start();
    expect(await wider(id)).toEqual({ status: "complete", franchise: null });
  });

  it("does not hold up the preview", async () => {
    const { request, lookups } = await start({
      relations: (ids) =>
        !ids.includes(20552) && !ids.includes(481)
          ? new Promise<StubReply>(() => undefined)
          : { json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) },
    });
    const { body } = await request("GET", "/blocks/preview?anilistId=20552");
    expect(body).toMatchObject({
      lookup: { status: "complete" },
      shows: [{ anilistId: 20552 }],
      wider: { status: "looking-up" },
    });
    expect(lookups.length).toBeGreaterThan(0);
  });

  it("says so if AniList fails", async () => {
    const { wider } = await start({
      relations: (ids) =>
        !ids.includes(20552) && !ids.includes(481)
          ? { status: 403, json: {} }
          : { json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) },
    });
    expect(await wider(20552)).toEqual({
      status: "error",
      message: "AniList answered with an error (HTTP 403).",
    });
  });
});

describe("the name of an entry", () => {
  it("is the title of the show, until the lookup finds what the titles share", async () => {
    const { block, settled, shows } = await start();
    await shows();
    expect((await block(FILM_RED)).body).toMatchObject({ name: "One Piece Film: Red", hasOwnName: false });
    expect(await settled()).toMatchObject([{ name: "ONE PIECE", hasOwnName: false }]);
    expect((await shows()).get(FAN_LETTER)?.blockedBy?.name).toBe("ONE PIECE");
  });

  it("stays what the user chose", async () => {
    const { block, settled, serve } = await start();
    await block(FILM_RED, "Pirates");
    expect(await settled()).toMatchObject([{ name: "Pirates", hasOwnName: true }]);
    expect(await (await serve()).settled()).toMatchObject([{ name: "Pirates", hasOwnName: true }]);
  });

  it("is not the user's choice if it is only the title", async () => {
    const { block, settled } = await start();
    await block(FILM_RED, "One Piece Film: Red");
    expect(await settled()).toMatchObject([{ name: "ONE PIECE", hasOwnName: false }]);
  });
});

describe("the larger franchise of an entry", () => {
  const ARC_V = 20552;
  const VRAINS = 98231;
  const YUGIOH = 481;
  const season = [media(ARC_V), media(VRAINS), frieren];
  const offer = {
    status: "complete",
    franchise: { anilistId: YUGIOH, name: "Yu-Gi-Oh!", showCount: 22, moreCount: 21 },
  };
  const none = { status: "complete", franchise: null };

  /** The entries, once their larger franchises are known too. */
  const known = (request: Awaited<ReturnType<typeof start>>["request"]) =>
    vi.waitFor(async () => {
      const { entries } = listSchema.parse((await request("GET", "/blocks")).body);
      expect(JSON.stringify(entries)).not.toContain("looking-up");
      return entries;
    });

  it("asks for no show twice", async () => {
    const { block, request, lookups } = await start({ season });
    await block(ARC_V);
    await known(request);
    expect(new Set(lookups.flat()).size).toBe(lookups.flat().length);
  });

  it("is found without a preview, and without asking for it again", async () => {
    const { block, request, lookups } = await start({ season });
    expect((await block(ARC_V)).body).toMatchObject({ wider: { status: "looking-up" } });
    await vi.waitFor(() => expect(lookups.length).toBeGreaterThan(3));
    expect(await known(request)).toMatchObject([{ id: ARC_V, showCount: 1, wider: offer }]);
  });

  it("replaces the entry in one step, keeps its exceptions, and can be undone", async () => {
    const { block, request, blocked } = await start({ season });
    await block(ARC_V);
    await known(request);
    await request("PUT", `/blocks/${ARC_V}/exceptions/${ARC_V}`);
    const exceptions = [{ anilistId: ARC_V, title: "Yu-Gi-Oh! ARC-V" }];
    expect(await request("POST", "/blocks", { anilistId: YUGIOH, replaces: ARC_V })).toMatchObject({
      status: 201,
      body: { id: YUGIOH, name: "Yu-Gi-Oh!", showCount: 21, exceptions, wider: none },
    });
    expect(await known(request)).toHaveLength(1);
    expect(await blocked()).toEqual([VRAINS]);

    // An entry's own first show is no exception of it when it is blocked again.
    expect(await request("POST", "/blocks", { anilistId: ARC_V, replaces: YUGIOH })).toMatchObject({
      status: 201,
      body: { id: ARC_V, exceptions: [], wider: offer },
    });
    expect(await known(request)).toHaveLength(1);
    expect(await blocked()).toEqual([ARC_V]);
  });

  it("gives the exceptions to the entry that covers it already", async () => {
    const { block, request } = await start({ season });
    await block(ONE_PIECE);
    await block(YUGIOH);
    await known(request);
    await request("PUT", `/blocks/${ONE_PIECE}/exceptions/${FILM_RED}`);
    expect(await request("POST", "/blocks", { anilistId: ARC_V, replaces: ONE_PIECE })).toMatchObject({
      status: 200,
      body: { id: YUGIOH, exceptions: [{ anilistId: FILM_RED }] },
    });
    expect(await known(request)).toHaveLength(1);
  });

  it("is not offered once another entry covers it", async () => {
    const { block, request } = await start({ season });
    await block(ARC_V);
    await known(request);
    await block(YUGIOH);
    expect(await known(request)).toMatchObject([
      { id: ARC_V, wider: none },
      { id: YUGIOH, wider: none },
    ]);
  });

  it("is not offered again after the user has declined it", async () => {
    const { block, request, serve } = await start({ season });
    await block(ARC_V);
    await known(request);
    expect(await request("DELETE", `/blocks/${ARC_V}/wider`)).toMatchObject({
      status: 200,
      body: { id: ARC_V, wider: none },
    });
    expect(await known((await serve()).request)).toMatchObject([{ wider: none }]);
    // Whoever asks for the preview wants to know.
    const { body } = await request("GET", `/blocks/preview?anilistId=${ARC_V}`);
    expect(body).toMatchObject({ wider: offer });
  });

  it("is not looked for any more when the entry is removed", async () => {
    let answer = () => undefined as void;
    const slow = new Promise<void>((resolve) => (answer = resolve));
    const { block, settled, lookups, request, blocked } = await start({
      season,
      relations: async (ids) => {
        // The first two are for its own franchise.
        if (!ids.includes(ARC_V) && !ids.includes(YUGIOH)) await slow;
        return { json: anilistPage(ids.flatMap((id) => RECORDED.get(id) ?? [])) };
      },
    });
    await blocked();
    await block(ARC_V);
    await settled();
    await vi.waitFor(() => expect(lookups).toHaveLength(3));
    const count = lookups.length;
    await request("DELETE", `/blocks/${ARC_V}`);
    answer();
    await blocked();
    expect(lookups).toHaveLength(count);
    await block(ARC_V);
    expect(await known(request)).toMatchObject([{ wider: offer }]);
  });

  it("changes nothing if the entry to replace is not there, or if it fails", async () => {
    const { block, request, db } = await start({ season });
    await block(ARC_V);
    await known(request);
    const missing = { status: 404, body: { message: "The block list has no such entry." } };
    expect(await request("POST", "/blocks", { anilistId: YUGIOH, replaces: FRIEREN })).toEqual(missing);
    expect(await request("DELETE", `/blocks/${FRIEREN}/wider`)).toEqual(missing);
    expect(await request("POST", "/blocks", { anilistId: ARC_V, replaces: ARC_V })).toMatchObject({ status: 400 });
    db.exec("CREATE TRIGGER fail BEFORE DELETE ON block_entry BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect(await request("POST", "/blocks", { anilistId: YUGIOH, replaces: ARC_V })).toMatchObject({ status: 500 });
    expect(await known(request)).toMatchObject([{ id: ARC_V }]);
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
      { anilistId: 21, replaces: "1" },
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
