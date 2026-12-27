import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createApp } from "./app";
import { AniList } from "./services/anichart";
import { Sonarr } from "./services/sonarr";
import { TVDB } from "./services/tvdb";
import { anilistPage, anilistShow } from "./testing/anilistShow";
import {
  listen,
  type ReceivedRequest,
  type StubReply,
  stubService,
  unusedAddress,
} from "./testing/stubServer";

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

type Respond = (request: ReceivedRequest, count: number) => StubReply;

const oneShow: Respond = (_request, count) => ({
  json: anilistPage(count === 1 ? [anilistShow(1, "Frieren")] : []),
});
const tvdbWith =
  (search: Respond): Respond =>
  (request, count) =>
    request.url === "/login"
      ? { json: { status: "success", data: { token: "t" } } }
      : search(request, count);
const found: Respond = () => ({
  json: { status: "success", data: [{ tvdb_id: "9", translations: { eng: "Found" } }] },
});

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
  const baseUrl = await listen(
    createServerApp({
      anilist: new AniList({ ...quick, baseUrl: anilist.baseUrl }),
      tvdb: new TVDB({}, { ...quick, baseUrl: tvdb.baseUrl }),
      sonarr: new Sonarr(
        {
          baseUrl: sonarr.baseUrl,
          apiKey: "sonarr-key",
          rootFolderPath: "/anime/",
          ...sonarrSettings,
        },
        quick
      ),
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

const createServerApp = (services: { anilist: AniList; tvdb: TVDB; sonarr: Sonarr }) =>
  createApp({ password: PASSWORD, uiPath, ...services });

describe("requests", () => {
  it("serves the UI, the version and JSON for unknown paths", async () => {
    const { request } = await start();
    expect(await request("/dashboard")).toEqual({ status: 200, body: "<app-root>" });
    expect((await request("/version")).status).toBe(200);
    expect(await request("/nope")).toEqual({ status: 404, body: { message: "Not found." } });
  });

  it("checks the password", async () => {
    const { request, post } = await start();
    expect(await post("/auth", { password: PASSWORD })).toEqual({ status: 200, body: true });
    expect(await post("/auth", { password: "wrong" })).toEqual({ status: 200, body: false });
    expect((await post("/auth", {})).status).toBe(400);
    expect((await request("/auth", { method: "POST" })).status).toBe(400);
    expect(
      await request("/series/ids", { headers: { authorization: "Basic wrong" } })
    ).toEqual({ status: 401, body: { message: "Unauthorized" } });
    expect(log.join()).not.toContain(PASSWORD);
  });

  it("neither returns nor logs a body that is not valid JSON", async () => {
    const { request } = await start();
    const response = await request("/auth", { method: "POST", body: '{"password": hunter2' });
    expect(response).toEqual({
      status: 400,
      body: { message: "The request body is not valid JSON." },
    });
    expect(log.join()).not.toContain("hunter2");
  });
});

describe("GET /schedule", () => {
  it.each(["/abc/fall", "/1900/fall", "/9999/fall", "/2024.5/fall", "/2024/autumn", "/0x7E8/fall"])(
    "answers 400 for %s",
    async (path) => {
      const { request, anilist } = await start();
      expect((await request(`/schedule${path}`)).status).toBe(400);
      expect(anilist.requests).toHaveLength(0);
    }
  );

  it("returns matched shows, skipping bad and unmatched ones", async () => {
    const { request } = await start({
      anilist: (_request, count) => ({
        json: [
          anilistPage([anilistShow(1, "Good"), { id: "bad" }], true),
          anilistPage([anilistShow(2, "Unknown"), anilistShow(3, null)]),
          anilistPage([]),
        ][count - 1],
      }),
      tvdb: tvdbWith((r, count) =>
        r.url.includes("Unknown") ? { json: { status: "success", data: [] } } : found(r, count)
      ),
    });
    const { status, body } = await request("/schedule/2024/Fall");
    expect(status).toBe(200);
    expect(body).toMatchObject([{ tvdbId: 9, title: "Found", tags: ["Fantasy"], data: { id: 1 } }]);
  });

  it("says when AniList is unreachable, without its address", async () => {
    const address = await unusedAddress();
    const { request } = await start({ anilist: address });
    expect(await request("/schedule/2024/fall")).toEqual({
      status: 502,
      body: { message: "AniList could not be reached (ECONNREFUSED)." },
    });
    expect(log.join()).not.toContain(address);
  });

  it("says when AniList does not answer", async () => {
    const { request } = await start({ anilist: () => "stall" });
    expect((await request("/schedule/2024/fall")).status).toBe(504);
  });

  it("fails when TheTVDB can't log in", async () => {
    const { request, tvdb } = await start({ anilist: oneShow, tvdb: () => ({ status: 401, json: {} }) });
    expect(await request("/schedule/2024/fall")).toMatchObject({
      status: 502,
      body: { message: "TheTVDB rejected the API key. Set TVDB_API_KEY to a valid key." },
    });
    expect(tvdb.requests).toHaveLength(1);
  });

  it("fails, and stops searching, when TheTVDB searches fail", async () => {
    const shows = Array.from({ length: 60 }, (_, i) => anilistShow(i, `A Show ${i}`));
    const { request, tvdb } = await start({
      anilist: (_request, count) => ({ json: anilistPage(count === 1 ? shows : []) }),
      tvdb: tvdbWith(() => ({ status: 500, json: {} })),
    });
    expect((await request("/schedule/2024/fall")).status).toBe(502);
    expect(tvdb.requests.length).toBeLessThan(25);
  });

  it("leaves out a show whose search fails while the others work", async () => {
    const { request } = await start({
      anilist: (_request, count) => ({
        json: anilistPage(count === 1 ? [anilistShow(1, "Good"), anilistShow(2, "Broken")] : []),
      }),
      tvdb: tvdbWith((r, count) =>
        r.url.includes("Broken") ? { status: 500, json: {} } : found(r, count)
      ),
    });
    expect(await request("/schedule/2024/fall")).toMatchObject({
      status: 200,
      body: [{ data: { id: 1 } }],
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
    const pending = fetch(`${baseUrl}/schedule/2024/fall`, {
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

  it.each([undefined, {}, { tvdbId: null }, { tvdbId: "5 or 6" }, { tvdbId: -1 }, { tvdbId: 1.5 }])(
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

  it.each<[string, StubReply, number, string]>([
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
      "addresses without a scheme",
      {
        status: 400,
        json: [
          { errorMessage: "No route (10.0.0.5:8989), 10.0.0.6 or [fe80::1]:80/x at 12:30." },
          { errorMessage: "Refused by sonarr.lan:8989/api and nas:80, fd00::7: Season 1: v4.0.14.2939" },
        ],
      },
      422,
      "Sonarr refused the series: No route ([address]), [address] or [address] at 12:30. " +
        "Refused by [address] and [address], [address]: Season 1: v4.0.14.2939",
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
    ],
  ])("reports %s when adding", async (_case, reply, status, message) => {
    const { post, sonarr } = await start({ sonarr: adding(reply) });
    expect(await post("/series", { tvdbId: 5 })).toEqual({ status, body: { message } });
    expect(sonarr.requests).toHaveLength(2);
  });
});
