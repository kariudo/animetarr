import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { z } from "zod";

import { createApp } from "../app";
import { AniList } from "../services/anichart";
import { Corrections } from "../services/corrections";
import { type Database, openDatabase } from "../services/db";
import { IdMap, type MappedIds } from "../services/idMap";
import { Matcher } from "../services/matcher";
import { KeyValueStore, MatchCache, MatchOverrides } from "../services/repositories";
import { Radarr } from "../services/radarr";
import { SeasonLists } from "../services/seasonLists";
import { Sonarr } from "../services/sonarr";
import { RecentCalls, StatusService } from "../services/status";
import { Suggestions } from "../services/suggestions";
import { TVDB } from "../services/tvdb";
import { anilistPage, anilistShow } from "../testing/anilistShow";
import { fakeRadarr, radarrMovie } from "../testing/fakeRadarr";
import {
  listen,
  type ReceivedRequest,
  type StubReply,
  stubService,
  unusedAddress,
} from "../testing/stubServer";
import { testAuth } from "../testing/testAuth";
import { testBlocks } from "../testing/testBlocks";

const PASSWORD = "pass#word";
const authorization = `Basic ${Buffer.from(PASSWORD).toString("base64")}`;

let uiPath: string;
beforeAll(() => {
  uiPath = mkdtempSync(join(tmpdir(), "animetarr-ui-"));
  writeFileSync(join(uiPath, "index.html"), "<app-root>");
});
afterAll(() => rmSync(uiPath, { recursive: true }));

let log: string[];
beforeEach(() => {
  log = [];
  for (const method of ["log", "debug", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      log.push(args.join(" "));
    });
  }
});

/** Read a part of an answer, which is `unknown` until it is checked. */
const read = <T>(schema: z.ZodType<T>, body: unknown): T => schema.parse(body);
const withMatch = z.object({ match: z.unknown() });

/** Something to wait for until it is opened. */
function gate() {
  let resolve = () => undefined as void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type Respond = (request: ReceivedRequest, count: number) => StubReply | Promise<StubReply>;

const START = { year: 2023, month: 9, day: 29 };
/** Frieren (1) is a series, "Frieren: The Movie" (2) a movie, and 4 is not on AniList. */
const SHOWS: Record<number, object> = {
  1: anilistShow(1, "Frieren", { startDate: START }),
  2: anilistShow(2, "Frieren: The Movie", { format: "MOVIE", startDate: START }),
  3: anilistShow(3, "Nothing Like It", { startDate: START }),
  /** Its season is not on TheTVDB yet. */
  5: anilistShow(5, "Frieren Season 3", { startDate: { year: 2030, month: 1, day: 5 } }),
};

const anilist: Respond = ({ body }) => {
  const { query, variables } = read(
    z.object({ query: z.string(), variables: z.object({ id: z.number().optional() }) }),
    body
  );
  if (variables.id !== undefined) {
    return { json: anilistPage(variables.id in SHOWS ? [SHOWS[variables.id]] : []) };
  }
  return { json: anilistPage(query.includes("season: $season") ? [SHOWS[1], SHOWS[3]] : []) };
};

function seriesRecord(id: number, name: string, seasons: number[], first = "2023-09-29") {
  return {
    id,
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
    image: `https://artworks.thetvdb.com/banners/${id}.jpg`,
    status: { name: "Continuing" },
    year: first.slice(0, 4),
    firstAired: first,
    originalCountry: "jpn",
    defaultSeasonType: 1,
    genres: [{ slug: "anime" }],
    seasons: seasons.map((number) => ({ number, type: { id: 1 } })),
    episodes: seasons.map((number) => ({
      seasonNumber: number,
      aired: number === 1 ? first : `${Number(first.slice(0, 4)) + number}-01-05`,
    })),
  };
}

const CATALOG: Record<number, ReturnType<typeof seriesRecord>> = {
  9: seriesRecord(9, "Frieren", [0, 1, 2]),
  10: seriesRecord(10, "Frieren Remake", [1], "2010-04-01"),
};

const searchEntry = (id: number, name: string) => ({
  tvdb_id: String(id),
  name,
  country: "jpn",
  first_air_time: id === 10 ? "2010-04-01" : "2023-09-29",
  image_url: `https://artworks.thetvdb.com/banners/${id}.jpg`,
  status: "Continuing",
});

/** TheTVDB with series 9 and 10. `delay` holds back the answers about a series. */
function tvdbStub(
  options: {
    results?: unknown[];
    delay?: (id: number) => Promise<void> | undefined;
    delaySearch?: () => Promise<void> | undefined;
  } = {}
): Respond {
  const results = options.results ?? [searchEntry(9, "Frieren"), searchEntry(10, "Frieren Remake")];
  return async ({ url }) => {
    const ok = (data: unknown) => ({ json: { status: "success", data } });
    if (url === "/login") return ok({ token: "t" });
    if (url.startsWith("/search")) {
      await options.delaySearch?.();
      return ok(results);
    }
    const slug = /^\/series\/slug\/([^/?]+)/.exec(url)?.[1];
    if (slug) {
      const found = Object.values(CATALOG).find((one) => one.slug === slug);
      return found ? ok({ id: found.id }) : { status: 404, json: {} };
    }
    const id = Number(/^\/series\/(\d+)\/extended/.exec(url)?.[1]);
    await options.delay?.(id);
    // The ids from 100 are the many results of a search for "something".
    if (id >= 100 && id < 200) return ok(seriesRecord(id, `Something ${id}`, [1], "2015-01-01"));
    return id in CATALOG ? ok(CATALOG[id]) : { status: 404, json: {} };
  };
}

async function start(
  upstream: {
    anilist?: Respond | string;
    tvdb?: Respond | string;
    sonarr?: Respond | string;
    /** Its address. Without one, Radarr is not set up. */
    radarr?: string;
    /** What the community mapping has, by AniList id. */
    mapping?: Record<number, MappedIds>;
    patienceMs?: { total: number; least: number };
    dbPath?: string;
    db?: Database;
  } = {}
) {
  const address = async (respond: Respond | string | undefined) =>
    typeof respond === "string"
      ? { baseUrl: respond, requests: [] as ReceivedRequest[] }
      : stubService(respond ?? (() => ({ json: [] })));
  const [anilistStub, tvdb, sonarr] = await Promise.all([
    address(upstream.anilist ?? anilist),
    address(upstream.tvdb ?? tvdbStub()),
    address(upstream.sonarr ?? (() => ({ json: [{ tvdbId: 9 }] }))),
  ]);
  const quick = { timeoutMs: 300, retryDelayMs: 1 };
  const db = upstream.db ?? openDatabase(upstream.dbPath ?? ":memory:");
  onTestFinished(() => {
    if (db.isOpen) db.close();
  });
  const kv = new KeyValueStore(db);
  const overrides = new MatchOverrides(db);
  const aniList = new AniList({ ...quick, baseUrl: anilistStub.baseUrl });
  const tvdbClient = new TVDB({}, { ...quick, baseUrl: tvdb.baseUrl });
  const idMap = new IdMap(kv);
  const { mapping } = upstream;
  if (mapping) vi.spyOn(idMap, "get").mockImplementation((id) => mapping[id]);
  const radarr =
    upstream.radarr === undefined
      ? undefined
      : new Radarr(
          {
            baseUrl: upstream.radarr,
            apiKey: "k",
            rootFolderPath: "/movies",
            qualityProfileId: "4",
            minimumAvailability: "released",
          },
          quick
        );
  const matcher = new Matcher(
    {
      tvdb: tvdbClient,
      radarr,
      idMap,
      overrides,
      cache: new MatchCache(db, "test"),
    },
    85
  );
  onTestFinished(() => matcher.stop());
  const sonarrClient = new Sonarr(
    { baseUrl: sonarr.baseUrl, apiKey: "k", rootFolderPath: "/anime/", qualityProfileId: "3" },
    quick
  );
  const lists = new SeasonLists(aniList, kv);
  onTestFinished(() => lists.stop());
  const blocks = testBlocks({ db, kv, anilist: aniList, lists, idMap, overrides });
  const baseUrl = await listen(
    createApp({
      auth: testAuth(PASSWORD, db),
      uiPath,
      kv,
      lists,
      matcher,
      blocks,
      suggestions: new Suggestions({ anilist: aniList, db, kv, idMap, overrides }),
      sonarr: sonarrClient,
      radarr,
      status: new StatusService({
        sonarr: sonarrClient,
        radarr,
        tvdb: new RecentCalls("TheTVDB", "TVDB_API_KEY"),
        anilist: new RecentCalls("AniList"),
      }),
      corrections: new Corrections({
        anilist: aniList,
        tvdb: tvdbClient,
        matcher,
        overrides,
        blocks,
        sonarr: sonarrClient,
        radarr,
        kv,
        libraryWaitMs: 100,
        patienceMs: upstream.patienceMs,
      }),
    })
  );
  const request = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(baseUrl + path, {
      ...init,
      headers: { authorization, "content-type": "application/json", ...init.headers },
    });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // Keep the text.
    }
    return { status: response.status, body };
  };
  const put = (id: number | string, body: unknown) =>
    request(`/matches/${id}`, { method: "PUT", body: JSON.stringify(body) });
  const remove = (id: number | string) => request(`/matches/${id}`, { method: "DELETE" });
  const candidates = (id: number | string, q?: string) =>
    request(`/matches/${id}/candidates${q === undefined ? "" : `?q=${encodeURIComponent(q)}`}`);
  /** The match of a show as the season lists it. */
  const listed = async (id: number) => {
    const { body } = await request("/seasons/2023/fall");
    const { shows } = read(
      z.object({ shows: z.array(z.object({ media: z.object({ id: z.number() }), match: z.unknown() })) }),
      body
    );
    return shows.find(({ media }) => media.id === id)?.match;
  };
  return { request, put, remove, candidates, listed, tvdb, sonarr, anilist: anilistStub, db, baseUrl };
}

const series9 = (season: number | null) => ({
  state: "matched" as const,
  kind: "series" as const,
  tvdbId: 9,
  season,
});

describe("access and ids", () => {
  it("needs the password", async () => {
    const { request } = await start();
    for (const [method, path] of [
      ["GET", "/matches/1/candidates"],
      ["PUT", "/matches/1"],
      ["DELETE", "/matches/1"],
    ]) {
      const none = await request(path, { method, headers: { authorization: "" } });
      expect(none).toEqual({ status: 401, body: { message: "Sign in first." } });
      const wrong = await request(path, { method, headers: { authorization: "Basic wrong" } });
      expect(wrong.status).toBe(401);
    }
  });

  it.each(["abc", "0", "-1", "1.5", "0x10", "99999999999", "2147483648"])(
    "answers 400 for the id %s",
    async (id) => {
      const { candidates, put, remove } = await start();
      for (const response of [await candidates(id), await put(id, { state: "hidden" }), await remove(id)]) {
        expect(response).toEqual({
          status: 400,
          body: { message: "The AniList id must be a positive whole number." },
        });
      }
    }
  );

  it("answers 404 for a show that AniList does not have", async () => {
    const { candidates, put, remove, db } = await start();
    const missing = { status: 404, body: { message: "AniList has no show with the id 4." } };
    expect(await candidates(4)).toEqual(missing);
    expect(await put(4, { state: "hidden" })).toEqual(missing);
    expect(await remove(4)).toEqual(missing);
    expect(db.prepare("SELECT * FROM match_override").all()).toEqual([]);
  });
});

describe("GET /matches/:anilistId/candidates", () => {
  it("returns the match with what a picker needs", async () => {
    const { candidates } = await start();
    const { status, body } = await candidates(1);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      anilistId: 1,
      kind: "series",
      current: { status: "matched", target: { kind: "series", tvdbId: 9, season: 1 } },
      search: null,
      candidates: [
        {
          tvdbId: 9,
          title: "Frieren",
          year: 2023,
          image: "https://artworks.thetvdb.com/banners/9.jpg",
          status: "Continuing",
          link: "https://thetvdb.com/dereferrer/series/9",
          seasons: [0, 1, 2],
          inLibrary: true,
          target: { kind: "series", tvdbId: 9, season: 1 },
        },
      ],
    });
    const [first] = read(
      z.object({ candidates: z.array(z.object({ confidence: z.number(), reasons: z.array(z.string()) })) }),
      body
    ).candidates;
    expect(first.confidence).toBeGreaterThanOrEqual(85);
    expect(first.reasons.length).toBeGreaterThan(0);
  });

  it("says that a series is not in the library, or that it is not known", async () => {
    const away = await start({ sonarr: () => ({ json: [{ tvdbId: 77 }] }) });
    expect(await away.candidates(1)).toMatchObject({ body: { candidates: [{ inLibrary: false }] } });
    const down = await start({ sonarr: await unusedAddress() });
    expect(await down.candidates(1)).toMatchObject({
      status: 200,
      body: { candidates: [{ inLibrary: null }] },
    });
  });

  it("still returns the alternatives when TheTVDB can't tell more about them", async () => {
    let isDown = false;
    const stub = tvdbStub();
    const { candidates } = await start({
      tvdb: (request, count) =>
        isDown && request.url.includes("/extended") ? { status: 500, json: {} } : stub(request, count),
    });
    await candidates(1);
    isDown = true;
    // Nothing has been said about 10 yet; asking for 1 again uses what it knew.
    expect(await candidates(1)).toMatchObject({ status: 200 });
    // A series that was not looked at is shown by the name that the matcher knew.
    const fresh = await start({
      tvdb: (request, count) => {
        const done = stub(request, count);
        return request.url.includes("/series/9/extended") && count > 3
          ? { status: 500, json: {} }
          : done;
      },
    });
    expect((await fresh.candidates(1)).status).toBe(200);
  });

  it("searches for a title, best fit first, and bounds the results", async () => {
    const many = Array.from({ length: 30 }, (_, i) => searchEntry(100 + i, `Something ${i}`));
    const { candidates, tvdb } = await start({
      tvdb: tvdbStub({
        results: [...many, searchEntry(9, "Frieren"), searchEntry(10, "Frieren Remake")],
      }),
    });
    const { status, body } = await candidates(1, "  frieren  ");
    expect(status).toBe(200);
    const { search } = read(
      z.object({
        search: z.object({
          query: z.string(),
          type: z.string(),
          results: z.array(z.object({ tvdbId: z.number() })),
          message: z.null(),
        }),
      }),
      body
    );
    expect(search).toMatchObject({ query: "frieren", type: "text", message: null });
    expect(search.results.length).toBe(8);
    expect(search.results[0].tvdbId).toBe(9);
    expect(search.results.map(({ tvdbId }) => tvdbId)).toContain(10);
    // The match of the show was searched for with its own title.
    expect(tvdb.requests.filter(({ url }) => url.includes("query=frieren&"))).toHaveLength(1);
    // 8 series to describe, and the one that the show is matched to.
    expect(tvdb.requests.filter(({ url }) => url.includes("/extended")).length).toBeLessThanOrEqual(9);
  });

  it("drops a result that TheTVDB no longer has, and says when there is none", async () => {
    const { candidates } = await start({
      tvdb: tvdbStub({ results: [searchEntry(9, "Frieren"), searchEntry(555, "Frieren Gone")] }),
    });
    const { body } = await candidates(1, "frieren");
    expect(read(z.object({ search: z.object({ results: z.array(z.unknown()) }) }), body).search.results).toHaveLength(1);

    const none = await start({ tvdb: tvdbStub({ results: [] }) });
    expect(await none.candidates(1, "zzz")).toMatchObject({
      body: { search: { results: [], message: "TheTVDB found no series with this title." } },
    });
  });

  it("shows the results of a search that could not look at each series", async () => {
    const stub = tvdbStub();
    const { candidates } = await start({
      tvdb: (request, count) =>
        request.url.includes("/series/10/extended") ? { status: 500, json: {} } : stub(request, count),
    });
    const { body } = await candidates(1, "frieren");
    const { results } = read(
      z.object({
        search: z.object({ results: z.array(z.object({ tvdbId: z.number(), seasons: z.unknown() })) }),
      }),
      body
    ).search;
    expect(results.find(({ tvdbId }) => tvdbId === 10)?.seasons).toBeNull();
    expect(results.find(({ tvdbId }) => tvdbId === 9)?.seasons).toEqual([0, 1, 2]);
  });

  it("looks up an id of TheTVDB", async () => {
    const { candidates } = await start();
    const both = await candidates(1, " 10 ");
    expect(both).toMatchObject({
      status: 200,
      body: {
        search: {
          type: "number",
          message: null,
          // The series with that id first, then those with that title.
          results: [
            { tvdbId: 10, title: "Frieren Remake", seasons: [1], inLibrary: false },
            { tvdbId: 9 },
          ],
        },
      },
    });
    const none = await start({ tvdb: tvdbStub({ results: [] }) });
    expect(await none.candidates(1, "424242")).toMatchObject({
      status: 200,
      body: {
        search: {
          type: "number",
          results: [],
          message: "Nothing was found with this id or title.",
        },
      },
    });
  });

  it.each([
    ["https://thetvdb.com/series/frieren", 9, 1],
    ["https://www.thetvdb.com/series/Frieren/", 9, 1],
    ["thetvdb.com/series/frieren", 9, 1],
    ["https://thetvdb.com/series/frieren/seasons/official/2", 9, 2],
    ["https://thetvdb.com/series/frieren/seasons/aired/0", 9, 0],
    ["https://thetvdb.com/series/9", 9, 1],
    ["https://thetvdb.com/dereferrer/series/9", 9, 1],
    ["https://thetvdb.com/?tab=series&id=9", 9, 1],
    ["https://thetvdb.com/series/frieren-remake/seasons/official/1", 10, 1],
  ])("reads the address %s", async (address, tvdbId, season) => {
    const { candidates } = await start();
    const { body } = await candidates(1, address);
    expect(body).toMatchObject({
      search: { type: "url", results: [{ tvdbId, target: { tvdbId, season } }] },
    });
  });

  it("explains an address with a season that the series does not have, or in another order", async () => {
    const { candidates } = await start();
    expect(await candidates(1, "https://thetvdb.com/series/frieren/seasons/official/7")).toMatchObject({
      body: {
        search: {
          message: "The series has no season 7.",
          results: [{ tvdbId: 9, target: { season: 1 } }],
        },
      },
    });
    const dvd = await candidates(1, "https://thetvdb.com/series/frieren/seasons/dvd/2");
    expect(dvd).toMatchObject({ body: { search: { results: [{ tvdbId: 9 }] } } });
    expect(read(z.object({ search: z.object({ message: z.string() }) }), dvd.body).search.message).toContain(
      '"dvd" order'
    );
  });

  it("says when an address names a series that does not exist", async () => {
    const { candidates } = await start();
    expect(await candidates(1, "https://thetvdb.com/series/no-such-show")).toMatchObject({
      body: { search: { type: "url", results: [], message: "TheTVDB has no such series." } },
    });
  });

  it.each([
    "https://example.com/series/frieren",
    "https://thetvdb.com.example.com/series/frieren",
    "https://notthetvdb.com/series/frieren",
    "https://thetvdb.com/movies/frieren",
    "https://thetvdb.com/series/",
    "https://thetvdb.com/series/a b",
    "ftp://thetvdb.com/series/x",
  ])("refuses the address %s", async (address) => {
    const { candidates, tvdb } = await start();
    const { status } = await candidates(1, address);
    expect(status).toBe(400);
    expect(tvdb.requests).toHaveLength(0);
  });

  it("bounds the length of the query and takes it once", async () => {
    const { candidates, request } = await start();
    expect((await candidates(1, "x".repeat(200))).status).toBe(200);
    expect(await candidates(1, "x".repeat(201))).toMatchObject({
      status: 400,
      body: { message: "q must be text of at most 200 characters, given once." },
    });
    expect((await request("/matches/1/candidates?q=a&q=b")).status).toBe(400);
    // Nothing to search for.
    expect(await candidates(1, "   ")).toMatchObject({ body: { search: null } });
  });

  it("puts series first that are called what was searched for, whatever the show is", async () => {
    const other = (id: number) => ({ ...searchEntry(id, `Something ${id}`), first_air_time: "2023-09-29" });
    const results = [...Array.from({ length: 12 }, (_, index) => other(100 + index)), searchEntry(10, "Frieren Remake")];
    const { candidates } = await start({ tvdb: tvdbStub({ results }) });
    expect(await candidates(3, "frieren")).toMatchObject({ body: { search: { results: [{ tvdbId: 10 }, {}, {}, {}, {}, {}, {}, {}] } } });
  });

  it("says that TheTVDB is unavailable instead of returning no results", async () => {
    const down = await start({ tvdb: () => ({ status: 500, json: {} }) });
    expect(await down.candidates(1, "frieren")).toEqual({
      status: 502,
      body: { message: "Unable to log in to TheTVDB: TheTVDB answered with an error (HTTP 500)." },
    });
    const unreachable = await start({ tvdb: await unusedAddress() });
    expect((await unreachable.candidates(1, "9")).status).toBe(502);
    expect(await unreachable.candidates(1)).toMatchObject({
      status: 200,
      body: { current: { status: "error" }, candidates: [] },
    });
  });

  it("does not search for a movie by title without Radarr, but takes an id or an address, like PUT", async () => {
    const { candidates, tvdb } = await start();
    const refused = await candidates(2, "frieren");
    expect(refused.status).toBe(501);
    expect(refused.body).toMatchObject({
      code: "radarr-not-configured",
      message: expect.stringContaining("Radarr is not set up") as unknown,
    });
    expect(tvdb.requests).toHaveLength(0);
    expect(await candidates(2, "9")).toMatchObject({
      status: 200,
      body: { search: { type: "number", results: [{ kind: "series", tvdbId: 9 }] } },
    });
    expect(tvdb.requests.some(({ url }) => url.includes("query=9&"))).toBe(false);
    expect(await candidates(2, "https://thetvdb.com/series/frieren")).toMatchObject({
      body: { search: { type: "url", results: [{ tvdbId: 9 }] } },
    });
    expect(await candidates(2)).toMatchObject({ status: 200, body: { kind: "movie", search: null } });
  });
});

describe("PUT /matches/:anilistId", () => {
  it("saves a series and season, and returns the show as /seasons does", async () => {
    const { put, listed, request } = await start();
    const { status, body } = await put(1, series9(2));
    expect(status).toBe(200);
    expect(body).toMatchObject({
      media: { id: 1, title: { english: "Frieren" } },
      match: {
        status: "matched",
        method: "override",
        confidence: 100,
        target: { kind: "series", tvdbId: 9, season: 2 },
      },
      inLibrary: true,
    });
    // So that a card can say what was chosen.
    expect(body).toMatchObject({ match: { title: "Frieren" } });
    // The same show and match that the season has, but only a season knows this.
    expect(body).not.toHaveProperty("isContinuing");
    const season = read(
      z.object({ shows: z.array(z.unknown()) }),
      (await request("/seasons/2023/fall")).body
    );
    expect(season.shows).toContainEqual({ ...z.record(z.string(), z.unknown()).parse(body), isContinuing: false });
    expect(await listed(1)).toEqual(read(withMatch, body).match);
  });

  it("leaves what was decided before if it is asked to", async () => {
    const { put, request } = await start();
    const carefully = (change: unknown) =>
      request("/matches/1?unless-decided=true", { method: "PUT", body: JSON.stringify(change) });
    expect(await carefully(series9(2))).toMatchObject({ body: { match: { target: { season: 2 } } } });
    expect(await carefully(series9(1))).toMatchObject({ status: 200, body: { match: { target: { season: 2 } } } });
    await put(1, { state: "hidden" });
    expect(await carefully(series9(1))).toMatchObject({ status: 200, body: { match: { status: "hidden" } } });
    expect(await request("/matches/1?unless-decided=1", { method: "PUT", body: "{}" })).toMatchObject({ status: 400 });
  });

  it.each([
    ["monitored", { monitorNewItems: "all" }, [false, true, true]],
    ["monitored", {}, [false, true, true]],
    [null, { monitorNewItems: "none" }, [false, true, true]],
    [null, { monitored: false }, [false, true, true]],
    [null, {}, [true, true, false]],
    [null, {}, [true]],
  ])("says of an unknown season that it is %s with %o and seasons %j", async (librarySeason, series, seasons) => {
    const known = seasons.map((monitored, seasonNumber) => ({ seasonNumber, monitored }));
    const { put } = await start({
      sonarr: () => ({ json: [{ tvdbId: 9, monitored: true, seasons: known, ...series }] }),
    });
    expect(await put(5, series9(null))).toMatchObject({ body: { inLibrary: true, librarySeason } });
  });

  it("takes back only the match that is meant", async () => {
    const { put, request } = await start();
    const undo = { ...series9(2), state: "undo" };
    await put(1, series9(2));
    expect(await put(1, undo)).toMatchObject({ status: 200, body: { match: { method: "search" } } });
    expect(await put(1, undo)).toMatchObject({ status: 200, body: { match: { method: "search" } } });
    await put(1, series9(1));
    expect(await put(1, undo)).toMatchObject({ body: { match: { method: "override", target: { season: 1 } } } });
    expect(await put(1, { state: "undo", kind: "movie", tmdbId: 9 })).toMatchObject({ body: { match: { target: { season: 1 } } } });
    await put(1, { state: "hidden" });
    expect(await put(1, { ...undo, season: 1 })).toMatchObject({ body: { match: { status: "hidden" } } });
    // Which still knows what it was before.
    expect(await put(1, { state: "unhide" })).toMatchObject({ body: { match: { target: { season: 1 } } } });
    expect((await request("/matches/1", { method: "PUT", body: '{"state":"undo"}' })).status).toBe(400);
  });

  it("accepts an unknown season, and the specials", async () => {
    const { put } = await start();
    expect(await put(5, series9(null))).toMatchObject({
      body: { match: { status: "matched", target: { tvdbId: 9, season: null } } },
    });
    // This one was found, and is not to come back.
    expect(await put(1, series9(null))).toMatchObject({
      body: { match: { status: "matched", method: "override", target: { tvdbId: 9, season: null } } },
    });
    expect(await put(1, series9(0))).toMatchObject({
      body: { match: { target: { tvdbId: 9, season: 0 } } },
    });
  });

  it("adds a season to the chosen series, and can take only that back", async () => {
    const { request, put, remove } = await start();
    const carefully = (change: unknown) =>
      request("/matches/5?unless-decided=true", { method: "PUT", body: JSON.stringify(change) });
    const open = { body: { match: { status: "matched", method: "override", target: { tvdbId: 9, season: null } } } };
    await put(5, series9(null));
    // Another series is another decision.
    expect(await carefully({ ...series9(1), tvdbId: 10 })).toMatchObject(open);
    expect(await carefully(series9(2))).toMatchObject({ body: { match: { target: { season: 2 } } } });
    const undo = { ...series9(2), state: "undo", keepSeries: true };
    expect(await put(5, undo)).toMatchObject(open);
    expect(await put(5, undo)).toMatchObject(open);
    await put(5, { state: "hidden" });
    expect(await put(5, { state: "unhide" })).toMatchObject(open);
    expect(await remove(5)).toMatchObject({ body: { match: { method: "search" } } });
  });

  it.each([
    ["that is certain", { 3: { tvdbId: 9, season: 1 } }, 3, 1],
    ["that is likely", { 5: { tvdbId: 9, season: 2 } }, 5, 2],
    ["of a search result", {}, 1, 1],
  ])("doesn't use or offer a season again %s, once it is said not to be that", async (_, mapping, show, season) => {
    const dir = mkdtempSync(join(tmpdir(), "animetarr-declined-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = join(dir, "test.db");
    const open = { match: { status: "matched", method: "override", target: { tvdbId: 9, season: null } } };
    const first = await start({ mapping, dbPath });
    if (show !== 1) expect(await first.candidates(show)).toMatchObject({ body: { current: { target: { season } } } });
    expect(await first.put(show, series9(null))).toMatchObject({ body: open });
    await first.put(show, { state: "hidden" });
    expect(await first.put(show, { state: "unhide" })).toMatchObject({ body: open });
    first.db.close();

    const second = await start({ mapping, dbPath });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 40 * 86_400_000 });
    onTestFinished(() => void vi.useRealTimers());
    expect((await second.candidates(show)).body).toMatchObject({ current: open.match });
    // Back to automatic forgets it, and so does choosing the season after all.
    expect(await second.remove(show)).toMatchObject({ body: { match: { target: { season } } } });
    await second.put(show, series9(null));
    await second.put(show, series9(season));
    expect(second.db.prepare("SELECT value FROM kv WHERE key LIKE 'declined-seasons:%'").all()).toEqual([{ value: "[]" }]);
  });

  it("says nothing against a season if a match without one is accepted", async () => {
    const { request, db } = await start();
    const change = { method: "PUT", body: JSON.stringify(series9(null)) };
    expect(await request("/matches/1?unless-decided=true", change)).toMatchObject({ status: 200 });
    expect(db.prepare("SELECT value FROM kv WHERE key LIKE 'declined-seasons:%'").all()).toEqual([]);
  });

  it("refuses a series or season that TheTVDB does not have", async () => {
    const { put, listed, db } = await start();
    expect(await put(1, { ...series9(1), tvdbId: 555 })).toEqual({
      status: 404,
      body: { message: "TheTVDB has no series with the id 555." },
    });
    expect(await put(1, series9(3))).toEqual({
      status: 422,
      body: {
        message:
          "The series 9 has no season 3 on TheTVDB. It has seasons 1, 2 and specials. If the season is not known, send null as the season.",
      },
    });
    expect(db.prepare("SELECT * FROM match_override").all()).toEqual([]);
    expect(await listed(1)).toMatchObject({ method: "search" });
  });

  it("saves a movie without asking anyone if Radarr is not set up", async () => {
    const { put, tvdb, candidates } = await start();
    const { status, body } = await put(2, { state: "matched", kind: "movie", tmdbId: 55 });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      media: { id: 2 },
      match: { status: "matched", target: { kind: "movie", tmdbId: 55 } },
      inLibrary: null,
    });
    expect(tvdb.requests).toHaveLength(0);
    expect(await candidates(2)).toMatchObject({
      body: { current: { target: { kind: "movie", tmdbId: 55 } } },
    });
  });

  it("marks a show as not listed, or hides it", async () => {
    const { put, listed } = await start();
    expect(await put(1, { state: "not-listed" })).toMatchObject({
      status: 200,
      body: { match: { status: "not-listed", target: null, method: "override" }, inLibrary: null },
    });
    expect(await listed(1)).toMatchObject({ status: "not-listed" });
    expect(await put(1, { state: "hidden" })).toMatchObject({
      body: { match: { status: "hidden", target: null, restores: { state: "not-listed" } } },
    });
    expect(await listed(1)).toMatchObject({ status: "hidden" });
    // Showing it again brings back that it is not listed.
    expect(await put(1, { state: "unhide" })).toMatchObject({
      body: { match: { status: "not-listed", method: "override" } },
    });
    expect(await put(1, { state: "unhide" })).toMatchObject({ status: 409 });
    await put(1, { state: "hidden" });
    await put(1, { state: "hidden" });
    expect(await listed(1)).toMatchObject({ restores: { state: "not-listed" } });
  });

  it("keeps the match of a hidden show, and restores it when it is shown again", async () => {
    const { put, listed } = await start();
    await put(1, series9(2));
    expect(await put(1, { state: "hidden" })).toMatchObject({
      body: { match: { status: "hidden", restores: { state: "matched", target: { kind: "series", tvdbId: 9, season: 2 } } } },
    });
    // Hiding it again changes nothing.
    expect(await put(1, { state: "hidden" })).toMatchObject({
      body: { match: { restores: { state: "matched", target: { kind: "series", tvdbId: 9, season: 2 } } } },
    });
    expect(await put(1, { state: "unhide" })).toMatchObject({
      status: 200,
      body: { match: { status: "matched", target: { tvdbId: 9, season: 2 }, method: "override" } },
    });
    expect(await listed(1)).toMatchObject({ status: "matched", target: { season: 2 } });
  });

  it("goes back to automatic matching when a show without a correction is shown again", async () => {
    const { put } = await start();
    await put(1, { state: "hidden" });
    expect(await put(1, { state: "unhide" })).toMatchObject({
      status: 200,
      body: { match: { method: "search", target: { tvdbId: 9 } } },
    });
    expect(await put(1, { state: "unhide" })).toEqual({
      status: 409,
      body: { message: "This show is not hidden." },
    });
  });

  it("forgets what was kept when another match is chosen", async () => {
    const { put, remove } = await start();
    await put(1, series9(2));
    await put(1, { state: "hidden" });
    await put(1, series9(1));
    await put(1, { state: "hidden" });
    expect(await put(1, { state: "unhide" })).toMatchObject({ body: { match: { target: { season: 1 } } } });
    await put(1, { state: "hidden" });
    await put(1, { state: "unhide" });
    await put(1, { state: "hidden" });
    await put(1, { state: "unhide" });
    // Nothing was kept of the show that was never decided on.
    await remove(1);
    expect(await put(1, { state: "hidden" })).toMatchObject({ body: { match: { restores: null } } });
  });

  it.each([
    ["no body", undefined],
    ["an empty object", {}],
    ["a list", []],
    ["an unknown state", { state: "wanted" }],
    ["no season", { state: "matched", kind: "series", tvdbId: 9 }],
    ["a text season", { state: "matched", kind: "series", tvdbId: 9, season: "1" }],
    ["a negative season", { state: "matched", kind: "series", tvdbId: 9, season: -1 }],
    ["a fractional season", { state: "matched", kind: "series", tvdbId: 9, season: 1.5 }],
    ["a huge season", { state: "matched", kind: "series", tvdbId: 9, season: 1000 }],
    ["a text id", { state: "matched", kind: "series", tvdbId: "9", season: 1 }],
    ["no id", { state: "matched", kind: "series", season: 1 }],
    ["an id of zero", { state: "matched", kind: "series", tvdbId: 0, season: 1 }],
    ["an id that is too large", { state: "matched", kind: "series", tvdbId: 1e12, season: 1 }],
    ["no kind", { state: "matched", tvdbId: 9, season: 1 }],
    ["an unknown kind", { state: "matched", kind: "book", tvdbId: 9, season: 1 }],
    ["a movie with a TVDB id", { state: "matched", kind: "movie", tvdbId: 9 }],
    ["a movie with a season", { state: "matched", kind: "movie", tmdbId: 9, season: 1 }],
    ["a movie without an id", { state: "matched", kind: "movie" }],
    ["extra fields", { state: "hidden", tvdbId: 9 }],
    ["a target for not-listed", { state: "not-listed", season: 1 }],
  ])("answers 400 for %s", async (_name, body) => {
    const { request, tvdb, db } = await start();
    const response = await request("/matches/1", {
      method: "PUT",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(read(z.object({ message: z.string() }), response.body).message).toContain("The body must be");
    expect(tvdb.requests).toHaveLength(0);
    expect(db.prepare("SELECT * FROM match_override").all()).toEqual([]);
  });

  it("answers 400 for a body that is not JSON, without logging it", async () => {
    const { request } = await start();
    const response = await request("/matches/1", { method: "PUT", body: '{"state": hunter2' });
    expect(response).toEqual({ status: 400, body: { message: "The request body is not valid JSON." } });
    expect(log.join()).not.toContain("hunter2");
  });

  it("does not save a series that it could not check when TheTVDB is down", async () => {
    const down = await start({ tvdb: () => ({ status: 500, json: {} }) });
    expect(await down.put(1, series9(1))).toEqual({
      status: 502,
      body: { message: "Unable to log in to TheTVDB: TheTVDB answered with an error (HTTP 500)." },
    });
    const away = await start({ tvdb: await unusedAddress() });
    expect((await away.put(1, series9(1))).status).toBe(502);
    expect(away.db.prepare("SELECT * FROM match_override").all()).toEqual([]);

    const stub = tvdbStub();
    const slow = await start({
      tvdb: (request, count) => (request.url.includes("/extended") ? "stall" : stub(request, count)),
    });
    expect((await slow.put(1, series9(1))).status).toBe(504);
    expect(slow.db.prepare("SELECT * FROM match_override").all()).toEqual([]);
  });

  it("saves what the matcher has found without TheTVDB, but nothing else", async () => {
    const stub = tvdbStub();
    let logins: number | undefined;
    const { put, remove, listed, tvdb, db } = await start({
      // Nobody can log in any more: first it hangs, and then it says so.
      tvdb: (request, count) => {
        if (logins === undefined) return stub(request, count);
        if (request.url !== "/login") return { status: 401, json: {} };
        return ++logins === 1 ? "stall" : { status: 504, json: {} };
      },
    });
    const found = await listed(1);
    expect(found).toMatchObject({ target: { tvdbId: 9, season: 1 } });
    logins = 0;
    const asked = tvdb.requests.length;
    expect(await put(1, series9(1))).toMatchObject({
      status: 200,
      body: { match: { status: "matched", method: "override", title: "Frieren", target: { tvdbId: 9, season: 1 } } },
    });
    // At most the missing description is looked up, which nobody waits for.
    expect(tvdb.requests.slice(asked).every(({ url }) => !url.startsWith("/search"))).toBe(true);

    expect((await put(1, series9(2))).status).toBe(504);
    expect(await put(1, series9(2))).toEqual({
      status: 502,
      body: { message: "Unable to log in to TheTVDB: TheTVDB answered with an error (HTTP 504)." },
    });
    expect(db.prepare("SELECT tvdb_id, tvdb_season FROM match_override").all()).toEqual([
      { tvdb_id: 9, tvdb_season: 1 },
    ]);
    expect(await remove(1)).toMatchObject({ status: 200, body: { match: found } });
  });

  it("does not need TheTVDB to hide or to mark a show", async () => {
    const { put } = await start({ tvdb: await unusedAddress() });
    expect((await put(1, { state: "hidden" })).status).toBe(200);
    expect((await put(1, { state: "not-listed" })).status).toBe(200);
  });

  it("still answers when the library can't be read", async () => {
    const { put } = await start({ sonarr: await unusedAddress() });
    expect(await put(1, series9(1))).toMatchObject({ status: 200, body: { inLibrary: null } });
  });

  it("answers 405 or 404 for other methods", async () => {
    const { request } = await start();
    expect((await request("/matches/1", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await request("/matches/1/candidates", { method: "PUT", body: "{}" })).status).toBe(404);
  });
});

describe("DELETE /matches/:anilistId", () => {
  it("goes back to the automatic match and returns it", async () => {
    const { put, remove, listed } = await start();
    await put(3, series9(2));
    expect(await listed(3)).toMatchObject({ method: "override" });
    const { status, body } = await remove(3);
    expect(status).toBe(200);
    expect(body).toMatchObject({ media: { id: 3 } });
    const { method } = read(z.object({ match: z.object({ method: z.string() }) }), body).match;
    expect(["mapping", "relation", "search"]).toContain(method);
    expect(await listed(3)).toEqual(read(withMatch, body).match);
    // Nothing to undo is not an error.
    expect(await remove(3)).toMatchObject({ status: 200 });
  });

  it("forgets a kept match too", async () => {
    const { put, remove, request } = await start();
    await put(1, series9(2));
    await put(1, { state: "hidden" });
    expect(await remove(1)).toMatchObject({ body: { match: { status: "matched", method: "search" } } });
    expect((await request("/matches/1", { method: "PUT", body: '{"state":"unhide"}' })).status).toBe(409);
  });

  it("shows an error for the match if the automatic match can't be found", async () => {
    const { put, remove, db } = await start();
    await put(1, { state: "hidden" });
    void db;
    const down = await start({ tvdb: await unusedAddress(), db });
    expect(await down.remove(1)).toMatchObject({
      status: 200,
      body: { match: { status: "error", target: null } },
    });
    expect(db.prepare("SELECT * FROM match_override").all()).toEqual([]);
    void remove;
  });
});

describe("edits at the same time", () => {
  it("applies them in the order they came, so the last one is what stays", async () => {
    const latch = gate();
    const { put, remove, listed } = await start({
      tvdb: tvdbStub({ delay: (id) => (id === 9 ? latch.promise : undefined) }),
    });
    const first = put(1, series9(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = put(1, { state: "not-listed" });
    const third = remove(1);
    const fourth = put(1, { state: "hidden" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    latch.resolve();
    const [a, b, c, d] = await Promise.all([first, second, third, fourth]);
    expect(a).toMatchObject({ status: 200, body: { match: { status: "matched" } } });
    expect(b).toMatchObject({ status: 200, body: { match: { status: "not-listed" } } });
    expect(c).toMatchObject({ status: 200, body: { match: { method: "search" } } });
    expect(d).toMatchObject({ status: 200, body: { match: { status: "hidden" } } });
    expect(await listed(1)).toMatchObject({ status: "hidden" });
  });

  it("does not hold up other shows or later edits after a failure", async () => {
    const latch = gate();
    const { put, listed } = await start({
      tvdb: tvdbStub({ delay: (id) => (id === 9 ? latch.promise : undefined) }),
    });
    const slow = put(1, { ...series9(1), tvdbId: 555 });
    const other = await put(3, { state: "hidden" });
    expect(other.status).toBe(200);
    latch.resolve();
    expect((await slow).status).toBe(404);
    expect((await put(1, { state: "hidden" })).status).toBe(200);
    expect(await listed(1)).toMatchObject({ status: "hidden" });
  });

  it("answers a request that was not waited for without harm", async () => {
    const latch = gate();
    const { baseUrl, listed } = await start({
      tvdb: tvdbStub({ delay: (id) => (id === 9 ? latch.promise : undefined) }),
    });
    const abort = new AbortController();
    const pending = fetch(`${baseUrl}/matches/1`, {
      method: "PUT",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(series9(1)),
      signal: abort.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    abort.abort();
    await expect(pending).rejects.toThrow();
    // Time for the server to notice, before TheTVDB answers.
    await new Promise((resolve) => setTimeout(resolve, 50));
    latch.resolve();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await listed(1)).toMatchObject({ method: "search" });
    expect(log.filter((line) => line.includes("failed"))).toEqual([]);
  });
});

describe("persistence", () => {
  it("keeps corrections after a restart, and undoes them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "animetarr-db-"));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const dbPath = join(dir, "animetarr.db");

    const before = await start({ dbPath });
    await before.put(1, series9(2));
    await before.put(3, series9(1));
    await before.put(3, { state: "hidden" });
    before.db.close();

    const after = await start({ dbPath });
    expect(await after.listed(1)).toMatchObject({
      method: "override",
      target: { tvdbId: 9, season: 2 },
    });
    expect(await after.listed(3)).toMatchObject({
      status: "hidden",
      restores: { state: "matched", target: { tvdbId: 9, season: 1 } },
    });
    expect(await after.put(3, { state: "unhide" })).toMatchObject({
      body: { match: { status: "matched", target: { season: 1 } } },
    });
    expect(await after.remove(1)).toMatchObject({ body: { match: { method: "search" } } });
    after.db.close();

    const last = await start({ dbPath });
    expect(await last.listed(1)).toMatchObject({ method: "search" });
    expect(await last.listed(3)).toMatchObject({ method: "override" });
  });
});

describe("overlapping requests", () => {
  it("does not fail a search because the first one that asked for the series gave up", async () => {
    const latch = gate();
    const { baseUrl, tvdb } = await start({
      tvdb: tvdbStub({ delay: (id) => (id === 10 ? latch.promise : undefined) }),
    });
    const get = (signal?: AbortSignal) =>
      fetch(`${baseUrl}/matches/1/candidates?q=https://thetvdb.com/dereferrer/series/10`, { headers: { authorization }, signal });
    const abort = new AbortController();
    const first = get(abort.signal);
    await vi.waitFor(() =>
      expect(tvdb.requests.filter(({ url }) => url.includes("/series/10/"))).toHaveLength(1)
    );
    const second = get();
    await new Promise((resolve) => setTimeout(resolve, 30));
    abort.abort();
    await expect(first).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    latch.resolve();
    const answer = await second;
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ search: { results: [{ tvdbId: 10 }] } });
    // One request was enough for both.
    expect(tvdb.requests.filter(({ url }) => url.includes("/series/10/"))).toHaveLength(1);
    expect(log.filter((line) => line.includes("failed"))).toEqual([]);
  });

  it("stops asking when nobody waits any more, and does not keep a failure", async () => {
    let isDown = true;
    const stub = tvdbStub();
    const { candidates } = await start({
      tvdb: (request, count) =>
        isDown && request.url.includes("/series/10/") ? { status: 500, json: {} } : stub(request, count),
    });
    expect((await candidates(1, "10")).status).toBe(502);
    isDown = false;
    expect(await candidates(1, "10")).toMatchObject({ status: 200 });
  });

  it("applies a decision that is saved while a season is being matched", async () => {
    const latch = gate();
    const { request, put, anilist: aniStub } = await start({
      tvdb: tvdbStub({ delaySearch: () => latch.promise }),
    });
    const loading = request("/seasons/2023/fall");
    // Show 3 is being searched for, which is held back.
    await vi.waitFor(() => expect(aniStub.requests.length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await put(3, { state: "hidden" })).status).toBe(200);
    latch.resolve();
    const { body } = await loading;
    const { shows } = read(
      z.object({ shows: z.array(z.object({ media: z.object({ id: z.number() }), match: z.object({ status: z.string() }) })) }),
      body
    );
    expect(shows.find(({ media }) => media.id === 3)?.match.status).toBe("hidden");
  });
});

describe("AniList's limit", () => {
  it("reuses the shows of a stored season, so that corrections cost no requests", async () => {
    const { request, put, remove, anilist: aniStub } = await start();
    await request("/seasons/2023/fall");
    const asked = aniStub.requests.length;
    for (let round = 0; round < 15; round++) {
      expect((await put(1, series9(1))).status).toBe(200);
      expect((await put(3, { state: "hidden" })).status).toBe(200);
      expect((await remove(3)).status).toBe(200);
    }
    expect(aniStub.requests).toHaveLength(asked);
  });

  it("asks AniList once for a show that is not in a stored season, and shares the request", async () => {
    const { put, candidates, anilist: aniStub } = await start();
    await Promise.all([
      put(2, { state: "hidden" }),
      candidates(2),
      put(2, { state: "not-listed" }),
      candidates(2),
    ]);
    await put(2, { state: "hidden" });
    expect(aniStub.requests.filter(({ body }) => JSON.stringify(body).includes('"id":2'))).toHaveLength(1);
  });

  it("hides and resets a known show while AniList is down, but not an unknown one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "animetarr-db-"));
    onTestFinished(() => rmSync(dir, { recursive: true }));
    const dbPath = join(dir, "animetarr.db");
    const before = await start({ dbPath });
    await before.request("/seasons/2023/fall");
    before.db.close();

    const down = await start({ dbPath, anilist: await unusedAddress() });
    expect((await down.put(1, { state: "hidden" })).status).toBe(200);
    expect((await down.remove(1)).status).toBe(200);
    expect((await down.candidates(1)).status).toBe(200);
    expect(await down.put(2, { state: "hidden" })).toEqual({
      status: 502,
      body: { message: "AniList could not be reached (ECONNREFUSED)." },
    });
  });
});

describe("a slow library", () => {
  it("does not hold up edits, or the answer for long", async () => {
    const { put, candidates } = await start({ sonarr: () => "stall" });
    const started = Date.now();
    const answers = await Promise.all([put(1, series9(1)), put(1, { state: "hidden" }), put(3, { state: "hidden" })]);
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200]);
    expect(answers[0].body).toMatchObject({ inLibrary: null });
    expect(Date.now() - started).toBeLessThan(250);
    expect(await candidates(1)).toMatchObject({ status: 200, body: { candidates: [{ inLibrary: null }] } });
  });
});

describe("what a reopened dialog shows", () => {
  const seriesOf = z.object({ tvdbId: z.number(), title: z.string(), seasons: z.array(z.number()).nullable() });

  it("describes a corrected show and still offers what the matcher found", async () => {
    const { put, candidates } = await start();
    await put(1, { ...series9(2) });
    const { body } = await candidates(1);
    expect(body).toMatchObject({
      current: { status: "matched", method: "override", title: "Frieren", target: { tvdbId: 9, season: 2 } },
      currentSeries: { kind: "series", tvdbId: 9, title: "Frieren", seasons: [0, 1, 2], inLibrary: true },
      restores: null,
      // The matcher's own answer, not the correction.
      candidates: [{ kind: "series", tvdbId: 9, target: { season: 1 } }],
    });
    expect(read(z.object({ candidates: z.array(seriesOf) }), body).candidates.length).toBeGreaterThan(0);
  });

  it("describes what a hidden or unlisted show would bring back", async () => {
    const { put, candidates } = await start();
    await put(1, series9(2));
    await put(1, { state: "hidden" });
    expect(await candidates(1)).toMatchObject({
      body: {
        current: { status: "hidden" },
        currentSeries: null,
        restores: {
          state: "matched",
          target: { tvdbId: 9, season: 2 },
          series: { kind: "series", tvdbId: 9, title: "Frieren" },
        },
        candidates: [{ tvdbId: 9 }],
      },
    });
    await put(3, { state: "not-listed" });
    await put(3, { state: "hidden" });
    expect(await candidates(3)).toMatchObject({ body: { restores: { state: "not-listed" } } });
  });
});

describe("other formats", () => {
  const FRIEREN = { id: 1, title: { romaji: null, native: null, english: "Frieren" }, siteUrl: null };
  const ova = anilistShow(5, "Frieren: Mini Stories", {
    format: "OVA",
    startDate: START,
    synonyms: ["Frieren"],
    relations: {
      edges: [{ relationType: "PARENT", node: { ...FRIEREN, type: "ANIME", format: "TV" } }],
    },
  });
  const movie = anilistShow(6, "Some Movie", { format: "MOVIE", startDate: START });
  const continuing = anilistShow(7, "Frieren", {
    season: "SUMMER", seasonYear: 2023, status: "RELEASING", startDate: START,
  });
  const upstream = {
    anilist: (({ body }) => {
      const query = JSON.stringify(body);
      if (query.includes("status: RELEASING")) return { json: anilistPage([continuing]) };
      const { id } = read(z.object({ variables: z.object({ id: z.number().optional() }) }), body).variables;
      if (id !== undefined) return { json: anilistPage([ova, movie].filter((show) => show.id === id)) };
      return { json: anilistPage(query.includes("season: $season") ? [ova, movie] : []) };
    }) satisfies Respond,
    mapping: { 1: { tvdbId: 9, season: 1 }, 6: { tmdbMovieIds: [55] } },
  };

  it.each([
    ["an OVA", 5, { state: "matched", kind: "series", tvdbId: 9, season: 0 }, false],
    ["a movie", 6, { state: "matched", kind: "movie", tmdbId: 77 }, false],
    ["a continuing show", 7, { state: "matched", kind: "series", tvdbId: 10, season: 1 }, true],
  ])("corrects, hides and restores %s", async (_what, id, { state, ...target }, isContinuing) => {
    const { request, put, remove } = await start(upstream);
    const listed = async () => {
      const { body } = await request("/seasons/2023/fall?continuing=true");
      const shows = z.object({ shows: z.array(z.looseObject({ media: z.object({ id: z.number() }) })) });
      return read(shows, body).shows.find(({ media }) => media.id === id);
    };
    const before = await listed();
    const corrected = await put(id, { state, ...target });
    expect(corrected).toMatchObject({
      status: 200,
      body: { media: { id }, match: { method: "override", target } },
    });
    expect(corrected.body).not.toHaveProperty("isContinuing");
    expect(corrected.body).toHaveProperty("media.category");
    expect(await listed()).toMatchObject({ match: { method: "override", target }, isContinuing });
    expect((await put(id, { state: "hidden" })).status).toBe(200);
    expect(await listed()).toMatchObject({ match: { status: "hidden" }, isContinuing });
    expect((await put(id, { state: "unhide" })).status).toBe(200);
    expect(await listed()).toMatchObject({ match: { method: "override", target } });
    expect((await remove(id)).status).toBe(200);
    expect(await listed()).toEqual(before);
  });

  it("offers a movie that is not confirmed", async () => {
    const { candidates, put } = await start(upstream);
    const target = { kind: "movie", tmdbId: 55 };
    const candidate = {
      ...target, target, title: "Some Movie", confidence: 80, inLibrary: null,
      link: "https://www.themoviedb.org/movie/55",
    };
    expect(await candidates(6)).toMatchObject({
      status: 200,
      body: { kind: "movie", current: { status: "needs-review", target }, candidates: [candidate] },
    });
    await put(6, { state: "matched", ...target });
    expect(await candidates(6)).toMatchObject({
      body: { current: { method: "override", title: "Some Movie" }, candidates: [candidate] },
    });
  });

  it("scores the results for an OVA like the matcher does", async () => {
    // The mapping has the series of the main show under another name.
    const { candidates } = await start({ ...upstream, mapping: { 1: { tvdbId: 10, season: 1 } } });
    const { body } = await candidates(5, "frieren");
    const rated = z.array(
      z.object({ tvdbId: z.number(), confidence: z.number(), reasons: z.array(z.string()) })
    );
    const { search } = read(z.object({ search: z.object({ results: rated }) }), body);
    const other = search.results.find(({ tvdbId }) => tvdbId === 10);
    expect(other?.reasons.join()).toContain("The show that this one belongs to is part of this series.");
  });
});

describe("logging", () => {
  it("writes text from a search with control characters out", async () => {
    const { candidates } = await start();
    await candidates(1, "x\n2026 forged line\u001b[31m\u009b\u2028\"");
    const searches = log.filter((line) => line.startsWith("Search:"));
    expect(searches.length).toBeGreaterThan(0);
    for (const line of searches) {
      // eslint-disable-next-line no-control-regex
      expect(line).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
    }
    expect(searches.join()).toContain("forged line");
  });
});

describe("movies with Radarr", () => {
  const onTmdb = [
    radarrMovie(55, "Frieren: The Movie"),
    radarrMovie(56, "Frieren: The Movie", { year: 1999, inCinemas: "1999-01-01T00:00:00Z", status: "inCinemas" }),
    radarrMovie(9, "Nine"),
  ];
  const set = async (options: Parameters<typeof fakeRadarr>[0] = {}) => {
    const radarr = await fakeRadarr({ onTmdb, ...options });
    return { ...(await start({ radarr: radarr.baseUrl })), radarr };
  };
  const add = (request: Awaited<ReturnType<typeof start>>["request"], body: unknown) =>
    request("/movies", { method: "POST", body: JSON.stringify(body) });

  it("describes the match and searches by title, id and address", async () => {
    const { candidates } = await set({ library: [{ tmdbId: 55, title: "Frieren: The Movie" }] });
    const movie = {
      kind: "movie",
      tmdbId: 55,
      title: "Frieren: The Movie",
      year: 2023,
      image: "https://image.tmdb.org/t/p/w342/a.jpg",
      status: "Released",
      link: "https://www.themoviedb.org/movie/55",
      inLibrary: true,
    };
    const { body } = await candidates(2, "frieren");
    expect(body).toMatchObject({
      current: { status: "matched", method: "search", target: { tmdbId: 55 } },
      currentSeries: null,
      currentMovie: movie,
      candidates: [{ ...movie, target: { kind: "movie", tmdbId: 55 } }, { tmdbId: 56 }],
      search: { type: "text", results: [{ tmdbId: 55 }, { tmdbId: 56, status: "In cinemas", inLibrary: false }] },
    });
    // A number can be the id of either.
    expect(await candidates(2, "9")).toMatchObject({
      body: { search: { type: "number", results: [{ kind: "movie", tmdbId: 9 }, { kind: "series", tvdbId: 9 }] } },
    });
    expect(await candidates(2, "https://www.themoviedb.org/movie/56-frieren")).toMatchObject({
      body: { search: { type: "url", results: [{ tmdbId: 56 }], message: null } },
    });
    expect(await candidates(2, "themoviedb.org/movie/404")).toMatchObject({
      body: { search: { results: [], message: "TMDB has no such movie." } },
    });
    expect(await candidates(2, "nothing")).toMatchObject({
      body: { search: { results: [], message: "TMDB found no movie with this title." } },
    });
  });

  it("only returns 8 results for a number", async () => {
    const { candidates } = await set({
      onTmdb: Array.from({ length: 15 }, (_, index) => radarrMovie(700 + index, `Agent 86 ${index}`)),
    });
    const { body } = await candidates(2, "86");
    const { search } = read(z.object({ search: z.object({ results: z.array(z.unknown()) }) }), body);
    expect(search.results).toHaveLength(8);
  });

  it("only saves a movie that TMDB has, and nothing if Radarr can't say so", async () => {
    const { put, db, candidates } = await set();
    const chosen = { state: "matched", kind: "movie" };
    expect(await put(2, { ...chosen, tmdbId: 404 })).toMatchObject({ status: 404, body: { code: "movie-not-found" } });
    const down = await start({ radarr: await unusedAddress() });
    expect((await down.put(2, { ...chosen, tmdbId: 56 })).status).toBe(502);
    for (const one of [db, down.db]) expect(one.prepare("SELECT * FROM match_override").all()).toEqual([]);

    expect((await put(2, { ...chosen, tmdbId: 56 })).status).toBe(200);
    expect((await put(2, { state: "hidden" })).status).toBe(200);
    expect(await candidates(2)).toMatchObject({
      body: { currentMovie: null, restores: { state: "matched", series: null, movie: { tmdbId: 56, year: 1999 } } },
    });
  });

  it("says that Radarr is unavailable instead of returning no results", async () => {
    const { candidates } = await start({ radarr: await unusedAddress() });
    expect((await candidates(2, "frieren")).status).toBe(502);
    expect(await candidates(2)).toMatchObject({ status: 200, body: { current: { status: "error" } } });
  });

  it("stops asking for a season of movies once Radarr is clearly down", async () => {
    const movies = Array.from({ length: 40 }, (_, index) =>
      anilistShow(100 + index, `Movie ${index}`, { format: "MOVIE", startDate: START })
    );
    const radarr = await fakeRadarr({ override: () => ({ status: 500, json: {} }) });
    const { request } = await start({ radarr: radarr.baseUrl, anilist: () => ({ json: anilistPage(movies) }) });
    const { body } = await request("/seasons/2023/fall");
    const { shows } = read(z.object({ shows: z.array(withMatch) }), body);
    expect(shows).toHaveLength(40);
    expect(shows.every(({ match }) => read(z.object({ status: z.string() }), match).status === "error")).toBe(true);
    expect(radarr.requests.length).toBeLessThan(20);
  });

  it("gives a Radarr that hangs its time only once", async () => {
    const radarr = await fakeRadarr({ override: ({ url }) => (url.includes("lookup") ? "stall" : undefined) });
    const { candidates } = await start({
      radarr: radarr.baseUrl,
      mapping: { 2: { tmdbMovieIds: [55] } },
      patienceMs: { total: 200, least: 20 },
    });
    // Matching took all of the time, so the search only gets the least.
    expect(await candidates(2, "frieren")).toMatchObject({
      status: 504,
      body: { message: "Radarr did not answer in time." },
    });
  });

  it("counts an added movie for the question about support, but not a failed one", async () => {
    const { request, db } = await set();
    const isCounted = () =>
      JSON.stringify(db.prepare("SELECT value FROM kv WHERE key = 'support-prompt'").all()).includes("hasAdded\\\":true");
    await add(request, { tmdbId: 404 });
    expect(isCounted()).toBe(false);
    await add(request, { tmdbId: 55 });
    expect(isCounted()).toBe(true);
  });

  it("adds a movie for a session, but only if the UI asks", async () => {
    const { baseUrl, radarr } = await set();
    const post = (path: string, body: unknown, headers: Record<string, string>) =>
      fetch(baseUrl + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    const ui = { "x-requested-with": "animetarr" };
    const signedIn = await post("/auth/session", { password: PASSWORD, remember: false }, ui);
    const cookie = signedIn.headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
    expect((await post("/movies", { tmdbId: 55 }, { cookie })).status).toBe(403);
    const elsewhere = { ...ui, cookie, "sec-fetch-site": "cross-site" };
    expect((await post("/movies", { tmdbId: 55 }, elsewhere)).status).toBe(403);
    expect(radarr.added()).toEqual([]);
    expect((await post("/movies", { tmdbId: 55 }, { ...ui, cookie })).status).toBe(200);
    expect(radarr.added()).toHaveLength(1);
  });

  it("adds a movie, and the season then has it", async () => {
    const { request, radarr } = await set();
    expect(await add(request, { tmdbId: 55 })).toMatchObject({ status: 200, body: { outcome: "added", tmdbId: 55 } });
    expect(await add(request, { tmdbId: 55 })).toMatchObject({ status: 200, body: { outcome: "unchanged" } });
    expect(await add(request, { tmdbId: 404 })).toMatchObject({ status: 404, body: { code: "movie-not-found" } });
    expect(radarr.added()).toHaveLength(1);
  });

  it.each([{}, { tmdbId: "55" }, { tmdbId: 0 }, { tmdbId: 1.5 }, { tmdbId: 55, monitored: false }])(
    "refuses to add %j",
    async (body) => {
      const { request, radarr } = await set();
      expect((await add(request, body)).status).toBe(400);
      expect(radarr.requests).toEqual([]);
    }
  );

  it("needs the password, and Radarr", async () => {
    const { request } = await start();
    const init = { method: "POST", body: '{"tmdbId":55}' };
    expect((await request("/movies", { ...init, headers: { authorization: "" } })).status).toBe(401);
    expect(await request("/movies", init)).toMatchObject({ status: 501, body: { code: "radarr-not-configured" } });
  });

  it("keeps the libraries apart", async () => {
    const season = (() => ({ json: anilistPage([SHOWS[1], SHOWS[2]]) })) satisfies Respond;
    const list = async (radarr?: string, sonarr?: string) =>
      (await (await start({ anilist: season, radarr, sonarr })).request("/seasons/2023/fall")).body;
    const both = await fakeRadarr({ onTmdb, library: [{ tmdbId: 55, title: "A" }] });
    expect(await list(both.baseUrl)).toMatchObject({
      library: { status: "ok" },
      movieLibrary: { status: "ok" },
      shows: [{ inLibrary: true, libraryMovie: null }, { inLibrary: true, libraryMovie: "monitored" }],
    });
    for (const [movie, libraryMovie] of [
      [{ monitored: false }, "not-monitored"],
      [{ monitored: false, hasFile: true }, "downloaded"],
    ] as const) {
      const one = await fakeRadarr({ onTmdb, library: [{ tmdbId: 55, title: "A", ...movie }] });
      expect(await list(one.baseUrl)).toMatchObject({ shows: [{}, { inLibrary: true, libraryMovie }] });
    }
    expect(await list((await fakeRadarr({ onTmdb })).baseUrl, await unusedAddress())).toMatchObject({
      library: { status: "error" },
      movieLibrary: { status: "ok" },
      shows: [{ inLibrary: null }, { inLibrary: false }],
    });
    const broken = await fakeRadarr({
      onTmdb,
      override: ({ url }) => (url === "/movie" ? { status: 401, text: "" } : undefined),
    });
    expect(await list(broken.baseUrl)).toMatchObject({
      library: { status: "ok" },
      movieLibrary: { status: "error", message: expect.stringContaining("RADARR_API_KEY") as unknown },
      shows: [{ inLibrary: true }, { match: { status: "matched" }, inLibrary: null }],
    });
    expect(await list()).toMatchObject({
      movieLibrary: { status: "not-configured" },
      shows: [{ inLibrary: true }, { inLibrary: null }],
    });
  });
});

it("briefly remembers that AniList does not have a show", async () => {
  const { candidates, anilist: stub } = await start();
  expect((await candidates(4)).status).toBe(404);
  const asked = stub.requests.length;
  expect((await candidates(4)).status).toBe(404);
  expect(stub.requests).toHaveLength(asked);
});

describe("the title of a choice that is saved without translations", () => {
  const startRefusing = () => {
    const stub = tvdbStub();
    return start({
      tvdb: (request, count) =>
        request.url.includes("translations") ? { status: 400, json: {} } : stub(request, count),
    });
  };

  it("does not replace the one from before", async () => {
    const { put, listed, db } = await startRefusing();
    const target = { kind: "series" as const, tvdbId: 9, season: 1 };
    new MatchOverrides(db).texts.save(target, { title: "The English title" });
    expect(await put(1, series9(2))).toMatchObject({ body: { match: { title: "The English title" } } });
    expect(await listed(1)).toMatchObject({ title: "The English title" });
  });

  it("is looked up again soon if there was none", async () => {
    const { put, db } = await startRefusing();
    expect(await put(1, series9(2))).toMatchObject({ body: { match: { title: "Frieren" } } });
    expect(new MatchOverrides(db).texts.get({ kind: "series", tvdbId: 9, season: 2 })).toEqual({
      title: "Frieren",
      checkedAt: 0,
    });
  });
});

it("answers a correction with the description of the series, and keeps it for the season", async () => {
  const overviewTranslations = [
    { language: "deu", overview: "Eine Elfe." },
    { language: "eng", overview: "An <i>elf</i>." },
  ];
  const { put, listed, tvdb } = await start({
    tvdb: async (request, count) => {
      const reply = await tvdbStub()(request, count);
      return request.url.startsWith("/series/9/")
        ? { json: { status: "success", data: { ...CATALOG[9], translations: { nameTranslations: null, overviewTranslations } } } }
        : reply;
    },
  });
  expect(await put(1, series9(2))).toMatchObject({ body: { match: { description: "An elf." } } });
  const asked = tvdb.requests.filter(({ url }) => url.startsWith("/series/9/")).length;
  expect(await listed(1)).toMatchObject({ method: "override", description: "An elf." });
  expect(tvdb.requests.filter(({ url }) => url.startsWith("/series/9/"))).toHaveLength(asked);
});
