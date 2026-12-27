import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Sonarr } from "../services/sonarr";
import { type FakeSeries, fakeSonarr } from "../testing/fakeSonarr";
import { listen, type StubReply } from "../testing/stubServer";
import { errorHandler } from "./errors";
import { series } from "./series";

beforeEach(() => {
  for (const method of ["warn", "error"] as const) vi.spyOn(console, method).mockReturnValue();
});

/** A series that its owner has set up with care. */
const customised = (changes: Partial<FakeSeries> = {}): FakeSeries => ({
  id: 3,
  tvdbId: 5,
  title: "Re:ZERO",
  monitored: true,
  monitorNewItems: "none",
  qualityProfileId: 2,
  path: "/other/Custom Name",
  rootFolderPath: "/other",
  tags: [1, 4],
  seriesType: "standard",
  seasonFolder: false,
  somethingNew: { from: "a later version" },
  seasons: [
    { seasonNumber: 0, monitored: false },
    { seasonNumber: 1, monitored: false, statistics: { totalEpisodeCount: 25, episodeFileCount: 3 } },
    { seasonNumber: 2, monitored: true, extra: "kept" },
    { seasonNumber: 3, monitored: false },
  ],
  ...changes,
});

async function start(
  setup: Parameters<typeof fakeSonarr>[0] = {},
  qualityProfileId: string | undefined = "4"
) {
  const sonarr = await fakeSonarr(setup);
  const app = express().use(
    express.json(),
    series(
      new Sonarr(
        { baseUrl: sonarr.baseUrl, apiKey: "key", rootFolderPath: "/anime", qualityProfileId },
        { timeoutMs: 300, retryDelayMs: 1 },
        1
      )
    ),
    errorHandler
  );
  const baseUrl = await listen(app);
  const read = async (response: Response) => {
    const body: unknown = await response.json();
    return { status: response.status, body };
  };
  return {
    ...sonarr,
    get: async (path: string) => read(await fetch(baseUrl + path)),
    add: async (body: unknown) =>
      read(
        await fetch(baseUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        })
      ),
  };
}

const seasonSearch = (seasonNumber: number) => ({ name: "SeasonSearch", seriesId: 3, seasonNumber });

describe("adding a new series", () => {
  it("monitors and searches only the chosen season, now and later", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1, 2, 3] });
    expect(await add({ tvdbId: 5, season: 2 })).toEqual({
      status: 200,
      body: {
        outcome: "added",
        tvdbId: 5,
        title: "New Show",
        seasons: [2],
        searching: true,
        message: "Added New Show to Sonarr with season 2.",
      },
    });
    expect(sent("POST", "/series")).toEqual([
      {
        tvdbId: 5,
        title: "New Show",
        titleSlug: "new",
        images: [],
        qualityProfileId: "4",
        rootFolderPath: "/anime",
        seasonFolder: true,
        monitored: true,
        seriesType: "anime",
        monitorNewItems: "none",
        seasons: [
          { seasonNumber: 0, monitored: false },
          { seasonNumber: 1, monitored: false },
          { seasonNumber: 2, monitored: true },
          { seasonNumber: 3, monitored: false },
        ],
        addOptions: { searchForMissingEpisodes: true },
      },
    ]);
    // Sonarr searches by itself when it has added the series.
    expect(sent("POST", "/command")).toEqual([]);
  });

  it("monitors all seasons, and later ones, but not the specials", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1, 2] });
    expect(await add({ tvdbId: 5, allSeasons: true })).toMatchObject({
      status: 200,
      body: { outcome: "added", seasons: [1, 2] },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { monitorNewItems: "all", seasons: [{ monitored: false }, { monitored: true }, { monitored: true }] },
    ]);
  });

  it("adds nothing if Sonarr doesn't have the season, unless told to wait for it", async () => {
    const { add, sent } = await start({ onTvdb: [0, 1] });
    expect(await add({ tvdbId: 5, season: 2 })).toEqual({
      status: 409,
      body: {
        code: "season-not-listed",
        message: "Sonarr doesn't have season 2 of New Show yet.",
        seasons: [0, 1],
        canWait: true,
      },
    });
    expect(sent("POST", "/series")).toEqual([]);

    expect(await add({ tvdbId: 5, season: 2, waitForSeason: true })).toMatchObject({
      status: 200,
      body: { outcome: "waiting", seasons: [], searching: false },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { monitorNewItems: "all", seasons: [{ monitored: false }, { monitored: false }] },
    ]);
  });

  it("adds the specials only if that is confirmed", async () => {
    const { add, requests, sent } = await start({ onTvdb: [0, 1] });
    expect(await add({ tvdbId: 5, season: 0 })).toMatchObject({
      status: 409,
      body: { code: "confirm-specials" },
    });
    expect(requests).toHaveLength(0);
    expect(await add({ tvdbId: 5, season: 0, confirmSpecials: true })).toMatchObject({
      status: 200,
      body: { outcome: "added", seasons: [0] },
    });
    expect(sent("POST", "/series")).toMatchObject([
      { seasons: [{ seasonNumber: 0, monitored: true }, { seasonNumber: 1, monitored: false }] },
    ]);
  });

  it("can't wait for specials, which Sonarr never monitors by itself", async () => {
    const { add } = await start({ onTvdb: [1] });
    expect(
      await add({ tvdbId: 5, season: 0, confirmSpecials: true, waitForSeason: true })
    ).toMatchObject({ status: 409, body: { code: "season-not-listed", canWait: false } });
  });

  it.each([
    { tvdbId: 5, season: null },
    { tvdbId: 5, season: -1 },
    { tvdbId: 5, season: 1.5 },
    { tvdbId: 5, season: "2" },
    { tvdbId: 5, seasonNumber: 2 },
    { tvdbId: 5, allSeasons: false },
    { tvdbId: 5, confirmSpecials: true },
    { tvdbId: 5, season: 2, allSeasons: true },
  ])("refuses %j rather than adding every season", async (body) => {
    const { add, requests } = await start({ onTvdb: [1, 2] });
    expect((await add(body)).status).toBe(400);
    expect(requests).toHaveLength(0);
  });
});

describe("adding to a series that is in Sonarr", () => {
  it("changes only the chosen season and searches only that", async () => {
    const before = customised();
    const { add, sent } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({
      status: 200,
      body: { outcome: "seasons-added", seasons: [3], searching: true },
    });
    before.seasons[3].monitored = true;
    expect(sent("PUT", "/series/3")).toEqual([before]);
    expect(sent("POST", "/command")).toEqual([seasonSearch(3)]);
    expect(sent("POST", "/series")).toEqual([]);
  });

  it("neither writes nor searches if the season is monitored already", async () => {
    const { add, requests } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, season: 2 })).toMatchObject({
      status: 200,
      body: { outcome: "unchanged", seasons: [], searching: false },
    });
    expect(requests.map(({ method }) => method)).toEqual(["GET"]);
  });

  it("adds the other seasons one by one, without the specials", async () => {
    const { add, sent, library } = await start({ library: [customised()] });
    expect(await add({ tvdbId: 5, allSeasons: true })).toMatchObject({
      body: { outcome: "seasons-added", seasons: [1, 3] },
    });
    expect(library[0].seasons.map((season) => season.monitored)).toEqual([false, true, true, true]);
    expect(sent("POST", "/command")).toEqual([seasonSearch(1), seasonSearch(3)]);
  });

  it("does not need a quality profile", async () => {
    const { add } = await start({ library: [customised()] }, "");
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(200);
  });

  it("keeps both of two seasons that are added at once", async () => {
    const { add, library } = await start({ library: [customised()] });
    await Promise.all([add({ tvdbId: 5, season: 1 }), add({ tvdbId: 5, season: 3 })]);
    expect(library[0].seasons.map((season) => season.monitored)).toEqual([false, true, true, true]);
  });

  it.each(["none", "all"])(
    "lets Sonarr update a series that lacks the season (new seasons: %s)",
    async (monitorNewItems) => {
      const { add, sent, library } = await start({
        library: [customised({ monitorNewItems })],
        onTvdb: [0, 1, 2, 3, 4],
      });
      expect(await add({ tvdbId: 5, season: 4 })).toMatchObject({
        status: 200,
        body: { outcome: "seasons-added", seasons: [4], searching: true },
      });
      expect(sent("POST", "/command")).toEqual([
        { name: "RefreshSeries", seriesId: 3, seriesIds: [3] },
        seasonSearch(4),
      ]);
      expect(library[0]).toMatchObject({ monitorNewItems, seasons: [{}, {}, {}, {}, { monitored: true }] });
    }
  );

  it("waits for a season only if Sonarr monitors new ones, which it doesn't change", async () => {
    const off = await start({ library: [customised()] });
    expect(await off.add({ tvdbId: 5, season: 9 })).toMatchObject({
      status: 409,
      body: { code: "season-not-listed", canWait: false, seasons: [0, 1, 2, 3] },
    });
    expect(await off.add({ tvdbId: 5, season: 9, waitForSeason: true })).toMatchObject({
      status: 409,
      body: {
        message:
          "Sonarr doesn't have season 9 of Re:ZERO yet, and is set not to monitor new seasons of it. You can change that in Sonarr.",
      },
    });
    expect(off.sent("PUT", "/series/3")).toEqual([]);

    // Sonarr 3 has no such setting, and always does.
    for (const monitorNewItems of ["all", undefined]) {
      const on = await start({ library: [customised({ monitorNewItems })] });
      expect(await on.add({ tvdbId: 5, season: 9 })).toMatchObject({ body: { canWait: true } });
      expect(await on.add({ tvdbId: 5, season: 9, waitForSeason: true })).toMatchObject({
        status: 200,
        body: { outcome: "waiting", seasons: [], searching: false },
      });
      expect(on.sent("PUT", "/series/3")).toEqual([]);
    }
  });

  it.each<[string, Partial<FakeSeries>, number, string]>([
    ["not monitored", { monitored: false }, 409, "series-unmonitored"],
    ["still being added", { addOptions: { monitor: "unknown" } }, 503, "series-busy"],
  ])("changes nothing if the series is %s", async (_case, changes, status, code) => {
    const { add, requests } = await start({ library: [customised(changes)] });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({ status, body: { code } });
    expect(requests).toHaveLength(1);
  });

  it("writes nothing if a season can't be read, since that would drop it", async () => {
    const broken: unknown[] = [{ ...customised(), seasons: [{ seasonNumber: 3, monitored: false }, {}] }];
    const { add, sent } = await start({
      override: ({ method }) => (method === "GET" ? { json: broken } : undefined),
    });
    expect((await add({ tvdbId: 5, season: 3 })).status).toBe(502);
    expect(sent("PUT", "/series/3")).toEqual([]);
  });

  it.each<[string, StubReply, number, string, string?]>([
    [
      "refuses",
      { status: 400, json: [{ errorMessage: "Quality Profile does not exist" }] },
      422,
      "Sonarr refused the change: Quality Profile does not exist",
    ],
    [
      "does not confirm",
      { status: 202, json: customised() },
      502,
      "Sonarr did not confirm the change. Check Sonarr before trying again.",
      "outcome-unknown",
    ],
    [
      "does not answer",
      "stall",
      504,
      "Sonarr did not answer within 0.3 seconds. The season may still be monitored now, so check Sonarr before trying again.",
      "outcome-unknown",
    ],
  ])("does not search if Sonarr %s", async (_case, reply, status, message, code?) => {
    const { add, sent } = await start({
      library: [customised()],
      override: ({ method }) => (method === "PUT" ? reply : undefined),
    });
    expect(await add({ tvdbId: 5, season: 3 })).toEqual({ status, body: { message, code } });
    expect(sent("PUT", "/series/3")).toHaveLength(1);
    expect(sent("POST", "/command")).toEqual([]);
  });

  it("says so if only the search fails", async () => {
    const { add } = await start({
      library: [customised()],
      override: ({ url }) => (url === "/command" ? { status: 500, json: {} } : undefined),
    });
    expect(await add({ tvdbId: 5, season: 3 })).toMatchObject({
      status: 200,
      body: { outcome: "seasons-added", seasons: [3], searching: false },
    });
  });
});

describe("GET /library", () => {
  it("lists the seasons of every series, as far as they can be read", async () => {
    const { get } = await start({
      override: () => ({
        json: [customised(), { tvdbId: 6, monitored: false, seasons: "?" }, { title: "no id" }],
      }),
    });
    const none = { episodeCount: 0, fileCount: 0 };
    expect(await get("/library")).toEqual({
      status: 200,
      body: [
        {
          tvdbId: 5,
          monitored: true,
          seasons: [
            { season: 0, monitored: false, ...none },
            { season: 1, monitored: false, episodeCount: 25, fileCount: 3 },
            { season: 2, monitored: true, ...none },
            { season: 3, monitored: false, ...none },
          ],
        },
        { tvdbId: 6, monitored: false, seasons: null },
      ],
    });
  });

  it("tells an empty library from one that can't be read", async () => {
    expect(await (await start()).get("/library")).toEqual({ status: 200, body: [] });
    const { get } = await start({ override: () => ({ status: 401, text: "" }) });
    expect(await get("/library")).toEqual({
      status: 502,
      body: { message: "Sonarr rejected the API key. Check SONARR_API_KEY." },
    });
  });
});
