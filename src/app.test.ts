import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createApp } from "./app";
import { securityHeaders } from "./controllers";
import { AniList } from "./services/anichart";
import { Corrections } from "./services/corrections";
import { openDatabase } from "./services/db";
import { IdMap } from "./services/idMap";
import { Matcher } from "./services/matcher";
import { KeyValueStore, MatchCache, MatchOverrides } from "./services/repositories";
import { SeasonLists } from "./services/seasonLists";
import { Sonarr } from "./services/sonarr";
import { RecentCalls, StatusService } from "./services/status";
import { Suggestions } from "./services/suggestions";
import { TVDB } from "./services/tvdb";
import { anilistPage, anilistShow } from "./testing/anilistShow";
import {
  listen,
  type ReceivedRequest,
  type StubReply,
  stubService,
  unusedAddress,
} from "./testing/stubServer";
import { testAuth } from "./testing/testAuth";
import { testBlocks } from "./testing/testBlocks";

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

type Respond = (request: ReceivedRequest, count: number) => StubReply | Promise<StubReply>;

const startDate = { year: 2023, month: 9, day: 29 };
/** One show for each title, all of them on the first page. */
const airing =
  (...titles: (string | null)[]): Respond =>
  (_request, count) => ({
    json: anilistPage(
      count === 1 ? titles.map((title, index) => anilistShow(index + 1, title, { startDate })) : []
    ),
  });
const tvdbWith =
  (search: Respond): Respond =>
  (request, count) =>
    request.url === "/login"
      ? { json: { status: "success", data: { token: "t" } } }
      : search(request, count);
/** The series 9, "Frieren". */
const found: Respond = ({ url }) => ({
  json: {
    status: "success",
    data: url.startsWith("/search")
      ? [{ tvdb_id: "9", name: "Frieren", country: "jpn", first_air_time: "2023-09-29" }]
      : {
          id: 9,
          name: "Frieren",
          originalCountry: "jpn",
          defaultSeasonType: 1,
          genres: [{ slug: "anime" }],
          episodes: [{ seasonNumber: 1, aired: "2023-09-29" }],
        },
  },
});
const isSearchFor = (title: string, { url }: ReceivedRequest) => url.includes(`query=${title}&`);

/** Start the app against stubs. A string is used as the address instead. */
async function start(
  upstream: { anilist?: Respond | string; tvdb?: Respond | string; sonarr?: Respond | string } = {},
  sonarrSettings: { qualityProfileId?: string } = { qualityProfileId: "3" }
) {
  const fallback: Respond = () => ({ status: 500, json: {} });
  const address = async (respond: Respond | string | undefined) =>
    typeof respond === "string"
      ? { baseUrl: respond, requests: [] }
      : stubService(respond ?? fallback);
  const [anilist, tvdb, sonarr] = await Promise.all([
    address(upstream.anilist),
    address(upstream.tvdb),
    address(upstream.sonarr),
  ]);
  const quick = { timeoutMs: 200, retryDelayMs: 1 };
  const db = openDatabase(":memory:");
  onTestFinished(() => db.close());
  const kv = new KeyValueStore(db);
  const calls = { tvdb: new RecentCalls("TheTVDB", "TVDB_API_KEY"), anilist: new RecentCalls("AniList") };
  const aniList = new AniList({ ...quick, baseUrl: anilist.baseUrl, onResult: calls.anilist.record });
  const tvdbClient = new TVDB({}, { ...quick, baseUrl: tvdb.baseUrl, onResult: calls.tvdb.record });
  const overrides = new MatchOverrides(db);
  const idMap = new IdMap(kv);
  const matcher = new Matcher(
    { tvdb: tvdbClient, idMap, overrides, cache: new MatchCache(db, "test") },
    85
  );
  onTestFinished(() => matcher.stop());
  const sonarrService = new Sonarr(
    { baseUrl: sonarr.baseUrl, apiKey: "sonarr-key", rootFolderPath: "/anime/", ...sonarrSettings },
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
      sonarr: sonarrService,
      corrections: new Corrections({
        anilist: aniList,
        tvdb: tvdbClient,
        matcher,
        overrides,
        blocks,
        sonarr: sonarrService,
        kv,
        libraryWaitMs: 100,
      }),
      status: new StatusService({ sonarr: sonarrService, ...calls }),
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
  const post = (path: string, body: unknown) =>
    request(path, { method: "POST", body: JSON.stringify(body) });
  return { request, post, anilist, tvdb, sonarr, baseUrl };
}

describe("requests", () => {
  it("serves the UI, the version and JSON for unknown paths", async () => {
    const { request } = await start();
    for (const path of ["/dashboard", "/dashboard/2026/fall", "/login", "/settings"]) {
      expect(await request(path)).toEqual({ status: 200, body: "<app-root>" });
    }
    expect((await request("/version")).status).toBe(200);
    expect(await request("/nope")).toEqual({ status: 404, body: { message: "Not found." } });
  });

  it.each([
    "GET /series",
    "POST /series",
    "POST /movies",
    "GET /series/ids",
    "GET /series/library",
    "GET /seasons/2023/fall",
    "GET /matches/1/candidates",
    "PUT /matches/1",
    "DELETE /matches/1",
    "GET /blocks",
    "GET /blocks/preview?anilistId=1",
    "POST /blocks",
    "DELETE /blocks/1",
    "PUT /blocks/1/exceptions/2",
    "DELETE /blocks/1/exceptions/2",
    "GET /status",
    "PUT /suggestions/dismissed/1",
    "DELETE /suggestions/dismissed/1",
    "GET /passkeys",
    "POST /passkeys/options",
    "GET /preferences",
    "PATCH /preferences",
    "POST /support/visits",
    "POST /support/prompt",
  ])("needs a session or the password for %s", async (route) => {
    const [method, path] = route.split(" ");
    const { request, anilist, sonarr } = await start();
    const answer = await request(path, { method, headers: { authorization: "" } });
    expect(answer.status).toBe(401);
    expect([...anilist.requests, ...sonarr.requests]).toEqual([]);
  });

  it("accepts the password from scripts, in every request", async () => {
    const { request } = await start({ sonarr: () => ({ json: [] }) });
    expect((await request("/series/ids")).status).toBe(200);
    expect(
      await request("/series/ids", { headers: { authorization: "Basic wrong" } })
    ).toEqual({ status: 401, body: { message: "Unauthorized" } });
    expect(log.join()).not.toContain(PASSWORD);
  });

  it("limits where the UI may load from and hides its address from others", async () => {
    const { baseUrl } = await start();
    const { headers } = await fetch(`${baseUrl}/login`);
    const policy = headers.get("content-security-policy")?.split("; ");
    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain(
      "img-src 'self' data: https://*.anilist.co https://artworks.thetvdb.com https://image.tmdb.org"
    );
    expect(policy).toContain("frame-ancestors 'self'");
    expect(headers.get("referrer-policy")).toBe("same-origin");
    expect(headers.get("cache-control")).toBe("no-cache");
  });

  it("may be shown in a frame by the origins in the settings", async () => {
    const app = express()
      .use(securityHeaders(["https://dash.test", "http://nas:81"]))
      .use((_req, res) => res.end());
    const { headers } = await fetch(await listen(app));
    expect(headers.get("content-security-policy")?.split("; ")).toContain(
      "frame-ancestors 'self' https://dash.test http://nas:81"
    );
  });

  it("allows a frame only for the player of trailers", async () => {
    const { baseUrl } = await start();
    const { headers } = await fetch(baseUrl);
    const policy = headers.get("content-security-policy")?.split("; ");
    expect(policy).toContain("frame-src https://www.youtube-nocookie.com");
    expect(headers.get("referrer-policy")).toBe("same-origin");
  });

  it("neither returns nor logs a body that is not valid JSON", async () => {
    const { request } = await start();
    const response = await request("/auth/session", { method: "POST", body: '{"password": hunter2' });
    expect(response).toEqual({
      status: 400,
      body: { message: "The request body is not valid JSON." },
    });
    expect(log.join()).not.toContain("hunter2");
  });
});

describe("the support prompt", () => {
  const today = new Date().toISOString().slice(0, 10);

  it("is due only after a title was added, and is given out once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const lookup = { title: "Frieren" };
    let refuse = true;
    const { post } = await start({
      sonarr: ({ method }) =>
        method === "GET"
          ? { json: [lookup] }
          : refuse
            ? { status: 400, json: { message: "No." } }
            : { status: 201, json: { tvdbId: 5 } },
    });
    const visit = async () => {
      const { body } = await post("/support/visits", { day: new Date().toISOString().slice(0, 10) });
      return body;
    };
    for (let day = 0; day < 6; day++) {
      expect(await visit()).toEqual({ show: false });
      vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    }
    expect((await post("/series", { tvdbId: 5 })).status).toBe(422);
    expect(await visit()).toEqual({ show: false });
    refuse = false;
    expect((await post("/series", { tvdbId: 5 })).status).toBe(200);
    await vi.waitFor(async () => expect(await visit()).toEqual({ show: true }));
    expect((await post("/support/prompt", {})).body).toEqual({ show: true });
    expect((await post("/support/prompt", {})).body).toEqual({ show: false });
    expect(await visit()).toEqual({ show: false });
  });

  it("needs a sign-in and a date", async () => {
    const { request, post } = await start();
    const init = { method: "POST", headers: { authorization: "" }, body: `{"day":"${today}"}` };
    expect((await request("/support/visits", init)).status).toBe(401);
    expect((await post("/support/visits", { day: "today" })).status).toBe(400);
  });
});

describe("the preferences", () => {
  it("are kept, and can be changed one at a time", async () => {
    const { request } = await start();
    const defaults = { tab: "shows", sort: "popularity", countries: ["jp"], hideAdded: false, hiddenTabs: [], suggestions: false };
    expect(await request("/preferences")).toEqual({ status: 200, body: defaults });
    const change = (body: unknown) => request("/preferences", { method: "PATCH", body: JSON.stringify(body) });
    expect((await change({ sort: "title" })).body).toEqual({ ...defaults, sort: "title" });
    const all = { ...defaults, sort: "title", countries: ["jp", "kr"] };
    expect((await change({ countries: ["kr", "jp", "kr"] })).body).toEqual(all);
    expect((await request("/preferences")).body).toEqual(all);
    const hidden = { ...all, hiddenTabs: ["shorts", "music"] };
    expect((await change({ hiddenTabs: ["music", "shorts", "music"] })).body).toEqual(hidden);
    expect((await change({ hiddenTabs: [] })).body).toEqual(all);
  });

  it("turn on the suggestions, whose state a season has then", async () => {
    const { request } = await start({ anilist: airing("Frieren"), tvdb: tvdbWith(found), sonarr: () => ({ json: [] }) });
    expect((await request("/seasons/2023/fall")).body).not.toHaveProperty("suggestions");
    const change = { suggestions: true, sort: "suggested" };
    const changed = await request("/preferences", { method: "PATCH", body: JSON.stringify(change) });
    expect(changed.body).toMatchObject(change);
    // Nothing has loaded the mapping here.
    expect((await request("/seasons/2023/fall")).body).toMatchObject({ suggestions: { status: "unavailable" } });
    expect((await request("/suggestions/dismissed/1", { method: "PUT" })).status).toBe(204);
    expect((await request("/suggestions/dismissed/1", { method: "DELETE" })).status).toBe(204);
    expect((await request("/suggestions/dismissed/x", { method: "PUT" })).status).toBe(400);
  });

  it.each([
    [{ sort: "newest" }, 400],
    [{ countries: [] }, 400],
    [{ hiddenTabs: ["shows", "web", "movies", "shorts", "extras", "music"] }, 400],
    [{ hiddenTabs: ["manga"] }, 400],
    [{ search: "Frieren" }, 400],
    [["title"], 400],
    [{ sort: "x".repeat(3000) }, 413],
  ])("refuse what they don't know", async (body, status) => {
    const { request } = await start();
    const answer = await request("/preferences", { method: "PATCH", body: JSON.stringify(body) });
    expect(answer.status).toBe(status);
    expect((await request("/preferences")).body).toMatchObject({ sort: "popularity" });
  });
});

describe("GET /seasons with bad requests and failures", () => {
  it.each(["/abc/fall", "/1900/fall", "/9999/fall", "/2024.5/fall", "/2024/autumn", "/0x7E8/fall"])(
    "answers 400 for %s",
    async (path) => {
      const { request, anilist } = await start();
      expect((await request(`/seasons${path}`)).status).toBe(400);
      expect(anilist.requests).toHaveLength(0);
    }
  );

  it("says when AniList is unreachable, without its address", async () => {
    const address = await unusedAddress();
    const { request } = await start({ anilist: address });
    expect(await request("/seasons/2024/fall")).toEqual({
      status: 502,
      body: { message: "AniList could not be reached (ECONNREFUSED)." },
    });
    expect(log.join()).not.toContain(address);
  });

  it("says when AniList does not answer", async () => {
    const { request } = await start({ anilist: () => "stall" });
    expect((await request("/seasons/2024/fall")).status).toBe(504);
  });

  it("says of every show that TheTVDB can't log in", async () => {
    const { request, tvdb } = await start({
      anilist: airing("Frieren", "Other"),
      tvdb: () => ({ status: 401, json: {} }),
    });
    const message = "TheTVDB rejected the API key. Set TVDB_API_KEY to a valid key.";
    const failed = { match: { status: "error", target: null, message } };
    expect(await request("/seasons/2023/fall")).toMatchObject({ status: 200, body: { shows: [failed, failed] } });
    expect(tvdb.requests).toHaveLength(1);
  });

  it("stops searching when TheTVDB searches fail, and tries again next time", async () => {
    let isDown = true;
    const { request, anilist, tvdb } = await start({
      anilist: airing(...Array.from({ length: 60 }, (_, i) => `A Show ${i}`)),
      tvdb: tvdbWith((r, count) => (isDown ? { status: 500, json: {} } : found(r, count))),
    });
    const failed = Array.from({ length: 60 }, () => ({ match: { status: "error" } }));
    expect(await request("/seasons/2023/fall")).toMatchObject({ status: 200, body: { shows: failed } });
    expect(tvdb.requests.length).toBeLessThan(25);

    isDown = false;
    const asked = anilist.requests.length;
    const { body } = await request("/seasons/2023/fall");
    expect(JSON.stringify(body)).not.toContain('"status":"error","target"');
    expect(anilist.requests).toHaveLength(asked); // It answered the first time.
  });

  it("reports a show whose search fails while the others work", async () => {
    const { request } = await start({
      anilist: airing("Frieren", "Broken"),
      tvdb: tvdbWith((r, count) =>
        isSearchFor("Broken", r) ? { status: 500, json: {} } : found(r, count)
      ),
    });
    expect(await request("/seasons/2023/fall")).toMatchObject({
      status: 200,
      body: {
        shows: [
          { media: { id: 1 }, match: { status: "matched" } },
          { media: { id: 2 }, match: { status: "error", target: null } },
        ],
      },
    });
  });

  it("stops when the client disconnects", async () => {
    const { baseUrl, tvdb } = await start({
      anilist: (_request, count) => ({
        json: anilistPage(
          count === 1 ? Array.from({ length: 30 }, (_, i) => anilistShow(i, `Show ${i}`)) : []
        ),
      }),
      tvdb: tvdbWith(() => "stall"),
    });
    const abort = new AbortController();
    const pending = fetch(`${baseUrl}/seasons/2024/fall`, {
      headers: { authorization },
      signal: abort.signal,
    });
    await vi.waitFor(() => expect(tvdb.requests).toHaveLength(9)); // Login and 8 searches.
    abort.abort();
    await expect(pending).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(tvdb.requests).toHaveLength(9);
    expect(log.filter((line) => line.includes("failed"))).toEqual([]);
  });
});

describe("GET /seasons", () => {
  /** A special, a song, and a show from the season before. */
  const lists: Respond = ({ body }) => {
    const query = JSON.stringify(body);
    const old = { season: "SUMMER", seasonYear: 2023, status: "RELEASING" };
    if (query.includes("status: RELEASING")) {
      return { json: anilistPage([anilistShow(8, "Old", old), anilistShow(1, "Special", old)]) };
    }
    if (query.includes("format: MUSIC")) {
      return { json: anilistPage([anilistShow(2, "Song", { format: "MUSIC" })]) };
    }
    const isSeason = query.includes("season: $season");
    return { json: anilistPage(isSeason ? [anilistShow(1, "Special", { format: "SPECIAL" })] : []) };
  };

  it("needs the password and a valid season", async () => {
    const { request } = await start();
    expect((await request("/seasons/2023/fall", { headers: { authorization: "" } })).status).toBe(401);
    expect((await request("/seasons/2023/autumn")).status).toBe(400);
  });

  it("returns every show with its match, and whether it is in the library", async () => {
    const { request, tvdb } = await start({
      anilist: airing("Frieren", "Unknown", null),
      tvdb: tvdbWith(found),
      sonarr: () => ({ json: [{ tvdbId: 9 }] }),
    });
    const { status, body } = await request("/seasons/2023/fall");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      year: 2023,
      season: "FALL",
      matchThreshold: 85,
      library: { status: "ok" },
      shows: [
        {
          media: { id: 1, title: { english: "Frieren" } },
          match: { status: "matched", target: { kind: "series", tvdbId: 9, season: 1 } },
          inLibrary: true,
          librarySeason: null,
        },
        { media: { id: 2 }, match: { status: "unmatched", target: null }, inLibrary: null },
        { media: { id: 3 }, match: { status: "unmatched", target: null }, inLibrary: null },
      ],
    });

    const asked = tvdb.requests.length;
    expect((await request("/seasons/2023/fall")).body).toEqual(body);
    expect(tvdb.requests).toHaveLength(asked);
  });

  it("lists everything, and what still goes on if asked to", async () => {
    const { request, anilist } = await start({
      anilist: lists,
      tvdb: tvdbWith(() => ({ json: { status: "success", data: [] } })),
      sonarr: () => ({ json: [] }),
    });
    const own = [
      { media: { id: 1, category: "special", continuity: "new" }, isContinuing: false },
      { media: { id: 2, category: "music" }, match: { method: "none" }, isContinuing: false },
    ];
    for (const path of ["/seasons/2023/fall", "/seasons/2023/fall?continuing=false"]) {
      const { body } = await request(path);
      expect(body).toMatchObject({
        shows: own,
        music: { status: "ok" },
        continuing: { status: "not-requested" },
      });
    }
    expect(anilist.requests).toHaveLength(2);
    expect((await request("/seasons/2023/fall?continuing=true")).body).toMatchObject({
      shows: [...own, { media: { id: 8, season: "SUMMER", seasonYear: 2023 }, isContinuing: true }],
      continuing: { status: "ok" },
    });
    expect(anilist.requests).toHaveLength(4);
    expect((await request("/seasons/2023/fall?continuing=yes")).status).toBe(400);
  });

  it("still lists the season if AniList does not give the rest, and asks again", async () => {
    let isDown = true;
    const { request } = await start({
      anilist: (r, count) =>
        isDown && !JSON.stringify(r.body).includes("season: $season")
          ? { status: 500, json: {} }
          : lists(r, count),
      tvdb: tvdbWith(() => ({ json: { status: "success", data: [] } })),
      sonarr: () => ({ json: [] }),
    });
    const failed = { status: "error", message: "AniList answered with an error (HTTP 500)." };
    const answer = await request("/seasons/2023/fall?continuing=true");
    expect(answer).toMatchObject({ status: 200, body: { music: failed, continuing: failed } });
    expect(answer.body).toMatchObject({ shows: [{ media: { id: 1 }, isContinuing: false }] });

    isDown = false;
    expect((await request("/seasons/2023/fall?continuing=true")).body).toMatchObject({
      music: { status: "ok" },
      continuing: { status: "ok" },
      shows: [{ media: { id: 1 } }, { media: { id: 2 } }, { media: { id: 8 } }],
    });
  });

  it("asks only once for loads at the same time, even if one is cancelled", async () => {
    const abort = new AbortController();
    const { baseUrl, request, anilist, tvdb } = await start({
      anilist: async (r, count) => {
        await new Promise((resolve) => setTimeout(resolve, 50)); // All of them have come.
        abort.abort();
        return airing("Frieren", "Unknown")(r, count);
      },
      tvdb: tvdbWith(found),
      sonarr: () => ({ json: [] }),
    });
    const cancelled = fetch(`${baseUrl}/seasons/2023/fall`, {
      headers: { authorization },
      signal: abort.signal,
    });
    const others = [request("/seasons/2023/fall"), request("/seasons/2023/fall")];
    await expect(cancelled).rejects.toThrow();
    expect((await Promise.all(others)).map(({ status }) => status)).toEqual([200, 200]);
    expect(anilist.requests).toHaveLength(2); // The season and its music.
    expect(tvdb.requests).toHaveLength(4); // The login, two searches and a series.
  });

  it.each([
    ["monitored", { seasons: [{ seasonNumber: 1, monitored: true }] }],
    ["not-monitored", { seasons: [{ seasonNumber: 1, monitored: false }] }],
    // Sonarr then downloads nothing of it.
    ["not-monitored", { monitored: false, seasons: [{ seasonNumber: 1, monitored: true }] }],
    // It follows the series, as Sonarr 3 always does.
    ["awaited", { seasons: [{ seasonNumber: 2, monitored: true }] }],
    ["awaited", { monitorNewItems: "all", seasons: [] }],
    ["not-listed", { monitorNewItems: "none", seasons: [{ seasonNumber: 2, monitored: true }] }],
    ["not-listed", { monitored: false, seasons: [] }],
    // TheTVDB no longer has the series.
    ["not-listed", { status: "deleted", seasons: [] }],
    [null, { seasons: "unreadable" }],
  ])("says that the season of a series in the library is %s", async (librarySeason, series) => {
    const { request } = await start({
      anilist: airing("Frieren"),
      tvdb: tvdbWith(found),
      sonarr: () => ({ json: [{ tvdbId: 9, monitored: true, ...series }] }),
    });
    expect((await request("/seasons/2023/fall")).body).toMatchObject({
      shows: [{ match: { target: { season: 1 } }, inLibrary: true, librarySeason }],
    });
  });

  it("does not take a library that can't be read for an empty one", async () => {
    const { request } = await start({
      anilist: airing("Frieren"),
      tvdb: tvdbWith(found),
      sonarr: () => ({ status: 401, text: "" }),
    });
    expect(await request("/seasons/2023/fall")).toMatchObject({
      status: 200,
      body: {
        library: { status: "error", message: "Sonarr rejected the API key. Check SONARR_API_KEY." },
        shows: [{ match: { status: "matched" }, inLibrary: null, librarySeason: null }],
      },
    });
  });
});

describe("Sonarr", () => {
  const lookup = {
    title: "Frieren",
    titleSlug: "frieren",
    seasons: [{ seasonNumber: 0, monitored: true, custom: 1 }],
    images: [{ coverType: "poster", url: "/p.jpg" }],
    extra: "not sent",
  };
  const adding =
    (add: StubReply, lookedUp: unknown = [lookup]): Respond =>
    (request) =>
      request.method === "POST" ? add : { json: lookedUp };

  it("lists the ids of the library, skipping bad entries", async () => {
    const { request, sonarr } = await start({
      sonarr: () => ({ json: [{ tvdbId: 1, title: null }, { title: "no id" }, { tvdbId: 2 }] }),
    });
    expect(await request("/series/ids")).toEqual({ status: 200, body: [1, 2] });
    expect(sonarr.requests[0].headers["x-api-key"]).toBe("sonarr-key");
  });

  it.each<[string, StubReply, number, string]>([
    ["a bad API key", { status: 401, text: "" }, 502, "Sonarr rejected the API key. Check SONARR_API_KEY."],
    ["a wrong address", { status: 404, json: {} }, 502, "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    ["a web page", { text: "<html>" }, 502, "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    ["something other than a list", { json: {} }, 502, "Sonarr sent an unexpected reply. Check SONARR_API_BASE_URL."],
    ["a server error", { status: 500, json: {} }, 502, "Sonarr answered with an error (HTTP 500)."],
    ["no answer", "stall", 504, "Sonarr did not answer within 0.2 seconds."],
  ])("reports %s", async (_case, reply, status, message) => {
    const { request } = await start({ sonarr: () => reply });
    expect(await request("/series/ids")).toEqual({ status, body: { message } });
  });

  it("reports that Sonarr is unreachable", async () => {
    const { request, post } = await start({ sonarr: await unusedAddress() });
    const expected = {
      status: 502,
      body: { message: "Sonarr could not be reached (ECONNREFUSED)." },
    };
    expect(await request("/series/ids")).toEqual(expected);
    expect(await post("/series", { tvdbId: 5 })).toEqual(expected);
  });

  it("adds a series, sending what it always has", async () => {
    const { post, sonarr } = await start({
      sonarr: adding({ status: 201, json: { tvdbId: 5, id: 1 } }),
    });
    expect(await post("/series", { tvdbId: 5 })).toEqual({
      status: 200,
      body: { tvdbId: 5, id: 1 },
    });
    expect(sonarr.requests[0].url).toBe("/series/lookup?term=tvdb:5");
    expect(sonarr.requests[1].body).toEqual({
      tvdbId: 5,
      title: "Frieren",
      qualityProfileId: "3",
      titleSlug: "frieren",
      seasons: lookup.seasons,
      images: lookup.images,
      rootFolderPath: "/anime/",
      seasonFolder: true,
      monitored: true,
      seriesType: "anime",
      addOptions: { searchForMissingEpisodes: true },
    });
  });

  it.each([undefined, {}, { tvdbId: null }, { tvdbId: 0 }, { tvdbId: "5 or 6" }, { tvdbId: -1 }, { tvdbId: 1.5 }])(
    "answers 400 for %j",
    async (body) => {
      const { post, sonarr } = await start();
      expect((await post("/series", body)).status).toBe(400);
      expect(sonarr.requests).toHaveLength(0);
    }
  );

  it("explains that a malformed profile prevents adding, without calling Sonarr", async () => {
    const { request, post, sonarr } = await start({ sonarr: () => ({ json: [{ tvdbId: 1 }] }) }, {});
    const { status, body } = await post("/series", { tvdbId: 5 });
    expect(status).toBe(500);
    expect(JSON.stringify(body)).toContain("SONARR_QUALITY_PROFILE_ID");
    expect(sonarr.requests).toHaveLength(0);
    expect(await request("/series/ids")).toEqual({ status: 200, body: [1] });
  });

  it("answers 404 when the lookup finds nothing", async () => {
    const { post, sonarr } = await start({ sonarr: adding({ json: {} }, []) });
    expect((await post("/series", { tvdbId: 5 })).status).toBe(404);
    expect(sonarr.requests).toHaveLength(1);
  });

  it.each<[string, StubReply, number, string, string?]>([
    [
      "a series that already exists",
      {
        status: 400,
        json: [
          { errorCode: "SeriesExistsValidator", errorMessage: "This series has already been added" },
        ],
      },
      409,
      "This series is already in Sonarr.",
    ],
    [
      "another validation error",
      { status: 400, json: [{ errorMessage: "Root folder does not exist, see http://sonarr.test/x" }] },
      422,
      "Sonarr refused the series: Root folder does not exist, see [address]",
    ],
    [
      "a message",
      { status: 400, json: { message: "Bad path for sonarr-key", description: "at Sonarr.Api" } },
      422,
      "Sonarr refused the series: Bad path for [API key]",
    ],
    [
      "ASP.NET's validation errors",
      {
        status: 400,
        json: {
          title: "One or more validation errors occurred.",
          status: 400,
          errors: { "$.tvdbId": ["The value is not valid."], title: ["A title is required."] },
        },
      },
      422,
      "Sonarr refused the series: The value is not valid. A title is required.",
    ],
    [
      "an ASP.NET error without a list",
      { status: 400, json: { title: "Bad Request", status: 400 } },
      422,
      "Sonarr refused the series: Bad Request",
    ],
    ["plain text", { status: 400, json: "Bad path" }, 422, "Sonarr refused the series: Bad path"],
    [
      "a message that is too long",
      { status: 400, json: { message: "x".repeat(201) } },
      422,
      "Sonarr refused the series.",
    ],
    ["a simultaneous add", { status: 409, json: {} }, 409, "This series is already in Sonarr."],
    ["a server error", { status: 500, json: {} }, 502, "Sonarr answered with an error (HTTP 500)."],
    ["a bad request without details", { status: 400, text: "" }, 422, "Sonarr refused the series."],
    ["a bad API key", { status: 401, text: "" }, 502, "Sonarr rejected the API key. Check SONARR_API_KEY."],
    [
      "another series in the answer",
      { json: [{ tvdbId: 1 }] },
      502,
      "Sonarr did not confirm that the series was added. Check Sonarr before trying again.",
      "outcome-unknown",
    ],
    [
      "an error of a proxy in between",
      { status: 504, text: "<html>" },
      502,
      "Sonarr answered with an error (HTTP 504). The series may still have been added, so check Sonarr before trying again.",
      "outcome-unknown",
    ],
    [
      "an answer that can't be read",
      { text: "<html>" },
      502,
      "Sonarr sent a reply that is not valid JSON. The series may still have been added, so check Sonarr before trying again.",
      "outcome-unknown",
    ],
  ])("reports %s when adding", async (_case, reply, status, message, code?) => {
    const { post, sonarr } = await start({ sonarr: adding(reply) });
    expect(await post("/series", { tvdbId: 5 })).toEqual({ status, body: { message, code } });
    expect(sonarr.requests).toHaveLength(2);
  });
});

describe("GET /status", () => {
  it("needs the password", async () => {
    const { request, sonarr } = await start();
    expect((await request("/status", { headers: { authorization: "" } })).status).toBe(401);
    expect((await request("/status?refresh=maybe")).status).toBe(400);
    expect(sonarr.requests).toHaveLength(0);
  });

  it("reports every service, without asking TheTVDB or AniList anything", async () => {
    const { request, tvdb, anilist } = await start({
      anilist: airing("Frieren"),
      tvdb: () => ({ status: 401, json: {} }),
      sonarr: () => ({ status: 401, text: "" }),
    });
    await request("/seasons/2023/fall");
    const asked = tvdb.requests.length + anilist.requests.length;
    expect(await request("/status?refresh=true")).toMatchObject({
      status: 200,
      body: {
        sonarr: { state: "wrong-api-key" },
        radarr: { state: "not-configured", lastChecked: null },
        tvdb: { state: "wrong-api-key", reason: "TheTVDB rejected the API key. Check TVDB_API_KEY." },
        anilist: { state: "connected", reason: null },
      },
    });
    expect(tvdb.requests.length + anilist.requests.length).toBe(asked);
  });
});
