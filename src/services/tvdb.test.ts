import { beforeEach, describe, expect, it, vi } from "vitest";

import { anichartMediaSchema, Season } from "../models";
import { anilistShow } from "../testing/anilistShow";
import { type ReceivedRequest, type StubReply, stubService } from "../testing/stubServer";
import { matchSeriesTitle, TVDB } from "./tvdb";

const token = (value: string): StubReply => ({ json: { status: "success", data: { token: value } } });
const results = (...data: unknown[]): StubReply => ({ json: { status: "success", data } });
const unauthorized: StubReply = { status: 401, json: { status: "failure" } };
const frieren = {
  tvdb_id: "424536",
  name: "葬送のフリーレン",
  translations: { eng: "Frieren" },
  first_air_time: "2023-09-29",
  extra: "ignored",
};

const isLogin = (request: ReceivedRequest) => request.url === "/login";

async function setUp(
  respond: { login?: (count: number) => StubReply; search?: (request: ReceivedRequest) => StubReply },
  credentials: { apiKey?: string; pin?: string } = {}
) {
  let logins = 0;
  const stub = await stubService((request) =>
    isLogin(request)
      ? (respond.login?.(++logins) ?? token("token"))
      : (respond.search?.(request) ?? results(frieren))
  );
  const tvdb = new TVDB(credentials, { baseUrl: stub.baseUrl, retryDelayMs: 1, timeoutMs: 500 });
  return {
    tvdb,
    logins: () => stub.requests.filter(isLogin),
    searches: () => stub.requests.filter((request) => !isLogin(request)),
  };
}

const show = anichartMediaSchema.parse(anilistShow(1, "x", { description: "<b>From</b> AniList" }));
const match = (tvdb: TVDB, title: string, year = 2023) =>
  matchSeriesTitle(tvdb, title, year, Season.fall, show);

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
  vi.spyOn(console, "debug").mockReturnValue();
});

describe("TVDB login", () => {
  it("is shared by concurrent searches and reused", async () => {
    const { tvdb, logins, searches } = await setUp({});
    await Promise.all([tvdb.searchSeries("a"), tvdb.searchSeries("b")]);
    await tvdb.searchSeries("c");
    expect(logins()).toHaveLength(1);
    expect(new Set(searches().map((r) => r.headers.authorization))).toEqual(
      new Set(["Bearer token"])
    );
  });

  it("sends the custom key and PIN", async () => {
    const { tvdb, logins } = await setUp({}, { apiKey: "custom", pin: "1234" });
    await tvdb.searchSeries("a");
    expect(logins()[0].body).toEqual({ apikey: "custom", pin: "1234" });
  });

  it("falls back to the built-in key when the custom one is rejected, warning once", async () => {
    let searches = 0;
    const { tvdb, logins } = await setUp(
      {
        login: (count) => (count === 1 ? unauthorized : token(`token${count}`)),
        search: () => (++searches === 2 ? unauthorized : results(frieren)),
      },
      { apiKey: "custom", pin: "1234" }
    );
    await tvdb.searchSeries("a");
    await tvdb.searchSeries("b"); // Expires, so it logs in again.
    expect(logins()).toHaveLength(3);
    expect(JSON.stringify(logins()[1].body)).not.toMatch(/custom|pin/);
    expect(logins()[2].body).toEqual(logins()[1].body);
    expect(console.warn).toHaveBeenCalledOnce();
    expect(vi.mocked(console.warn).mock.calls.join()).not.toMatch(/custom|1234/);
  });

  it("is renewed once for all searches when it expires", async () => {
    const { tvdb, logins } = await setUp({
      login: (count) => token(`token${count}`),
      search: (r) => (r.headers.authorization === "Bearer token1" ? unauthorized : results(frieren)),
    });
    await Promise.all(["a", "b", "c"].map((query) => tvdb.searchSeries(query)));
    expect(logins()).toHaveLength(2);
  });

  it("is not renewed again when the new one is rejected too", async () => {
    const { tvdb, logins, searches } = await setUp({ search: () => unauthorized });
    await expect(match(tvdb, "A Long Title")).rejects.toThrow("keeps rejecting the login");
    expect(logins()).toHaveLength(2);
    expect(searches()).toHaveLength(2);
  });

  it.each<[string, StubReply, string, number?]>([
    ["a rejected key", unauthorized, "Set TVDB_API_KEY to a valid key"],
    ["an empty token", token(""), "Unable to log in to TheTVDB: TheTVDB sent an unexpected reply"],
    ["an odd status", { json: { status: "failure" } }, "Unable to log in to TheTVDB"],
    ["a page that is not JSON", { text: "<html>" }, "not valid JSON"],
    ["a server error", { status: 500, json: {} }, "HTTP 500", 2],
    ["no answer", "stall", "did not answer"],
  ])("fails without trying shorter titles after %s", async (_case, reply, message, attempts = 1) => {
    const { tvdb, logins, searches } = await setUp({ login: () => reply });
    await expect(match(tvdb, "A Long Title")).rejects.toThrow(message);
    expect(logins()).toHaveLength(attempts);
    expect(searches()).toHaveLength(0);
  });

  it("is tried again by a later request after it failed", async () => {
    const { tvdb } = await setUp({
      login: (count) => (count === 1 ? token("") : token("token")),
    });
    await expect(tvdb.searchSeries("a")).rejects.toThrow();
    await expect(tvdb.searchSeries("a")).resolves.toMatchObject({ tvdb_id: 424536 });
  });
});

describe("matchSeriesTitle", () => {
  it("drops words, and the year, only while there are no results", async () => {
    const { tvdb, searches } = await setUp({
      search: (r) => (r.url.includes("query=Frieren&") ? results(frieren) : results()),
    });
    const series = await match(tvdb, "Frieren Beyond Season 2", 2026);
    expect(searches().map((r) => r.url)).toEqual([
      "/search?query=Frieren+Beyond+Season+2&type=series&year=2026",
      "/search?query=Frieren+Beyond&type=series",
      "/search?query=Frieren&type=series",
    ]);
    expect(series).toMatchObject({
      tvdbId: 424536,
      title: "Frieren",
      originalTitle: "Frieren Beyond Season 2",
      matchedQuery: "Frieren",
      season: Season.fall,
      queryYear: 2023,
    });
  });

  it("returns undefined when nothing is found", async () => {
    const { tvdb } = await setUp({ search: () => ({ json: { status: "success", data: null } }) });
    await expect(match(tvdb, "Two Words")).resolves.toBeUndefined();
  });

  it("does not take an error for no results", async () => {
    const { tvdb, searches } = await setUp({ search: () => ({ status: 500, json: {} }) });
    await expect(match(tvdb, "Two Words")).rejects.toThrow("HTTP 500");
    // The same title both times.
    expect(new Set(searches().map((r) => r.url)).size).toBe(1);
  });

  it("copes with a result that has almost no data", async () => {
    const { tvdb } = await setUp({
      search: () => results({ tvdb_id: 7, name: "Native", aliases: null, translations: [] }),
    });
    await expect(match(tvdb, "Title")).resolves.toMatchObject({
      title: "Native",
      aliases: [],
      airdate: undefined,
      season: Season.fall,
      queryYear: 2023,
    });
  });
});
